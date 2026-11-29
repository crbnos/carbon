// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Which rows a backup leaves out, and which a purge deletes for good. The SQL
// runs on tables of the test's own, on its own connection.
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
import { expect } from "vitest";
import type { TableInfo } from "@packages/jobs/src/backups/schema";
import {
  computeScopeExclusions,
  deleteDanglingRows,
  findExportScopeViolationsDetailed,
  purgeScopeViolations
} from "@packages/jobs/src/backups/scope";
import { connectLocalTestDatabase, databaseTest } from "./fixtures/local-database";

type Db = Kysely<KyselyDatabase>;
type Rows = Record<string, Record<string, string | null>[]>;

const OURS = "ours";
const THEIRS = "theirs";
const GROUP = "group";

/** A table of text columns; a column ending in `?` can be empty, and one
 *  written `name>parent` refers to the parent's id. */
function table(
  name: string,
  columns: string[],
  scopeColumn: "companyId" | "companyGroupId" = "companyId"
): TableInfo {
  const parsed = ["id", `${scopeColumn}?`, ...columns].map((column) => {
    const [field, refTable] = column.replace("?", "").split(">");
    return { name: field!, refTable, isNullable: column.includes("?") };
  });
  return {
    name,
    columns: parsed.map((column) => ({
      name: column.name,
      dataType: "text",
      udtName: "text",
      isNullable: column.isNullable,
      isGenerated: false,
      hasDefault: false
    })),
    scope: { kind: "direct", column: scopeColumn },
    scopeColumn,
    pkColumns: ["id"],
    uniqueColumns: ["id"],
    hasId: true,
    foreignKeys: parsed.flatMap((column) =>
      column.refTable
        ? [{ column: column.name, refTable: column.refTable, refColumn: "id" }]
        : []
    )
  };
}

// Parents first, as the catalog lists them.
const CATALOG = [
  table("scopeItem", []),
  table("scopeJob", ["itemId>scopeItem", "createdBy>user"]),
  table("scopeOperation", [
    "jobId>scopeJob",
    "itemId>scopeItem",
    "toolId?>scopeItem"
  ]),
  table("scopeCurrency", ["itemId>scopeItem"], "companyGroupId")
];
const byName = new Map(CATALOG.map((one) => [one.name, one]));

/** The catalog's tables, holding `rows`, on a connection of the test's own. */
async function withTables(rows: Rows, run: (db: Db) => Promise<void>) {
  const db = await connectLocalTestDatabase();
  try {
    for (const { name, columns } of CATALOG) {
      await sql`CREATE TEMP TABLE ${sql.id(name)} (${sql.join(
        columns.map((column) => sql`${sql.id(column.name)} text`)
      )})`.execute(db);
    }
    for (const [name, values] of Object.entries(rows)) {
      await db
        .insertInto(name as never)
        .values(values as never)
        .execute();
    }
    await run(db);
  } finally {
    await db.destroy();
  }
}

async function idsIn(db: Db) {
  const ids: Record<string, string[]> = {};
  for (const { name } of CATALOG) {
    const rows = await sql<{
      id: string;
    }>`SELECT id FROM ${sql.id(name)} ORDER BY id`.execute(db);
    ids[name] = rows.rows.map((row) => row.id);
  }
  return ids;
}

const args = [CATALOG, byName, OURS, GROUP] as const;

const ITEMS = [
  { id: "item", companyId: OURS },
  { id: "shared-item", companyId: null },
  { id: "their-item", companyId: THEIRS }
];

/** Our rows, sound and not, beside the same of another company. */
const CORRUPT: Rows = {
  scopeItem: ITEMS,
  scopeJob: [
    { id: "job", companyId: OURS, itemId: "item", createdBy: "nobody" },
    { id: "shared-job", companyId: OURS, itemId: "shared-item", createdBy: "u" },
    // Refers to another company's item.
    { id: "bad-job", companyId: OURS, itemId: "their-item", createdBy: "u" },
    { id: "bad-job-2", companyId: OURS, itemId: "gone", createdBy: "u" },
    // Sound for them, and escaping by our scope; then the mirror image.
    { id: "their-job", companyId: THEIRS, itemId: "their-item", createdBy: "u" },
    { id: "their-bad-job", companyId: THEIRS, itemId: "item", createdBy: "u" }
  ],
  scopeOperation: [
    {
      id: "operation",
      companyId: OURS,
      jobId: "job",
      itemId: "item",
      toolId: "their-item"
    },
    // Sound but for the job, which is itself left out.
    {
      id: "orphaned",
      companyId: OURS,
      jobId: "bad-job",
      itemId: "item",
      toolId: null
    },
    // Two references escape: still one row.
    {
      id: "twice-bad",
      companyId: OURS,
      jobId: "their-bad-job",
      itemId: "their-item",
      toolId: null
    },
    {
      id: "their-operation",
      companyId: THEIRS,
      jobId: "job",
      itemId: "item",
      toolId: null
    }
  ]
};

