// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL) and the PostgREST `crbn up`
// started; skipped without them.

import { createHash } from "node:crypto";
import type { ServiceContext } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { createClient } from "@supabase/supabase-js";
import { insertCompany } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { postingPermissions } from "~/modules/postings.server";
import { invokePosting } from "~/modules/shared/shared.service";

type Scratch = {
  db: Kysely<KyselyDatabase>;
  companyId: string;
  groupId: string;
  /** A client authenticated by a real API key of the company. */
  keyClient: ReturnType<typeof createClient<Database>>;
};

/** A grant of the scratch key: a module and its level, or one page of it. */
type KeyGrant = { module: string; page?: string; level: string };

/**
 * A company, its group and an API key holding `grants`, deleted afterwards.
 * Committed: the key is authenticated through PostgREST, which cannot see
 * an open transaction.
 */
async function withScratch(
  db: Db,
  grants: KeyGrant[],
  fn: (s: Scratch) => Promise<void>
) {
  const prefix = testId();
  const companyId = `${prefix}-company`;
  const groupId = `${prefix}-group`;
  const rawKey = `crbn_${prefix}`;
  await db.transaction().execute(async (trx) => {
    await insertCompany(trx, {
      prefix,
      companyId,
      groupId
    });
    const key = await trx
      .insertInto("apiKey")
      .values({
        name: prefix,
        companyId,
        createdBy: "system",
        keyHash: createHash("sha256").update(rawKey).digest("hex"),
        scopes: JSON.stringify({})
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (grants.length) {
      await trx
        .insertInto("permission")
        .values(
          grants.map((grant) => ({
            companyId,
            apiKeyId: key.id,
            module: grant.module,
            page: grant.page ?? null,
            level: grant.level,
            createdBy: "system"
          })) as never
        )
        .execute();
    }
  });
  await fn({
    db,
    companyId,
    groupId,
    keyClient: createClient<Database>("http://localhost:54321", "anon", {
      global: { headers: { "carbon-key": rawKey } }
    })
  });
}

/** What the body ran as, and the company group it was given. */
const whoRan = async (ctx: ServiceContext) => ({
  actor: ctx.actor.type,
  groupId: ctx.company.groupId
});

test("refuses a caller whose key lacks the posting's permission", ({ db }) =>
  withScratch(db, [], async ({ db, companyId, keyClient }) => {
    const result = await invokePosting(
      { db, companyId, userId: "system", client: keyClient },
      "test-posting",
      {},
      whoRan,
      { as: Permissions.Inventory.Quantities.Edit }
    );
    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({ status: 403 });
  }));

test("runs as the system once the caller holds the permission", ({ db }) =>
  withScratch(
    db,
    [{ module: "Inventory", level: "Edit" }],
    async ({ db, companyId, groupId, keyClient }) => {
      const result = await invokePosting(
        { db, companyId, userId: "system", client: keyClient },
        "test-posting",
        {},
        whoRan,
        { as: Permissions.Inventory.Quantities.Edit }
      );
      // The group is read from the company when the handles carry none.
      expect(result).toEqual({
        data: { actor: "system", groupId },
        error: null
      });
    }
  ));

test("refuses a keyed value with no rule as invalid input", ({ db }) =>
  withScratch(
    db,
    [{ module: "Inventory", level: "Create" }],
    async ({ db, companyId, keyClient }) => {
      const result = await invokePosting(
        { db, companyId, userId: "system", client: keyClient },
        "test-posting",
        { mode: "constructor" },
        whoRan,
        {
          as: {
            by: "mode",
            rules: { scan: Permissions.Inventory.Kanbans.Create }
          }
        }
      );
      expect(result.error).toMatchObject({
        status: 400,
        message: "Invalid input — mode: expected one of scan"
      });
    }
  ));

test("runs handles without a client as the system", ({ db }) =>
  withScratch(db, [], async ({ db, companyId, groupId }) => {
    const result = await invokePosting(
      { db, companyId, userId: "system" },
      "test-posting",
      {},
      whoRan
    );
    expect(result).toEqual({ data: { actor: "system", groupId }, error: null });
  }));

test("refuses to run a caller's client with no permission to check", ({ db }) =>
  withScratch(db, [], async ({ db, companyId, keyClient }) => {
    await expect(
      invokePosting(
        // @ts-expect-error handles with a client require `as`
        { db, companyId, userId: "system", client: keyClient },
        "test-posting",
        {},
        whoRan
      )
    ).rejects.toThrow("need `as`");
  }));

// The MES posts a person's own timesheet as that person: their own time needs
// company membership only, another person's needs the posting's page.
test("admits a member's own time and refuses someone else's", async ({
  company
}) => {
  const member = await employeeSession(company, [
    { module: "Production", page: null, level: "View" }
  ]);
  const save = (employeeId: string) =>
    invokePosting(
      {
        db: company.db,
        companyId: company.companyId,
        userId: member.userId,
        client: member.client
      },
      "test-posting",
      { employeeId },
      whoRan,
      { as: postingPermissions["save-timesheet-entry"] }
    );

  expect(await save(member.userId)).toEqual({
    data: { actor: "system", groupId: company.groupId },
    error: null
  });
  const other = await save(crypto.randomUUID());
  expect(other.data).toBeNull();
  expect(other.error).toMatchObject({ status: 403 });
});
