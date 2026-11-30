// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// `getCallerDatabase` shows a caller what PostgREST shows them, and nothing of
// another caller's is left on the connection it used.

import { createHash } from "node:crypto";
import type { Database } from "@carbon/database";
import {
  type DatabaseIdentity,
  getCallerDatabase
} from "@carbon/database/caller";
import {
  fetchMany,
  fetchMaybeOne,
  fetchOne,
  runWrite
} from "@carbon/database/query";
import type { createCompany } from "@e2e/helpers/company";
import { type Db, localDatabaseUrl, testId } from "@e2e/helpers/database";
import { employeeSession } from "@e2e/helpers/session";
import {
  localAnonClient,
  localApiKeyClient,
  localServiceRoleClient
} from "@e2e/helpers/supabase";
import { expect, test as base } from "@e2e/helpers/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { Pool } from "pg";

type Relation = keyof (Database["public"]["Tables"] &
  Database["public"]["Views"]);

const test = base.extend("pool", async ({}, { onCleanup }) => {
  // One connection: every caller takes the one the last caller gave back.
  const pool = new Pool({ connectionString: localDatabaseUrl(), max: 1 });
  onCleanup(() => pool.end());
  return pool;
});

const authenticated = (userId: string): DatabaseIdentity => ({
  role: "authenticated",
  claims: { sub: userId, aud: "authenticated" }
});

