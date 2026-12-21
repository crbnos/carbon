// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An audit entry is never lost: a company's first write creates its table
// without locking anyone else out, and a write that fails throws.

import type { Database } from "@carbon/database";
import { insertAuditLogEntries } from "@carbon/ee/audit.server";
import {
  type AuditPayload,
  writeAuditEvent,
  writeCompanyAudit
} from "@packages/jobs/src/inngest/functions/events/audit";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { createCompany } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { fastForwarding } from "@tests/helpers/time";
import { type Kysely, sql } from "kysely";

const entry = {
  tableName: "customer" as const,
  entityType: "customer" as const,
  entityId: "c1",
  recordId: "c1",
  operation: "UPDATE" as const,
  actorId: null,
  diff: { name: { old: "a", new: "b" } }
};

const record = (
  companyId: string,
  table = "customer"
): AuditPayload["records"][number] => ({
  companyId,
  actorId: null,
  handlerConfig: {},
  event: {
    table,
    operation: "UPDATE",
    recordId: "c1",
    old: { id: "c1", name: "a" },
    new: { id: "c1", name: "b" },
    timestamp: "2026-11-29T00:00:00Z"
  }
});

const write = (db: Kysely<any>, companyId: string) =>
  sql`SELECT insert_audit_log_batch(${companyId}, ARRAY[${JSON.stringify(entry)}]::jsonb[])`.execute(
    db
  );

const written = async (db: Kysely<any>, companyId: string) =>
  (
    await sql<{
      entityId: string;
      operation: string;
    }>`SELECT "entityId", "operation" FROM ${sql.id(`auditLog_${companyId}`)}`.execute(
      db
    )
  ).rows;

const enable = (f: Awaited<ReturnType<typeof createCompany>>) =>
  f.db
    .updateTable("company")
    .set({ auditLogEnabled: true })
    .where("id", "=", f.companyId)
    .execute();

/** `client`, whose requests to `path` PostgREST answers with `error`: `times`
 *  times, then as usual. */
function failing(
  client: SupabaseClient<Database>,
  path: string,
  error: object,
  times = Number.POSITIVE_INFINITY
) {
  let left = times;
  const { supabaseUrl, supabaseKey } = client as unknown as {
    supabaseUrl: string;
    supabaseKey: string;
  };
  return createClient<Database>(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: (input, init) => {
        if (left > 0 && new URL(String(input)).pathname.endsWith(path)) {
          left--;
          return Promise.resolve(Response.json(error, { status: 500 }));
        }
        return fetch(input, init);
      }
    }
  });
}

test("a company's first audit write locks none of Supabase's own tables", async ({
  company,
  db
}) => {
  const locked = await db.transaction().execute(async (trx) => {
    await write(trx, company.companyId);
    const { rows } = await sql<{ relation: string }>`
          SELECT l.relation::regclass::text AS relation
            FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
           WHERE l.pid = pg_backend_pid() AND l.mode = 'AccessExclusiveLock'
             AND c.relnamespace IN ('auth'::regnamespace, 'storage'::regnamespace, 'realtime'::regnamespace)`.execute(
      trx
    );
    return rows;
  });
  expect(locked).toEqual([]);
  expect(await written(db, company.companyId)).toHaveLength(1);
});

test("two first writes of a company at once both land", async ({
  company,
  connect,
  db
}) => {
  const other = await connect();
  // The second waits for the first's table, then finds it.
  let second: Promise<unknown> | undefined;
  await db.transaction().execute(async (trx) => {
    await write(trx, company.companyId);
    second = write(other, company.companyId);
    second.catch(() => undefined);
    await sql`SELECT pg_sleep(0.3)`.execute(trx);
  });
  await second;
  expect(await written(db, company.companyId)).toHaveLength(2);
});

test("a new audit table is append-only, and the API roles reach none of it", async ({
  company,
  db
}) => {
  const table = sql.id(`auditLog_${company.companyId}`);
  await write(db, company.companyId);
  await expect(
    sql`UPDATE ${table} SET "actorId" = 'someone else'`.execute(db)
  ).rejects.toThrow("append-only");
  await expect(sql`DELETE FROM ${table}`.execute(db)).rejects.toThrow(
    "cannot be deleted"
  );
  for (const role of ["anon", "authenticated"]) {
    const seen = await db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('role', ${role}, true)`.execute(trx);
      return (await sql`SELECT * FROM ${table}`.execute(trx)).rows;
    });
    expect(seen).toEqual([]);
    await expect(
      db.transaction().execute(async (trx) => {
        await sql`SELECT set_config('role', ${role}, true)`.execute(trx);
        await sql`INSERT INTO ${table} ("tableName", "entityType", "entityId", "operation") VALUES ('x', 'x', 'x', 'INSERT')`.execute(
          trx
        );
      })
    ).rejects.toMatchObject({ code: "42501" }); // insufficient_privilege
  }
});

test("the audit job writes a company's changes", async ({
  client,
  company,
  db
}) => {
  await enable(company);
  expect(
    await writeCompanyAudit(client, company.companyId, [
      record(company.companyId)
    ])
  ).toEqual({ inserted: 1, skipped: 0, failed: 0 });
  expect(await written(db, company.companyId)).toEqual([
    { entityId: "c1", operation: "UPDATE" }
  ]);
});

// A step that returns is done: only one that throws is run again.
test("the audit job's step throws when the company or a record's parent cannot be read, or the entries cannot be written", async ({
  client,
  company
}) => {
  await enable(company);
  for (const [path, message] of [
    ["/company", "Failed to read the company"],
    ["/customerContact", "Failed to read a record's parent"],
    ["/rpc/insert_audit_log_batch", "Failed to insert audit log entries"]
  ] as const) {
    await expect(
      writeCompanyAudit(
        failing(client, path, { message: "down", code: "XX000" }),
        company.companyId,
        // A contact's parent is read from its customer's link to it.
        [record(company.companyId), record(company.companyId, "contact")]
      )
    ).rejects.toThrow(message);
  }
});

test("a company whose write fails does not stop the next one's, and the run fails", async ({
  client,
  company,
  otherCompany,
  db
}) => {
  await enable(company);
  await enable(otherCompany);
  // A table of the wrong shape: the insert fails.
  await sql`CREATE TABLE ${sql.id(`auditLog_${company.companyId}`)} ("id" TEXT, "entityId" TEXT, "recordId" TEXT)`.execute(
    db
  );
  await expect(
    writeAuditEvent(
      client,
      [record(company.companyId), record(otherCompany.companyId)],
      { run: (_id, work) => work() }
    )
  ).rejects.toThrow(company.companyId);
  expect(await written(otherCompany.db, otherCompany.companyId)).toHaveLength(
    1
  );
});

test("a direct audit write is tried again when nothing was written, and only then", async ({
  client,
  company,
  db
}) => {
  const path = "/rpc/insert_audit_log_batch";
  // A retry waits 200 ms, then 400 ms.
  const insert = (code: string, times: number) =>
    fastForwarding(() =>
      insertAuditLogEntries(
        failing(client, path, { code, message: "refused" }, times),
        company.companyId,
        [entry]
      )
    );
  expect(await insert("40P01", 2)).toBe(1);
  await expect(insert("40P01", 3)).rejects.toThrow("refused");
  await expect(insert("42501", 1)).rejects.toThrow("refused");
  expect(await written(db, company.companyId)).toHaveLength(1);
});
