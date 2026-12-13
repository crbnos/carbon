// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A restore replaces a company's data in place and waits for its owner:
// revert puts back exactly what was there before it, keep makes it final and
// drops the copy a revert would have used. Storage is faked: a map of its
// objects that lists, reads, writes and removes them as Storage's API does.

import { writeCompanyBackup } from "@packages/jobs/src/backups/dump";
import { backupDir } from "@packages/jobs/src/backups/format";
import { RESTORE_INTEGRATION } from "@packages/jobs/src/backups/runs";
import { getJobDatabaseClient } from "@packages/jobs/src/db";
import {
  claimCompanyRestore,
  keepCompanyRestore,
  restoreCompanyFromBackup,
  revertCompanyRestore
} from "@packages/jobs/src/inngest/functions/tasks/company-restore";
import { type Company, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";

/** Storage's objects, by `<bucket>/<path>`. */
const objects = new Map<string, ArrayBuffer>();

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    const [, rest] = pathname.split("/storage/v1/object/");
    if (!rest) return network(input, init);
    const method = init?.method ?? "GET";
    if (rest.startsWith("list/")) {
      const bucket = rest.slice("list/".length);
      const {
        prefix = "",
        limit = 100,
        offset = 0
      } = JSON.parse(String(init?.body));
      const base = `${bucket}/${prefix ? `${prefix}/` : ""}`;
      const entries = new Map<string, number | null>();
      for (const [key, body] of objects) {
        if (!key.startsWith(base)) continue;
        const [head = "", ...more] = key.slice(base.length).split("/");
        entries.set(head, more.length > 0 ? null : body.byteLength);
      }
      return Response.json(
        [...entries]
          .toSorted(([a], [b]) => a.localeCompare(b))
          .slice(offset, offset + limit)
          .map(([name, size]) => ({
            name,
            id: size === null ? null : name,
            metadata: size === null ? null : { size }
          }))
      );
    }
    if (method === "DELETE") {
      const { prefixes } = JSON.parse(String(init?.body)) as {
        prefixes: string[];
      };
      for (const path of prefixes) objects.delete(`${rest}/${path}`);
      return Response.json([]);
    }
    if (method === "POST" || method === "PUT") {
      objects.set(rest, await new Response(init?.body).arrayBuffer());
      return Response.json({ Key: rest, Id: rest });
    }
    const body = objects.get(rest);
    return body
      ? new Response(body)
      : Response.json({ statusCode: "404" }, { status: 400 });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const logger = { info() {}, warn() {}, error() {} };

/** Its customer's name: what the backup holds, and what changes after it. */
async function customerName({ db, companyId, customerId }: Company) {
  const { name } = await db
    .selectFrom("customer")
    .select("name")
    .where("id", "=", customerId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  return name;
}

const rename = ({ db, companyId, customerId }: Company, name: string) =>
  db
    .updateTable("customer")
    .set({ name })
    .where("id", "=", customerId)
    .where("companyId", "=", companyId)
    .execute();

/** A backup of the company as it is now; its name. Over the jobs' pool, as
 *  the export job runs: the dump holds its snapshot on one connection while it
 *  reads the tables on others. */
async function backUp(
  f: Company,
  client: Parameters<typeof writeCompanyBackup>[0]
) {
  const { name } = await writeCompanyBackup(client, getJobDatabaseClient(), {
    companyId: f.companyId,
    userId: USER,
    includeStorage: "none"
  });
  return name;
}

/** Restores `backup` into the company, as the restore job does. */
async function restore(f: Company, backup: string) {
  const run = {
    companyId: f.companyId,
    userId: USER,
    filePath: backup,
    restoreRunId: crypto.randomUUID(),
    includeStorage: "none" as const
  };
  await claimCompanyRestore(run);
  const result = await restoreCompanyFromBackup(run, logger);
  const { restoreRunId } = run;
  if (!("snapshotPath" in result)) throw new Error("the restore was skipped");
  if (!result.snapshotPath) throw new Error("the restore kept no snapshot");
  return { restoreRunId, snapshot: result.snapshotPath };
}

/** Whether a restore still waits to be kept or reverted. */
const pending = async ({ db, companyId }: Company) =>
  (
    await db
      .selectFrom("externalIntegrationMapping")
      .select("id")
      .where("integration", "=", RESTORE_INTEGRATION)
      .where("companyId", "=", companyId)
      .execute()
  ).length > 0;

/** Whether storage still holds the pre-restore copy. */
const snapshotKept = (f: Company, snapshot: string) =>
  [...objects.keys()].some((key) =>
    key.startsWith(`${f.companyId}/${backupDir(snapshot)}/`)
  );

test("a reverted restore puts back what was there before it, and a kept one stays and drops its copy", async ({
  company,
  client
}) => {
  await rename(company, "Before the backup");
  const backup = await backUp(company, client);
  await rename(company, "After the backup");

  const first = await restore(company, backup);
  expect(await customerName(company)).toBe("Before the backup");
  expect(await pending(company)).toBe(true);

  await revertCompanyRestore(
    { companyId: company.companyId, restoreRunId: first.restoreRunId },
    logger
  );
  expect(await customerName(company)).toBe("After the backup");
  expect(await pending(company)).toBe(false);
  expect(snapshotKept(company, first.snapshot)).toBe(false);

  const second = await restore(company, backup);
  expect(snapshotKept(company, second.snapshot)).toBe(true);
  await keepCompanyRestore(
    { companyId: company.companyId, restoreRunId: second.restoreRunId },
    logger
  );
  expect(await customerName(company)).toBe("Before the backup");
  expect(await pending(company)).toBe(false);
  expect(snapshotKept(company, second.snapshot)).toBe(false);
});