async function apiKey(
  f: { db: Db; companyId: string },
  grants: { module: string; level: string }[]
) {
  const raw = `crbn_${testId()}`;
  const { id } = await f.db
    .insertInto("apiKey")
    .values({
      name: raw,
      companyId: f.companyId,
      createdBy: "system",
      keyHash: createHash("sha256").update(raw).digest("hex"),
      scopes: JSON.stringify({})
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const grant of grants) {
    await f.db
      .insertInto("permission")
      .values({
        ...grant,
        companyId: f.companyId,
        apiKeyId: id,
        createdBy: "system"
      } as never)
      .execute();
  }
  return raw;
}

/** The same caller, both ways. */
type Caller = {
  name: string;
  identity: DatabaseIdentity;
  client: SupabaseClient<Database>;
};

async function callersOf(f: Awaited<ReturnType<typeof createCompany>>) {
  const admin = await employeeSession(
    f,
    [
      ...(["Sales", "Purchasing", "Inventory", "Items", "Accounting"] as const),
      ...(["Production", "Settings", "Users", "People", "Quality"] as const)
    ].map((module) => ({ module, level: "Full" as const })) as never
  );
  const seller = await employeeSession(f, [
    { module: "Sales", level: "View" } as never
  ]);
  const key = await apiKey(f, [{ module: "Sales", level: "View" }]);
  const callers: Caller[] = [
    {
      name: "an employee with every permission",
      identity: authenticated(admin.userId),
      client: admin.client
    },
    {
      name: "an employee who views sales",
      identity: authenticated(seller.userId),
      client: seller.client
    },
    {
      name: "an API key that views sales",
      identity: { role: "anon", apiKey: key },
      client: localApiKeyClient(key)
    },
    {
      name: "nobody",
      identity: { role: "anon" },
      client: localAnonClient()
    },
    {
      name: "the service role",
      identity: { role: "service_role" },
      client: localServiceRoleClient()
    }
  ];
  return callers;
}

// A company's own audit log table is made when the company first writes one.
// PostgREST learns of a new table only when it reloads its schema, and nothing
// reads those tables through it, so they are left out.
async function relations(db: Db) {
  const { rows } = await sql<{ name: Relation }>`
    SELECT c.relname AS name FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'p')
      AND NOT starts_with(c.relname, 'auditLog_')
    ORDER BY c.relname
  `.execute(db);
  return rows.map(({ name }) => name);
}

/** What a caller sees of a relation: its rows in no order, or the refusal. */
const seen = (result: { data: unknown; error: { code: string } | null }) =>
  result.error
    ? { refused: result.error.code }
    : { rows: (result.data as object[]).map(sorted).sort() };

/** Keys in order: only their order differs between the two. */
const sorted = (row: object) =>
  JSON.stringify(row, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : value
  );

/** The relations the caller sees differently, and how many rows matched. */
async function compare(
  names: readonly Relation[],
  { identity, client }: Pick<Caller, "identity" | "client">
) {
  const pool = new Pool({ connectionString: localDatabaseUrl(), max: 4 });
  const as = getCallerDatabase(pool, identity);
  const queue = [...names];
  const differences: object[] = [];
  let rows = 0;
  const work = async () => {
    for (let name = queue.pop(); name; name = queue.pop()) {
      const [rest, direct] = await Promise.all([
        client
          .from(name as "item")
          .select("*")
          .limit(1000),
        fetchMany(
          as
            .selectFrom(name as "item")
            .selectAll()
            .limit(1000)
        )
      ]);
      const [theirs, ours] = [seen(rest as never), seen(direct)];
      rows += ours.rows?.length ?? 0;
      // Nothing else writes meanwhile: the file runs alone (`ALONE`).
      if (JSON.stringify(theirs) !== JSON.stringify(ours)) {
        differences.push({ name, theirs, ours });
      }
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  await pool.end();
  return { differences, rows };
}

test("a caller sees the rows PostgREST shows them, in every table and view", async ({
  db,
  company,
  otherCompany
}) => {
  const names = await relations(db);
  const callers = [
    ...(await callersOf(company)),
    (await callersOf(otherCompany))[0]!
  ];
  const compared = await Promise.all(
    callers.map((caller) => compare(names, caller))
  );
  for (const [index, caller] of callers.entries()) {
    expect(compared[index]!.differences, caller.name).toEqual([]);
  }
  // It can fail: one caller's rows are not another's.
  const [admin, seller] = callers;
  const mixed = await compare(names, {
    identity: seller!.identity,
    client: admin!.client
  });
  expect(mixed.differences.length).toBeGreaterThan(10);
});

test("a caller with less sees less", async ({ company, pool }) => {
  const [admin, , , nobody] = await callersOf(company);
  const count = async (identity: DatabaseIdentity) =>
    (
      await fetchMany(
        getCallerDatabase(pool, identity).selectFrom("item").select("id")
      )
    ).data?.length;
  expect(await count(admin!.identity)).toBeGreaterThan(0);
  expect(await count(nobody!.identity)).toBe(0);
});

test("a caller changes only what they may", async ({ company, pool }) => {
  const [admin, seller] = await callersOf(company);
  const values = {
    name: "Caller's customer",
    readableId: testId(),
    companyId: company.companyId
  };
  const asAdmin = getCallerDatabase(pool, admin!.identity);
  const asSeller = getCallerDatabase(pool, seller!.identity);

  const refused = await fetchOne(
    asSeller.insertInto("customer").values(values).returning("id")
  );
  expect(refused.error).toMatchObject({ code: "42501" });

  const made = await fetchOne(
    asAdmin.insertInto("customer").values(values).returning(["id", "name"])
  );
  expect(made.data?.name).toBe("Caller's customer");

  const id = made.data!.id;
  const untouched = await fetchMany(
    asSeller
      .updateTable("customer")
      .set({ name: "Renamed" })
      .where("id", "=", id)
      .returning("id")
  );
  expect(untouched).toEqual({ data: [], error: null });
  expect(
    (
      await fetchMaybeOne(
        asAdmin.selectFrom("customer").select("name").where("id", "=", id)
      )
    ).data
  ).toEqual({ name: "Caller's customer" });
});

test("a transaction is the caller's, and rolls back whole", async ({
  company,
  pool
}) => {
  const [admin] = await callersOf(company);
  const as = getCallerDatabase(pool, admin!.identity);
  const values = {
    name: "Rolled back",
    readableId: testId(),
    companyId: company.companyId
  };
  await expect(
    as
      .transaction()
      .setIsolationLevel("serializable")
      .execute(async (trx) => {
        const who = await sql<{ uid: string; level: string }>`
          SELECT auth.uid()::text AS uid, current_setting('transaction_isolation') AS level
        `.execute(trx);
        expect(who.rows).toEqual([
          { uid: admin!.identity.claims?.sub, level: "serializable" }
        ]);
        await trx.insertInto("customer").values(values).execute();
        throw new Error("no");
      })
  ).rejects.toThrow("no");
  const found = await fetchMany(
    as.selectFrom("customer").select("id").where("name", "=", "Rolled back")
  );
  expect(found).toEqual({ data: [], error: null });
});

test("nothing of a caller stays on the connection", async ({
  company,
  pool
}) => {
  const callers = await callersOf(company);
  const left = async () => {
    const { rows } = await pool.query(`
      SELECT current_user AS who,
             current_setting('role') AS role,
             coalesce(current_setting('request.jwt.claims', true), '') AS claims,
             coalesce(current_setting('request.headers', true), '') AS headers,
             now() = statement_timestamp() AS outside_a_transaction
    `);
    return rows[0];
  };
  const clean = await left();
  const uid = (as: ReturnType<typeof getCallerDatabase>) =>
    sql<{ uid: string | null; key: string | null }>`
      SELECT auth.uid()::text AS uid,
             current_setting('request.headers', true)::json ->> 'carbon-key' AS key
    `.execute(as);

  for (const [i, { identity }] of [...callers, ...callers].entries()) {
    const as = getCallerDatabase(pool, identity);
    const expected = {
      uid: identity.claims?.sub ?? null,
      key: identity.apiKey ?? null
    };
    if (i % 3 === 0) {
      const failed = await runWrite(
        as.insertInto("customer").values({ name: "x", companyId: "nowhere" })
      );
      expect(failed.error).not.toBeNull();
    }
    if (i % 3 === 1) {
      await expect(
        sql`SELECT pg_terminate_backend(pg_backend_pid())`.execute(
          getCallerDatabase(pool, { role: "service_role" })
        )
      ).rejects.toThrow();
    }
    expect((await uid(as)).rows).toEqual([expected]);
    expect(await left()).toEqual(clean);
  }
});

test("a query whose settings fail never runs", async ({ company, pool }) => {
  const as = getCallerDatabase(pool, { role: "no_such_role" as never });
  const values = {
    name: "Written by nobody",
    readableId: testId(),
    companyId: company.companyId
  };
  const { error } = await runWrite(as.insertInto("customer").values(values));
  expect(error?.message).toContain("no_such_role");
  await expect(
    as
      .transaction()
      .execute((trx) => trx.insertInto("customer").values(values).execute())
  ).rejects.toThrow("no_such_role");
  const { rows } = await pool.query(
    'SELECT 1 FROM customer WHERE "readableId" = $1',
    [values.readableId]
  );
  expect(rows).toEqual([]);
});

test("a value cannot end the settings it is in", async ({ pool }) => {
  const as = getCallerDatabase(pool, {
    role: "anon",
    claims: { sub: `'; RESET ROLE; --` },
    apiKey: `\\'; RESET ROLE; --`
  });
  const { rows } = await sql<{ who: string; key: string }>`
    SELECT current_user AS who,
           current_setting('request.headers')::json ->> 'carbon-key' AS key
  `.execute(as);
  expect(rows).toEqual([{ who: "anon", key: `\\'; RESET ROLE; --` }]);
});

test("a statement past the role's time limit is an error", async ({ pool }) => {
  const as = getCallerDatabase(pool, { role: "anon" });
  const started = Date.now();
  await expect(sql`SELECT pg_sleep(10)`.execute(as)).rejects.toThrow(
    /statement timeout/
  );
  expect(Date.now() - started).toBeLessThan(6_000);
});

test("a failed commit fails the write it ends", async ({ pool }) => {
  const as = getCallerDatabase(pool, { role: "service_role" });
  await expect(
    as.transaction().execute(async (trx) => {
      await sql`CREATE TEMP TABLE parent (id int PRIMARY KEY) ON COMMIT DROP`.execute(
        trx
      );
      await sql`CREATE TEMP TABLE child (id int REFERENCES parent DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP`.execute(
        trx
      );
      await sql`INSERT INTO child VALUES (1)`.execute(trx);
    })
  ).rejects.toThrow(/foreign key/);
});

test("rows have PostgREST's shape, from a read, an embed and a write", async ({
  company,
  client,
  pool
}) => {
  const as = getCallerDatabase(pool, { role: "service_role" });
  const rest = await client
    .from("item")
    .select("*, itemCost(*)")
    .eq("companyId", company.companyId)
    .order("id");
  const direct = await fetchMany(
    as
      .selectFrom("item")
      .selectAll()
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom("itemCost")
            .selectAll()
            .whereRef("itemCost.itemId", "=", "item.id")
        ).as("itemCost")
      )
      .where("companyId", "=", company.companyId)
      .orderBy("id")
  );
  expect(rest.data?.length).toBeGreaterThan(0);
  expect(direct.data?.map(sorted)).toEqual((rest.data as object[]).map(sorted));

  const id = rest.data![0]!.id;
  const restWrite = await client
    .from("item")
    .update({ name: "Renamed" })
    .eq("id", id)
    .select("id, name, createdAt, type")
    .single();
  const directWrite = await fetchOne(
    as
      .updateTable("item")
      .set({ name: "Renamed" })
      .where("id", "=", id)
      .returning(["id", "name", "createdAt", "type"])
  );
  expect(directWrite.data).toEqual(restWrite.data);
});

test("a write inside a read's WITH still runs", async ({ company, pool }) => {
  const as = getCallerDatabase(pool, { role: "service_role" });
  const made = await fetchOne(
    as
      .with("made", (db) =>
        db
          .insertInto("customer")
          .values({
            name: "From a WITH",
            readableId: testId(),
            companyId: company.companyId
          })
          .returning(["id", "name"])
      )
      .selectFrom("made")
      .selectAll()
  );
  expect(made.error).toBeNull();
  expect(made.data?.name).toBe("From a WITH");
});

test("JSON and arrays are written as PostgREST writes them", async ({
  company,
  client,
  pool
}) => {
  const as = getCallerDatabase(pool, { role: "service_role" });
  const row = {
    companyId: company.companyId,
    name: testId(),
    tags: ["a", "b, c", 'd"e'],
    customFields: { list: [1, { two: ["x"] }], none: null, text: "it's" },
    createdBy: "system"
  };
  const values = { ...row, readableId: testId() };
  const direct = await fetchOne(
    as
      .insertInto("customer")
      .values(values)
      .returning(["id", "tags", "customFields", "createdAt"])
  );
  expect(direct.error).toBeNull();
  const rest = await client
    .from("customer")
    .select("id, tags, customFields, createdAt")
    .eq("id", direct.data!.id)
    .single();
  expect(direct.data).toEqual(rest.data);
  expect(direct.data).toMatchObject({
    tags: row.tags,
    customFields: row.customFields
  });

  const customFields = [1, "two", { three: 3 }];
  const updated = await fetchOne(
    as
      .updateTable("customer")
      .set({ customFields, tags: [] })
      .where("id", "=", direct.data!.id)
      .returning(["tags", "customFields"])
  );
  expect(updated).toEqual({ data: { tags: [], customFields }, error: null });

  const none = await fetchMany(
    as.insertInto("customer").values([]).returning("id")
  );
  expect(none).toEqual({ data: [], error: null });
  const several = await fetchMany(
    as
      .insertInto("customer")
      .values([
        { ...row, name: testId(), readableId: testId() },
        { ...row, name: testId(), readableId: testId(), tags: null }
      ])
      .returning("tags")
  );
  expect(several.data).toEqual([{ tags: row.tags }, { tags: null }]);
});

test("one row means one row", async ({ company, pool }) => {
  const as = getCallerDatabase(pool, { role: "service_role" });
  const items = as
    .selectFrom("item")
    .select("id")
    .where("companyId", "=", company.companyId);
  expect((await fetchOne(items.where("id", "=", "nothing"))).error?.code).toBe(
    "PGRST116"
  );
  expect(await fetchMaybeOne(items.where("id", "=", "nothing"))).toEqual({
    data: null,
    error: null
  });
  expect((await fetchMany(items)).data?.length).toBeGreaterThan(1);
  expect((await fetchOne(items)).error?.code).toBe("PGRST116");
  expect((await fetchMaybeOne(items)).error?.code).toBe("PGRST116");
});

test("a query that is wrong is thrown, not returned", async () => {
  const broken = {
    execute: () => Promise.reject(new TypeError("x is not a function"))
  };
  await expect(fetchMany(broken)).rejects.toThrow(TypeError);
});
