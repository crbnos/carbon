// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash } from "node:crypto";
import { resolvePermissions } from "@carbon/api/permissions";
import type { Database } from "@carbon/database";
import { type PageGate, pageById, Permissions } from "@carbon/database/access";
import type { KyselyDatabase } from "@carbon/database/client";
import { SUPABASE_SERVICE_ROLE_KEY } from "@carbon/env";
import { ForbiddenError } from "@carbon/errors";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { insertCompany } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { type Kysely, sql } from "kysely";
import { describe } from "vitest";
import {
  authorizePostingCaller,
  type PostingCredential,
  postingCredential
} from "~/modules/shared/shared.service";

const jwt = (payload: object) =>
  `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

type Caller = Parameters<typeof authorizePostingCaller>[0] & {
  caller: PostingCredential;
};
const authorize = (
  ctx: Caller,
  required: Parameters<typeof authorizePostingCaller>[2]
) => authorizePostingCaller(ctx, ctx.caller, required);

/**
 * A member of a company of their own. Built here rather than read from
 * whatever the database holds: a freshly migrated one has no users.
 */
const newMember = () => {
  const prefix = testId();
  return { prefix, companyId: `${prefix}-company`, userId: `${prefix}-user` };
};

async function insertMember(
  db: Kysely<KyselyDatabase>,
  member: { prefix: string; companyId: string; userId: string }
) {
  const { prefix, companyId, userId } = member;
  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  await db
    .insertInto("user")
    .values({ id: userId, email: `${prefix}@example.com` })
    .execute();
  await insertCompany(db, {
    prefix: prefix,
    companyId: companyId,
    groupId: `${prefix}-group`
  });
  await db
    .insertInto("userToCompany")
    .values({ userId, companyId, role: "employee" })
    .execute();
  await sql`SET LOCAL session_replication_role = origin`.execute(db);
}

const fields = {
  db: {} as Kysely<KyselyDatabase>,
  companyId: "co1",
  userId: "u1"
};

describe("authorizePostingCaller", () => {
  test("lets the system through without reading claims", async () => {
    await expect(
      authorize(
        { ...fields, caller: { type: "system" } },
        Permissions.Inventory.Receipts.Edit
      )
    ).resolves.toBeUndefined();
  });
});

describe("postingCredential", () => {
  const clientWith = (key: string, headers: Record<string, string> = {}) =>
    createClient<Database>("http://localhost:54321", key, {
      global: { headers }
    });

  test("makes a carbon-key client an API key, whatever user it names", async () => {
    expect(
      postingCredential(
        clientWith("anon-key", { "carbon-key": "crbn_k" }),
        fields.userId
      )
    ).toEqual({ type: "apiKey", apiKey: "crbn_k" });
  });

  test("makes the service-role client the system", async () => {
    expect(
      postingCredential(clientWith(SUPABASE_SERVICE_ROLE_KEY!), fields.userId)
    ).toEqual({ type: "system" });
  });

  test("binds a user's client to its own userId", async () => {
    const own = clientWith("anon-key", {
      Authorization: `Bearer ${jwt({ sub: "u1", role: "authenticated" })}`
    });
    expect(postingCredential(own, fields.userId)).toEqual({
      type: "user",
      client: own
    });

    const other = clientWith("anon-key", {
      Authorization: `Bearer ${jwt({ sub: "u2", role: "authenticated" })}`
    });
    expect(() => postingCredential(other, fields.userId)).toThrow(
      ForbiddenError
    );
    expect(() =>
      postingCredential(clientWith("anon-key"), fields.userId)
    ).toThrow(ForbiddenError);
  });
});

describe("authorizePostingCaller (API key)", () => {
  /**
   * A context for a real `apiKey` row of a member's own company. Committed:
   * the caller check reads the key the way `authorize` does, through its own
   * client.
   */
  async function keyCaller(
    db: Db,
    row: {
      expiresAt: string | null;
      grant?: { module: string; level: string };
    }
  ): Promise<Caller> {
    const { companyId, userId, prefix } = newMember();
    const rawKey = `crbn_test_${crypto.randomUUID()}`;
    await db.transaction().execute(async (trx) => {
      await insertMember(trx, { companyId, userId, prefix });
    });
    const key = await db
      .insertInto("apiKey")
      .values({
        name: "authorize test",
        companyId,
        createdBy: userId,
        keyHash: createHash("sha256").update(rawKey).digest("hex"),
        scopes: JSON.stringify({}),
        expiresAt: row.expiresAt
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (row.grant) {
      await sql`
        INSERT INTO "permission" ("companyId", "apiKeyId", "module", "level", "createdBy")
        VALUES (${companyId}, ${key.id}, ${row.grant.module}, ${row.grant.level}, ${userId})
      `.execute(db);
    }
    return {
      db,
      companyId,
      userId,
      caller: postingCredential(
        createClient<Database>("http://localhost:54321", "anon-key", {
          global: { headers: { "carbon-key": rawKey } }
        }),
        userId
      )
    };
  }

  test("refuses a key with no grant in the company, even for {}", async ({
    db
  }) => {
    const ctx = await keyCaller(db, { expiresAt: null });
    await expect(authorize(ctx, {})).rejects.toMatchObject({ status: 403 });
    await expect(authorize(ctx, "employee")).rejects.toMatchObject({
      status: 403
    });
    // The key's creator could hold this; the key does not.
    await expect(
      authorize(ctx, Permissions.Inventory.Receipts.View)
    ).rejects.toMatchObject({ status: 403 });
  });

  test("passes a key whose grants cover the requirement", async ({ db }) => {
    const ctx = await keyCaller(db, {
      expiresAt: null,
      grant: { module: "Inventory", level: "Edit" }
    });
    await expect(authorize(ctx, {})).resolves.toBeUndefined();
    // A module grant covers every page of the module, at its level.
    await expect(
      authorize(ctx, Permissions.Inventory.Receipts.Edit)
    ).resolves.toBeUndefined();
    await expect(
      authorize(ctx, Permissions.Inventory.Shipments.Edit)
    ).resolves.toBeUndefined();
    await expect(
      authorize(ctx, Permissions.Inventory.Receipts.Full)
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      authorize(ctx, Permissions.Invoicing.Payments.Edit)
    ).rejects.toMatchObject({ status: 403 });
  });

  test("refuses an expired key", async ({ db }) => {
    const ctx = await keyCaller(db, {
      expiresAt: "2000-01-01T00:00:00Z",
      grant: { module: "Inventory", level: "Edit" }
    });
    await expect(authorize(ctx, {})).rejects.toMatchObject({
      status: 403
    });
  });
});

describe("authorizePostingCaller (user)", () => {
  /** The caller's client as far as the claims read goes: `get_claims`, answered by the test database. */
  const claimsClient = (db: Kysely<KyselyDatabase>) =>
    ({
      rpc: async (_fn: string, args: { uid: string; company: string }) => {
        const { rows } = await sql<{ claims: unknown }>`
          SELECT get_claims(${args.uid}, ${args.company}) AS claims
        `.execute(db);
        return { data: rows[0]?.claims ?? null, error: null };
      }
    }) as unknown as SupabaseClient<Database>;

  /** An employee of a company of their own who holds Edit on the Inventory
   *  module, and `held`, a page that grant covers. */
  async function createEmployee(db: Db) {
    const member = newMember();
    await insertMember(db, member);
    await sql`
      INSERT INTO "permission" ("companyId", "userId", "module", "level", "createdBy")
      VALUES (${member.companyId}, ${member.userId}, 'Inventory', 'Edit', ${member.userId})
    `.execute(db);
    const held = "inventory.receipts";
    // A page that takes an Edit grant.
    expect(pageById(held)).toMatchObject({ id: held, maxLevel: "Full" });
    return {
      fields: { db, companyId: member.companyId, userId: member.userId },
      held
    };
  }

  test("admits a permission the user holds, in their company only", async ({
    transaction: { db }
  }) => {
    const { fields, held } = await createEmployee(db);
    const gate = { [held]: "Edit" } as PageGate;
    await expect(
      authorize(
        {
          ...fields,
          caller: { type: "user", client: claimsClient(fields.db) }
        },
        gate
      )
    ).resolves.toBeUndefined();
    await expect(
      authorize(
        {
          ...fields,
          companyId: "not-theirs",
          caller: { type: "user", client: claimsClient(fields.db) }
        },
        gate
      )
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      authorize(
        {
          ...fields,
          caller: { type: "user", client: claimsClient(fields.db) }
        },
        {
          "no-such-page": "Edit"
        } as PageGate
      )
    ).rejects.toMatchObject({ status: 403 });
  });

  test("applies the rule the input's type selects", async ({
    transaction: { db }
  }) => {
    const { fields, held } = await createEmployee(db);
    const rule = {
      by: "type",
      rules: {
        internal: "system",
        open: { [held]: "Edit" } as PageGate
      }
    } as const;
    const user: Caller = {
      ...fields,
      caller: { type: "user", client: claimsClient(fields.db) }
    };
    await expect(
      authorize(user, resolvePermissions(rule, { type: "internal" }))
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      authorize(user, resolvePermissions(rule, { type: "open" }))
    ).resolves.toBeUndefined();
  });
});
