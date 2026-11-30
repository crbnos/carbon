// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A record's properties panel saves one custom field at a time. Each save sets
// only its own fields, merged into the stored map in one UPDATE, so two people
// editing different fields of one record keep both changes.

import { createHash } from "node:crypto";
import { createServiceContext } from "@carbon/api/service-fn.server";
import { sql } from "kysely";
import { setRecordCustomFields } from "~/modules/settings/settings.server";
import { DataType } from "~/modules/shared/types";
import { insertCompany, seed } from "../../helpers/company";
import { type Db, testId } from "../../helpers/database";
import { localApiKeyClient } from "../../helpers/supabase";
import { expect, test } from "../../helpers/test";

const USER = "system";

async function createCompany(db: Db) {
  const prefix = testId();
  const companyId = `${prefix}-company`;
  const groupId = `${prefix}-group`;
  const customerId = `${prefix}-customer`;
  await seed({ db }, async (trx) => {
    await insertCompany(trx, {
      prefix,
      companyId,
      groupId
    });
    await trx
      .insertInto("customField")
      .values(
        [
          { id: "color", dataTypeId: DataType.Text },
          { id: "size", dataTypeId: DataType.Text },
          { id: "due", dataTypeId: DataType.Date },
          { id: "tone", dataTypeId: DataType.List, listOptions: ["Red"] }
        ].map((field) => ({
          ...field,
          id: `${prefix}-${field.id}`,
          name: field.id,
          table: "customer",
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("customer")
      .values({
        id: customerId,
        name: prefix,
        companyId,
        customFields: JSON.stringify({
          [`${prefix}-color`]: "Blue",
          [`${prefix}-size`]: "S",
          [`${prefix}-due`]: "2026-01-01"
        })
      })
      .execute();
  });

  /** An API key whose one grant is `level` on Customers. */
  async function keyWith(level: "View" | "Edit") {
    const rawKey = `crbn_cfv_${crypto.randomUUID()}`;
    const key = await db
      .insertInto("apiKey")
      .values({
        name: `Customers ${level}`,
        companyId,
        createdBy: USER,
        keyHash: createHash("sha256").update(rawKey).digest("hex"),
        scopes: JSON.stringify({})
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("permission")
      .values({
        companyId,
        apiKeyId: key.id,
        module: "Sales",
        page: "sales.customers",
        level,
        createdBy: USER
      } as never)
      .execute();
    return localApiKeyClient(rawKey);
  }

  return {
    db,
    companyId,
    groupId,
    customerId,
    field: (name: "color" | "size" | "due" | "tone") => `${prefix}-${name}`,
    keyWith,
    async stored() {
      const row = await db
        .selectFrom("customer")
        .select("customFields")
        .where("id", "=", customerId)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      return row.customFields;
    }
  };
}

type Fixture = Awaited<ReturnType<typeof createCompany>>;

function contextOf(f: Fixture, caller: unknown, system: unknown) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: f.companyId, groupId: f.groupId },
    caller: caller as never,
    system: () => system as never,
    pg: () => f.db as never,
    kv: () => {
      throw new Error("No kv in a database test");
    }
  });
}

const save = (f: Fixture, ctx: ReturnType<typeof contextOf>, values: object) =>
  setRecordCustomFields(ctx, {
    table: "customer",
    ids: [f.customerId],
    customFields: values as Record<string, unknown>
  });

test("two saves of different fields of one record both stand, and a null clears one", async ({
  client,
  db
}) => {
  const company = await createCompany(db);
  const ctx = contextOf(company, await company.keyWith("Edit"), client);

  const first = await save(company, ctx, { [company.field("color")]: "Red" });
  const second = await save(company, ctx, { [company.field("size")]: "L" });
  expect([first.error, second.error]).toEqual([null, null]);
  expect(await company.stored()).toEqual({
    [company.field("color")]: "Red",
    [company.field("size")]: "L",
    [company.field("due")]: "2026-01-01"
  });

  const cleared = await save(company, ctx, { [company.field("due")]: null });
  expect(cleared.error).toBeNull();
  expect(await company.stored()).toEqual({
    [company.field("color")]: "Red",
    [company.field("size")]: "L"
  });
});

// Both saves wait on the record's row lock, then run: each UPDATE merges into
// the row as the other left it, not as it was when the save began.
test("two saves that wait on one record both stand", async ({
  client,
  connect,
  db
}) => {
  const company = await createCompany(db);
  const holder = await connect();
  const ctx = contextOf(company, await company.keyWith("Edit"), client);
  const started: Promise<unknown>[] = [];
  await holder.transaction().execute(async (trx) => {
    await sql`SELECT 1 FROM "customer" WHERE "id" = ${company.customerId} FOR UPDATE`.execute(
      trx
    );
    started.push(
      save(company, ctx, { [company.field("color")]: "Red" }),
      save(company, ctx, { [company.field("size")]: "L" })
    );
    // pg_stat_activity is read once per transaction unless cleared. The
    // first save waits on this lock, the second on the first.
    for (let attempt = 0; ; attempt++) {
      await sql`SELECT pg_stat_clear_snapshot()`.execute(trx);
      // Only saves this transaction holds up, directly or behind another
      // waiting save: another test's save may be waiting at the same time.
      const waiting = await sql<{ count: number }>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE pg_blocking_pids("pid") && (
                pg_backend_pid() || ARRAY(
                  SELECT "pid" FROM pg_stat_activity
                  WHERE pg_backend_pid() = ANY(pg_blocking_pids("pid"))
                )
              )
              AND "query" LIKE '%set_record_custom_fields%'`.execute(trx);
      if (waiting.rows[0]!.count === 2) break;
      if (attempt > 100) {
        throw new Error("The saves never waited on the lock");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  });
  const results = (await Promise.all(started)) as { error: unknown }[];
  expect(results.map((result) => result.error)).toEqual([null, null]);
  expect(await company.stored()).toEqual({
    [company.field("color")]: "Red",
    [company.field("size")]: "L",
    [company.field("due")]: "2026-01-01"
  });
});

// A List keeps a value its options have since dropped. Sent back unchanged
// beside another field, it is taken but not written, so a save that changed
// it while this one waited on the record stands.
test("a stored value sent back unchanged leaves alone a save made while it waited", async ({
  client,
  connect,
  db
}) => {
  const company = await createCompany(db);
  const holder = await connect();
  const tone = company.field("tone");
  const ctx = contextOf(company, await company.keyWith("Edit"), client);
  const merge = (values: Record<string, string>) =>
    sql`UPDATE "customer"
          SET "customFields" = "customFields"::jsonb || ${JSON.stringify(values)}::jsonb
          WHERE "id" = ${company.customerId} AND "companyId" = ${company.companyId}`;
  await merge({ [tone]: "Blue" }).execute(db);

  let saving!: Promise<{ error: unknown }>;
  await holder.transaction().execute(async (trx) => {
    // Another save sets Red and holds the record until this one waits.
    await merge({ [tone]: "Red" }).execute(trx);
    saving = save(company, ctx, {
      [tone]: "Blue",
      [company.field("size")]: "L"
    });
    for (let attempt = 0; ; attempt++) {
      await sql`SELECT pg_stat_clear_snapshot()`.execute(trx);
      // Only saves this transaction holds up, directly or behind another
      // waiting save: another test's save may be waiting at the same time.
      const waiting = await sql<{ count: number }>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE pg_blocking_pids("pid") && (
                pg_backend_pid() || ARRAY(
                  SELECT "pid" FROM pg_stat_activity
                  WHERE pg_backend_pid() = ANY(pg_blocking_pids("pid"))
                )
              )
              AND "query" LIKE '%set_record_custom_fields%'`.execute(trx);
      if (waiting.rows[0]!.count === 1) break;
      if (attempt > 100) {
        throw new Error("The save never waited on the lock");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  });

  expect((await saving).error).toBeNull();
  expect(await company.stored()).toEqual({
    [company.field("color")]: "Blue",
    [company.field("size")]: "L",
    [company.field("due")]: "2026-01-01",
    [tone]: "Red"
  });
});

// The save runs as its caller: row-level security still decides which
// records it may change.
test("the save changes no record for a caller row-level security refuses", async ({
  client,
  db
}) => {
  const company = await createCompany(db);
  const viewer = await company.keyWith("View");
  const { data, error } = await viewer.rpc("set_record_custom_fields", {
    p_table: "customer",
    p_ids: [company.customerId],
    p_scope_column: "companyId",
    p_scope_id: company.companyId,
    p_set: { [company.field("color")]: "Red" },
    p_clear: [],
    p_updated_by: USER
  });
  expect(error).toBeNull();
  expect(data).toEqual([]);
  expect(await company.stored()).toEqual({
    [company.field("color")]: "Blue",
    [company.field("size")]: "S",
    [company.field("due")]: "2026-01-01"
  });
});