databaseTest(
  "the guard counts each escaping reference, and each row once",
  () =>
    withTables(CORRUPT, async (db) => {
      const { violations, rowsByTable } =
        await findExportScopeViolationsDetailed(db, ...args);
      expect(violations.sort((a, b) => (a.table + a.column < b.table + b.column ? -1 : 1))).toEqual([
        { table: "scopeJob", column: "itemId", refTable: "scopeItem", rows: 2 },
        {
          table: "scopeOperation",
          column: "itemId",
          refTable: "scopeItem",
          rows: 1
        },
        {
          table: "scopeOperation",
          column: "jobId",
          refTable: "scopeJob",
          rows: 1
        }
      ]);
      expect(rowsByTable.sort((a, b) => (a.table < b.table ? -1 : 1))).toEqual([
        { table: "scopeJob", rows: 2 },
        { table: "scopeOperation", rows: 1 }
      ]);
    })
);

databaseTest(
  "an export leaves out the rows that escape, and the rows under them",
  () =>
    withTables(CORRUPT, async (db) => {
      const exclusions = await computeScopeExclusions(db, ...args);
      expect(Object.fromEntries(exclusions.excludedIds)).toEqual({
        scopeJob: ["bad-job", "bad-job-2"],
        scopeOperation: expect.arrayContaining(["orphaned", "twice-bad"])
      });
      expect(exclusions.perTable).toEqual([
        { table: "scopeJob", rows: 2 },
        { table: "scopeOperation", rows: 2 }
      ]);
      expect(
        exclusions.summary.map((one) => [one.table, one.column, one.cause, one.rows])
      ).toEqual([
        ["scopeJob", "itemId", "violation", 2],
        ["scopeOperation", "jobId", "violation", 1],
        ["scopeOperation", "jobId", "cascade", 1],
        ["scopeOperation", "itemId", "violation", 1]
      ]);
    })
);

databaseTest("a sound company leaves nothing out", () =>
  withTables({ scopeItem: ITEMS }, async (db) => {
    const exclusions = await computeScopeExclusions(db, ...args);
    expect(exclusions.perTable).toEqual([]);
    expect([...exclusions.predicates.keys()]).toEqual([]);
  })
);

databaseTest(
  "a purge deletes exactly those rows, and none of another company's",
  () =>
    withTables(CORRUPT, async (db) => {
      const { deleted } = await purgeScopeViolations(db, ...args);
      // Children first.
      expect(deleted).toEqual([
        { table: "scopeOperation", rows: 2 },
        { table: "scopeJob", rows: 2 }
      ]);
      expect(await idsIn(db)).toEqual({
        scopeItem: ["item", "shared-item", "their-item"],
        scopeJob: ["job", "shared-job", "their-bad-job", "their-job"],
        scopeOperation: ["operation", "their-operation"],
        scopeCurrency: []
      });
    })
);

// A group's rows are its other companies' too, and a delete is for good.
databaseTest("a purge that would delete a group's rows deletes nothing", () =>
  withTables(
    {
      ...CORRUPT,
      scopeCurrency: [
        { id: "currency", companyGroupId: GROUP, itemId: "their-item" }
      ]
    },
    async (db) => {
      const before = await idsIn(db);
      await expect(purgeScopeViolations(db, ...args)).rejects.toThrow(
        "scopeCurrency"
      );
      expect(await idsIn(db)).toEqual(before);
    }
  )
);

databaseTest(
  "a restore drops the rows whose parent is gone, and no reference to a live one",
  () =>
    withTables(
      {
        scopeItem: ITEMS,
        scopeJob: [
          { id: "job", companyId: OURS, itemId: "item", createdBy: "gone" },
          // Live, though another company's: the person decides about these.
          { id: "cross", companyId: OURS, itemId: "their-item", createdBy: "u" },
          { id: "dangling", companyId: OURS, itemId: "gone", createdBy: "u" },
          { id: "theirs", companyId: THEIRS, itemId: "gone", createdBy: "u" }
        ],
        scopeOperation: [
          {
            id: "optional",
            companyId: OURS,
            jobId: "job",
            itemId: "item",
            toolId: "gone"
          }
        ]
      },
      async (db) => {
        expect(await deleteDanglingRows(db, ...args)).toEqual([
          { table: "scopeJob", rows: 1 }
        ]);
        expect(await idsIn(db)).toMatchObject({
          scopeJob: ["cross", "job", "theirs"],
          scopeOperation: ["optional"]
        });
      }
    )
);
