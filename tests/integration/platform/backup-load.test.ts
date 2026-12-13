// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The load's scope check, on tables of the test's own: only rows the load's own
// transaction wrote are judged. And the search index a load rebuilds.

import type { ColumnInfo, TableInfo } from "@packages/jobs/src/backups/catalog";
import {
  assertLoadedInScope,
  rebuildSearchIndex
} from "@packages/jobs/src/backups/load";
import type { Connect, Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

const col = (name: string): ColumnInfo => ({
  name,
  dataType: "text",
  udtName: "text",
  isNullable: true,
  isGenerated: false,
  hasDefault: false
});

const parent: TableInfo = {
  name: "scopeCheckParent",
  columns: [col("id"), col("companyId")],
  scope: { kind: "direct", column: "companyId" },
  scopeColumn: "companyId",
  pkColumns: ["id"],
  uniqueColumns: ["id"],
  hasId: true,
  foreignKeys: []
};
const child: TableInfo = {
  ...parent,
  name: "scopeCheckChild",
  scope: {
    kind: "via",
    column: "parentId",
    refColumn: "id",
    parent: parent.name
  }
};
// Rows of its own company that reference a parent by a plain FK: optional
// (cleared when it escapes) and required (refused).
const ref: TableInfo = {
  ...parent,
  name: "scopeCheckRef",
  columns: [col("id"), col("companyId"), col("parentId")],
  foreignKeys: [{ column: "parentId", refTable: parent.name, refColumn: "id" }]
};
const requiredRef: TableInfo = {
  ...ref,
  name: "scopeCheckRequiredRef",
  columns: [
    col("id"),
    col("companyId"),
    { ...col("parentId"), isNullable: false }
  ]
};
const byName = new Map([
  [parent.name, parent],
  [child.name, child],
  [ref.name, ref],
  [requiredRef.name, requiredRef]
]);

/** Temp tables on a connection of the test's own, with a row another company
 *  already had: committed before the load, so the load did not write it. */
async function scopeTables(connect: Connect): Promise<Db> {
  const db = await connect();
  await sql`CREATE TEMP TABLE "scopeCheckParent" (id text, "companyId" text)`.execute(
    db
  );
  await sql`CREATE TEMP TABLE "scopeCheckChild" (id text, "parentId" text)`.execute(
    db
  );
  await sql`CREATE TEMP TABLE "scopeCheckRef" (id text, "companyId" text, "parentId" text)`.execute(
    db
  );
  await sql`CREATE TEMP TABLE "scopeCheckRequiredRef" (id text, "companyId" text, "parentId" text NOT NULL)`.execute(
    db
  );
  await sql`INSERT INTO "scopeCheckParent" VALUES ('p-other', 'other'), ('p-shared', NULL)`.execute(
    db
  );
  return db;
}

const rollback = new Error("rollback");

/** Writes rows the way a load does, checks them, and always rolls back. The
 *  check's refusal, or null. */
async function load(
  db: Db,
  rows: {
    parents: string[][];
    children: string[][];
    refs?: Array<[string, string | null]>;
    requiredRefs?: Array<[string, string]>;
    /** Reads the loaded state after the check, before the rollback. */
    inspect?: (trx: Db) => Promise<void>;
  }
): Promise<string | null> {
  try {
    await db.transaction().execute(async (trx) => {
      for (const [id, companyId] of rows.parents) {
        await sql`INSERT INTO "scopeCheckParent" VALUES (${id}, ${companyId})`.execute(
          trx
        );
      }
      for (const [id, parentId] of rows.children) {
        await sql`INSERT INTO "scopeCheckChild" VALUES (${id}, ${parentId})`.execute(
          trx
        );
      }
      for (const [id, parentId] of rows.refs ?? []) {
        await sql`INSERT INTO "scopeCheckRef" VALUES (${id}, 'co', ${parentId})`.execute(
          trx
        );
      }
      for (const [id, parentId] of rows.requiredRefs ?? []) {
        await sql`INSERT INTO "scopeCheckRequiredRef" VALUES (${id}, 'co', ${parentId})`.execute(
          trx
        );
      }
      await assertLoadedInScope(
        trx,
        [parent, child, ref, requiredRef],
        byName,
        { companyId: "co", companyGroupId: null }
      );
      await rows.inspect?.(trx);
      throw rollback;
    });
  } catch (err) {
    if (err === rollback) return null;
    return (err as Error).message;
  }
  return null;
}

test("a load passes rows that all belong to the company, beside another company's", async ({
  connect
}) => {
  const db = await scopeTables(connect);
  expect(
    await load(db, { parents: [["p1", "co"]], children: [["c1", "p1"]] })
  ).toBeNull();
});

test("a load refuses a row stamped with another company, or with none", async ({
  connect
}) => {
  const db = await scopeTables(connect);
  expect(
    await load(db, { parents: [["p1", "other"]], children: [] })
  ).toContain("scopeCheckParent (1)");
  expect(
    await load(db, { parents: [["p1", null as never]], children: [] })
  ).toContain("scopeCheckParent (1)");
});

test("a load refuses a child hung off another company's parent", async ({
  connect
}) => {
  const db = await scopeTables(connect);
  expect(
    await load(db, { parents: [["p1", "co"]], children: [["c1", "p-other"]] })
  ).toContain("scopeCheckChild (1)");
});

test("a load refuses a required reference to another company's row", async ({
  connect
}) => {
  const db = await scopeTables(connect);
  expect(
    await load(db, {
      parents: [["p1", "co"]],
      children: [],
      requiredRefs: [["r1", "p-other"]]
    })
  ).toContain("scopeCheckRequiredRef.parentId → scopeCheckParent (1)");
});

test("a load clears an optional reference to another company's row and keeps its own", async ({
  connect
}) => {
  const db = await scopeTables(connect);
  let parentIds: Array<string | null> = [];
  const message = await load(db, {
    parents: [["p1", "co"]],
    children: [],
    refs: [
      ["r1", "p-other"],
      ["r2", "p1"]
    ],
    inspect: async (trx) => {
      const { rows } = await sql<{ parentId: string | null }>`
        SELECT "parentId" FROM "scopeCheckRef" ORDER BY id`.execute(trx);
      parentIds = rows.map((r) => r.parentId);
    }
  });
  expect(message).toBeNull();
  expect(parentIds).toEqual([null, "p1"]);
});

test("a load passes references to its own rows, to shared substrate, and nulls", async ({
  connect
}) => {
  const db = await scopeTables(connect);
  expect(
    await load(db, {
      parents: [["p1", "co"]],
      children: [],
      refs: [
        ["r1", "p1"],
        ["r2", "p-shared"],
        ["r3", null]
      ]
    })
  ).toBeNull();
});

test("rebuilding the search index indexes every customer and drops entries for rows that are gone", async ({
  company: { db, companyId }
}) => {
  const table = sql.id("public", `searchIndex_${companyId}`);
  const customers = await db
    .selectFrom("customer")
    .select(db.fn.countAll<number>().as("n"))
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const counts = await db
    .transaction()
    .execute(async (trx) => {
      await sql`SELECT create_company_search_index(${companyId})`.execute(trx);
      await sql`INSERT INTO ${table} ("entityType", "entityId", title, link)
        VALUES ('customer', 'gone', 'Gone', '/x/customer/gone')`.execute(trx);
      await rebuildSearchIndex(trx, companyId);
      const { rows } = await sql<{ gone: number; customers: number }>`
        SELECT count(*) FILTER (WHERE "entityId" = 'gone')::int AS gone,
               count(*) FILTER (WHERE "entityType" = 'customer')::int AS customers
        FROM ${table}`.execute(trx);
      throw Object.assign(rollback, { rows });
    })
    .catch((err) => {
      if (err !== rollback) throw err;
      return (err as Error & { rows: { gone: number; customers: number }[] })
        .rows[0];
    });
  expect(counts).toEqual({ gone: 0, customers: Number(customers.n) });
});
