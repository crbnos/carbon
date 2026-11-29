// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. Which connection answers
// for an email domain, what proving or dropping a domain does to the sign-in
// identities, and which accounts a refused sign-in may delete. Only DNS and
// GoTrue's admin API are faked; the fake GoTrue keeps its rows in the same
// `auth` tables the real one does.

import type { Database } from "@carbon/database";
import {
  addSsoDomain,
  deactivateSsoConnection,
  deleteJitSsoUser,
  getSsoAwareInviteLink,
  getSsoConnection,
  getSsoConnectionByDomain,
  getSsoConnectionByProviderId,
  isSsoRequiredForEmail,
  linkSsoIdentityToUser,
  migrateUserToSso,
  removeSsoDomain,
  seedSsoIdentityForUser,
  upsertSsoConnection,
  verifySsoDomain
} from "@carbon/ee/sso.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, vi } from "vitest";
// Not in the package's exports: only its own flows may delete a provider.
import { findOrphanedSsoProviders } from "@packages/ee/src/sso/provisioning.server";
import {
  connectLocalTestDatabase,
  hasLocalDatabase,
  removeTestRows
} from "../fixtures/local-database";
import { postgrestTest } from "../fixtures/local-supabase";

// `@carbon/env` reads these as it loads, so they are set before any import.
const dns = vi.hoisted(() => {
  vi.stubEnv("CARBON_EDITION", "enterprise");
  vi.stubEnv("AUTH_PROVIDERS", "email,sso");
  return { txt: new Map<string, string>(), lookups: [] as string[] };
});

vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Resolver: class {
    setServers() {}
    async resolveTxt(host: string) {
      dns.lookups.push(host);
      const value = dns.txt.get(host);
      if (!value) throw Object.assign(new Error(host), { code: "ENOTFOUND" });
      return [[value]];
    }
  }
}));

type Db = Awaited<ReturnType<typeof connectLocalTestDatabase>>;
let db: Db;

const prefix = `sso-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const ADMIN = `${prefix}-admin`;
const companies: string[] = [];
const authUsers: string[] = [];
const providers: string[] = [];
let next = 0;

/** A domain no other test or run uses. */
const newDomain = () => `${prefix}-${next++}.example`;

beforeAll(async () => {
  if (!hasLocalDatabase) return;
  db = await connectLocalTestDatabase({ maxConnections: 2 });
  await db
    .insertInto("user")
    .values({
      id: ADMIN,
      email: `${ADMIN}@carbon.ms`,
      firstName: "Sso",
      lastName: "Test"
    })
    .execute();
});

afterAll(async () => {
  if (!db) return;
  await removeTestRows(db, async (trx) => {
    await sql`DELETE FROM auth.sso_providers WHERE id = ANY(${providers}::uuid[])`.execute(
      trx
    );
    await sql`DELETE FROM auth.users WHERE id::text = ANY(${authUsers}::text[])`.execute(
      trx
    );
    await trx
      .deleteFrom("user")
      .where("id", "in", ["", ...authUsers])
      .execute();
    for (const id of companies) {
      await trx.deleteFrom("company").where("id", "=", id).execute();
      await trx.deleteFrom("companyGroup").where("id", "=", id).execute();
    }
    await trx.deleteFrom("user").where("id", "=", ADMIN).execute();
  });
  await db.destroy();
});

/** GoTrue's admin API, over the tables GoTrue itself keeps. `down` names the
 *  request it answers 500 to. */
const gotrue = { down: null as string | null };
const realFetch = globalThis.fetch;
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });

vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const [, resource, id] =
      url.pathname.match(/\/auth\/v1\/admin\/(sso\/providers|users)\/?(.*)$/) ??
      [];
    if (!resource) return realFetch(input, init);

    const method = init?.method ?? "GET";
    const request = `${method} ${resource}`;
    if (gotrue.down === request) return reply({ msg: "gotrue down" }, 500);
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    switch (request) {
      case "POST sso/providers":
        return reply({ id: await newProvider() });
      case "PUT sso/providers": {
        try {
          await db.transaction().execute(async (trx) => {
            await sql`DELETE FROM auth.sso_domains WHERE sso_provider_id = ${id}::uuid`.execute(
              trx
            );
            for (const domain of body.domains as string[]) {
              await sql`INSERT INTO auth.sso_domains (id, sso_provider_id, domain)
                VALUES (gen_random_uuid(), ${id}::uuid, ${domain})`.execute(trx);
            }
          });
        } catch (error) {
          return reply({ msg: String(error) }, 400);
        }
        return reply({ id });
      }
      case "DELETE sso/providers":
        await sql`DELETE FROM auth.sso_providers WHERE id = ${id}::uuid`.execute(
          db
        );
        return reply({ id });
      case "GET users": {
        const user = await sql`SELECT id, created_at,
            (SELECT json_agg(i) FROM auth.identities i WHERE i.user_id = u.id) AS identities
          FROM auth.users u WHERE id = ${id}::uuid`.execute(db);
        return user.rows[0] ? reply(user.rows[0]) : reply({ msg: "none" }, 404);
      }
      case "DELETE users":
        await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`.execute(db);
        return reply({});
      default:
        throw new Error(`GoTrue has no ${request} here`);
    }
  }
);

async function newProvider(): Promise<string> {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.sso_providers (id) VALUES (${id}::uuid)`.execute(
    db
  );
  providers.push(id);
  return id;
}

async function newCompany(): Promise<string> {
  const id = `${prefix}-company-${next++}`;
  companies.push(id);
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    await trx
      .insertInto("companyGroup")
      .values({ id, name: id, createdBy: ADMIN })
      .execute();
    await trx
      .insertInto("company")
      .values({
        id,
        name: id,
        companyGroupId: id,
        baseCurrencyCode: "USD",
        timezone: "America/New_York"
      })
      .execute();
  });
  return id;
}

/** A connection with its GoTrue provider and domain claims. A verified claim
 *  of an active connection is in GoTrue too, as `verifySsoDomain` leaves it. */
async function connect(
  companyId: string,
  {
    active = true,
    requireSso = false,
    domains = {}
  }: {
    active?: boolean;
    requireSso?: boolean;
    domains?: Record<string, "pending" | "verified">;
  } = {}
) {
  const providerId = await newProvider();
  const { id } = await db
    .insertInto("ssoConnection")
    .values({
      companyId,
      providerId,
      metadataUrl: "https://idp.example/metadata",
      active,
      requireSso,
      createdBy: ADMIN
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const [domain, status] of Object.entries(domains)) {
    await db
      .insertInto("ssoDomain")
      .values({
        companyId,
        connectionId: id,
        domain,
        status,
        verificationToken: `token-${domain}`,
        createdBy: ADMIN
      })
      .execute();
    if (active && status === "verified") {
      await sql`INSERT INTO auth.sso_domains (id, sso_provider_id, domain)
        VALUES (gen_random_uuid(), ${providerId}::uuid, ${domain})`.execute(db);
    }
  }
  return { id, providerId };
}

async function authUser(email: string, isSsoUser = false): Promise<string> {
  const id = crypto.randomUUID();
  authUsers.push(id);
  await sql`INSERT INTO auth.users (id, email, is_sso_user, created_at)
    VALUES (${id}::uuid, ${email}, ${isSsoUser}, now())`.execute(db);
  return id;
}

async function identity(userId: string, provider: string, email: string) {
  await sql`INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
    VALUES (${`nameid-${next++}-${email}`}, ${userId}::uuid,
      ${JSON.stringify({ email })}::jsonb, ${provider})`.execute(db);
}

/** The providers a user can sign in with. */
async function providersOf(userId: string): Promise<string[]> {
  const { rows } = await sql<{ provider: string }>`
    SELECT provider FROM auth.identities WHERE user_id = ${userId}::uuid
    ORDER BY provider`.execute(db);
  return rows.map((row) => row.provider);
}

async function goTrueDomains(providerId: string): Promise<string[]> {
  const { rows } = await sql<{ domain: string }>`
    SELECT domain FROM auth.sso_domains
    WHERE sso_provider_id = ${providerId}::uuid ORDER BY domain`.execute(db);
  return rows.map((row) => row.domain);
}

const providerExists = async (providerId: string) =>
  (
    await sql`SELECT 1 FROM auth.sso_providers WHERE id = ${providerId}::uuid`.execute(
      db
    )
  ).rows.length === 1;

const claims = (companyId: string) =>
  db
    .selectFrom("ssoDomain")
    .select(["domain", "status", "connectionId"])
    .where("companyId", "=", companyId)
    .orderBy("domain")
    .execute();

const claimId = async (companyId: string, domain: string) =>
  (
    await db
      .selectFrom("ssoDomain")
      .select("id")
      .where("companyId", "=", companyId)
      .where("domain", "=", domain)
      .executeTakeFirstOrThrow()
  ).id;

/** Publishes the record Carbon asks the domain's owner for. */
const publishProof = (domain: string) =>
  dns.txt.set(
    `_carbon-challenge.${domain}`,
    `carbon-domain-verification=token-${domain}`
  );

describe("isSsoRequiredForEmail", () => {
  postgrestTest(
    "is true for an active connection requiring SSO on a verified domain",
    async (client) => {
      const domain = newDomain();
      await connect(await newCompany(), {
        requireSso: true,
        domains: { [domain]: "verified" }
      });

      expect(await isSsoRequiredForEmail(client, `jane@${domain}`)).toBe(true);
      expect(
        await isSsoRequiredForEmail(client, `Jane@${domain.toUpperCase()}`)
      ).toBe(true);
      expect(await isSsoRequiredForEmail(client, `jane@sub.${domain}`)).toBe(
        false
      );
    }
  );

  postgrestTest(
    "never locks a domain out on an unproven claim, a deactivated connection or an optional one",
    async (client) => {
      const [pending, inactive, optional] = [
        newDomain(),
        newDomain(),
        newDomain()
      ];
      // The company squatting on `optional` proves nothing by claiming it.
      await connect(await newCompany(), {
        requireSso: true,
        domains: { [pending]: "pending", [optional]: "pending" }
      });
      await connect(await newCompany(), {
        active: false,
        requireSso: true,
        domains: { [inactive]: "verified" }
      });
      await connect(await newCompany(), {
        requireSso: false,
        domains: { [optional]: "verified" }
      });

      for (const domain of [pending, inactive, optional, newDomain()]) {
        expect(await isSsoRequiredForEmail(client, `jane@${domain}`)).toBe(
          false
        );
      }
    }
  );

  // A failed lookup must not lock out companies that have no SSO at all.
  postgrestTest("is false when the lookup fails", async (client) => {
    const domain = newDomain();
    await connect(await newCompany(), {
      requireSso: true,
      domains: { [domain]: "verified" }
    });
    const failing = client.schema("unexposed" as never) as never;

    expect(await isSsoRequiredForEmail(failing, `jane@${domain}`)).toBe(false);
  });
});

describe("getSsoAwareInviteLink", () => {
  const linkFor = async (
    client: SupabaseClient<Database>,
    email: string,
    companyId: string
  ) => {
    const link = await getSsoAwareInviteLink(client, email, "CODE", companyId);
    const { pathname, search } = new URL(link);
    return pathname + search;
  };

  postgrestTest(
    "sends a covered email to the login page of the inviting company's own connection only",
    async (client) => {
      const domain = newDomain();
      const ours = await newCompany();
      const theirs = await newCompany();
      await connect(ours, { domains: { [domain]: "verified" } });
      await connect(theirs);

      expect(await linkFor(client, `jane+x@${domain}`, ours)).toBe(
        `/login?email=jane%2Bx%40${domain}`
      );
      expect(
        await linkFor(client, `jane@${domain.toUpperCase()}`, ours)
      ).toBe(`/login?email=jane%40${domain.toUpperCase()}`);
      expect(await linkFor(client, `jane@${domain}`, theirs)).toBe(
        "/invite/CODE"
      );
      expect(await linkFor(client, `jane@${newDomain()}`, ours)).toBe(
        "/invite/CODE"
      );
      expect(await linkFor(client, "jane", ours)).toBe("/invite/CODE");
    }
  );
});

describe("the connection reads", () => {
  postgrestTest(
    "answer the active connection with its verified domains and no other company's",
    async (client) => {
      const [verified, pending] = [newDomain(), newDomain()];
      const ours = await newCompany();
      await connect(ours, { active: false });
      const { id, providerId } = await connect(ours, {
        domains: { [verified]: "verified", [pending]: "pending" }
      });
      const inactive = await connect(await newCompany(), { active: false });

      const byCompany = await getSsoConnection(client, ours);
      expect(byCompany.data?.id).toBe(id);
      expect(byCompany.data?.domains).toEqual([verified]);
      expect(byCompany.data).not.toHaveProperty("ssoDomain");

      const byProvider = await getSsoConnectionByProviderId(client, providerId);
      expect(byProvider.data?.companyId).toBe(ours);
      expect(byProvider.data?.domains).toEqual([verified]);
      expect(
        await getSsoConnectionByProviderId(client, inactive.providerId)
      ).toEqual({ data: null, error: null });

      const byDomain = await getSsoConnectionByDomain(client, verified);
      expect(byDomain.data?.id).toBe(id);
      expect(await getSsoConnectionByDomain(client, pending)).toEqual({
        data: null,
        error: null
      });
    }
  );
});

describe("addSsoDomain", () => {
  postgrestTest(
    "claims a lowercased domain as pending, whoever else has claimed it, once per company",
    async (client) => {
      const domain = newDomain();
      const [ours, theirs] = [await newCompany(), await newCompany()];
      const { id } = await connect(ours);
      await connect(theirs, { domains: { [domain]: "verified" } });
      const add = () =>
        addSsoDomain(client, {
          companyId: ours,
          domain: ` ${domain.toUpperCase()} `,
          userId: ADMIN
        });

      expect((await add()).error).toBeNull();
      expect(await claims(ours)).toEqual([
        { domain, status: "pending", connectionId: id }
      ]);

      const again = await add();
      expect(again.data).toBeNull();
      expect(again.error).toContain("already been added");
      // Nothing it says may tell a tenant that another company holds a domain.
      expect(again.error).not.toContain("another company");
      expect(await claims(theirs)).toEqual([
        expect.objectContaining({ domain, status: "verified" })
      ]);
    }
  );

  postgrestTest(
    "clears a claim a deactivated connection left behind, and needs an active connection",
    async (client) => {
      const domain = newDomain();
      const ours = await newCompany();
      await connect(ours, {
        active: false,
        domains: { [domain]: "verified" }
      });
      const add = () =>
        addSsoDomain(client, { companyId: ours, domain, userId: ADMIN });

      expect((await add()).data).toBeNull();
      const { id } = await connect(ours);
      expect((await add()).error).toBeNull();
      expect(await claims(ours)).toEqual([
        { domain, status: "pending", connectionId: id }
      ]);
    }
  );
});

describe("verifySsoDomain", () => {
  const verify = async (
    client: SupabaseClient<Database>,
    companyId: string,
    domainId: string
  ) => verifySsoDomain(client, db, { companyId, domainId, userId: ADMIN });

  postgrestTest(
    "leaves the claim pending and GoTrue alone until the domain's owner publishes the record",
    async (client) => {
      const domain = newDomain();
      const ours = await newCompany();
      const { providerId } = await connect(ours, {
        domains: { [domain]: "pending" }
      });
      const user = await authUser(`jane@${domain}`);

      expect(
        await verify(client, ours, await claimId(ours, domain))
      ).toEqual({ data: { verified: false, reason: "no_record" }, error: null });
      expect((await claims(ours))[0]?.status).toBe("pending");
      expect(await goTrueDomains(providerId)).toEqual([]);
      expect(await providersOf(user)).toEqual([]);
    }
  );

  postgrestTest(
    "routes the proven domain and gives its existing users the identity to sign in with",
    async (client) => {
      const [domain, other, earlier] = [newDomain(), newDomain(), newDomain()];
      const ours = await newCompany();
      const { providerId } = await connect(ours, {
        domains: { [domain]: "pending", [earlier]: "verified" }
      });
      publishProof(domain);
      // GoTrue's duplicate of an account that exists: the owner is the one
      // linked, whichever the database reads first.
      const duplicate = await authUser(`jane@${domain}`, true);
      const member = await authUser(`Jane@${domain}`);
      const elsewhere = await authUser(`jane@${other}`);
      const lookalike = await authUser(`jane@sub.${domain}`);
      // A user of an earlier connection whose provider is gone: the dead
      // identity goes, the new one comes.
      const returning = await authUser(`returning@${domain}`, true);
      await identity(
        returning,
        `sso:${crypto.randomUUID()}`,
        `returning@${domain}`
      );

      expect(
        await verify(client, ours, await claimId(ours, domain))
      ).toEqual({ data: { verified: true }, error: null });

      expect(
        (await claims(ours)).find((claim) => claim.domain === domain)?.status
      ).toBe("verified");
      expect(await goTrueDomains(providerId)).toEqual(
        [domain, earlier].sort()
      );
      const linked = [`sso:${providerId}`];
      expect(await providersOf(member)).toEqual(linked);
      expect(await providersOf(returning)).toEqual(linked);
      expect(await providersOf(duplicate)).toEqual([]);
      expect(await providersOf(elsewhere)).toEqual([]);
      expect(await providersOf(lookalike)).toEqual([]);
    }
  );

  postgrestTest(
    "refuses a domain another company has verified, without saying so or looking it up",
    async (client) => {
      const domain = newDomain();
      const [ours, theirs] = [await newCompany(), await newCompany()];
      const { providerId } = await connect(ours, {
        domains: { [domain]: "pending" }
      });
      const theirConnection = await connect(theirs, {
        domains: { [domain]: "verified" }
      });
      publishProof(domain);

      expect(
        await verify(client, ours, await claimId(ours, domain))
      ).toEqual({ data: null, error: "Failed to verify domain" });
      expect(dns.lookups.filter((host) => host.endsWith(domain))).toEqual([]);
      expect(await goTrueDomains(providerId)).toEqual([]);
      expect(await goTrueDomains(theirConnection.providerId)).toEqual([domain]);
    }
  );

  postgrestTest(
    "does not find another company's claim, nor prove one under a deactivated connection",
    async (client) => {
      const [theirDomain, deadDomain] = [newDomain(), newDomain()];
      const [ours, theirs] = [await newCompany(), await newCompany()];
      await connect(ours, {
        active: false,
        domains: { [deadDomain]: "pending" }
      });
      const { providerId } = await connect(ours);
      await connect(theirs, { domains: { [theirDomain]: "pending" } });
      publishProof(theirDomain);
      publishProof(deadDomain);

      expect(
        (await verify(client, ours, await claimId(theirs, theirDomain))).error
      ).toBe("Domain not found");
      expect(
        (await verify(client, ours, await claimId(ours, deadDomain))).error
      ).toBe("Domain is not part of the active connection");
      expect((await claims(theirs))[0]?.status).toBe("pending");
      expect(await goTrueDomains(providerId)).toEqual([]);
    }
  );

  postgrestTest(
    "takes the domain over from a provider a failed deactivate left alive",
    async (client) => {
      const domain = newDomain();
      const ours = await newCompany();
      const orphan = await connect(ours, { domains: { [domain]: "verified" } });
      const user = await authUser(`jane@${domain}`);
      await identity(user, `sso:${orphan.providerId}`, `jane@${domain}`);
      await db
        .updateTable("ssoConnection")
        .set({ active: false })
        .where("id", "=", orphan.id)
        .where("companyId", "=", ours)
        .execute();
      const { id, providerId } = await connect(ours);
      await addSsoDomain(client, { companyId: ours, domain, userId: ADMIN });
      const claim = await db
        .selectFrom("ssoDomain")
        .select(["id", "verificationToken"])
        .where("companyId", "=", ours)
        .where("connectionId", "=", id)
        .executeTakeFirstOrThrow();
      dns.txt.set(
        `_carbon-challenge.${domain}`,
        `carbon-domain-verification=${claim.verificationToken}`
      );

      expect(await verify(client, ours, claim.id)).toEqual({
        data: { verified: true },
        error: null
      });
      expect(await providerExists(orphan.providerId)).toBe(false);
      expect(await goTrueDomains(providerId)).toEqual([domain]);
      expect(await providersOf(user)).toEqual([`sso:${providerId}`]);
    }
  );
});

describe("removeSsoDomain", () => {
  postgrestTest(
    "stops routing the domain and removes its identities of this provider, and only those",
    async (client) => {
      const [domain, kept] = [newDomain(), newDomain()];
      const ours = await newCompany();
      const { providerId } = await connect(ours, {
        domains: { [domain]: "verified", [kept]: "verified" }
      });
      const provider = `sso:${providerId}`;
      const otherProvider = `sso:${await newProvider()}`;
      const user = await authUser(`jane@${domain}`);
      // What GoTrue stores after a sign-in: the IdP's own name id, with the
      // email in the identity's data.
      await identity(user, provider, `Jane@${domain}`);
      await identity(user, otherProvider, `jane@${domain}`);
      await identity(user, "email", `jane@${domain}`);
      const keptUser = await authUser(`jane@${kept}`);
      await identity(keptUser, provider, `jane@${kept}`);

      const result = await removeSsoDomain(client, db, {
        companyId: ours,
        domainId: await claimId(ours, domain)
      });

      expect(result.error).toBeNull();
      expect((await claims(ours)).map((claim) => claim.domain)).toEqual([kept]);
      expect(await goTrueDomains(providerId)).toEqual([kept]);
      expect(await providersOf(user)).toEqual(["email", otherProvider]);
      expect(await providersOf(keptUser)).toEqual([provider]);
    }
  );

  postgrestTest("does not find another company's claim", async (client) => {
    const domain = newDomain();
    const [ours, theirs] = [await newCompany(), await newCompany()];
    await connect(ours);
    const { providerId } = await connect(theirs, {
      domains: { [domain]: "verified" }
    });

    const result = await removeSsoDomain(client, db, {
      companyId: ours,
      domainId: await claimId(theirs, domain)
    });

    expect(result).toEqual({ data: null, error: "Domain not found" });
    expect(await claims(theirs)).toHaveLength(1);
    expect(await goTrueDomains(providerId)).toEqual([domain]);
  });
});

describe("deactivateSsoConnection", () => {
  const setUp = async () => {
    const domain = newDomain();
    const ours = await newCompany();
    const { id, providerId } = await connect(ours, {
      requireSso: true,
      domains: { [domain]: "verified" }
    });
    const user = await authUser(`jane@${domain}`);
    await identity(user, `sso:${providerId}`, `jane@${domain}`);
    const theirs = await newCompany();
    const theirDomain = newDomain();
    await connect(theirs, { domains: { [theirDomain]: "verified" } });
    return { domain, ours, theirs, theirDomain, id, providerId, user };
  };
  const isActive = async (companyId: string, id: string) =>
    (
      await db
        .selectFrom("ssoConnection")
        .select("active")
        .where("companyId", "=", companyId)
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).active;

  postgrestTest(
    "turns the connection off, frees its domains and removes its identities",
    async (client) => {
      const f = await setUp();

      const result = await deactivateSsoConnection(client, db, {
        companyId: f.ours,
        userId: ADMIN
      });

      expect(result.error).toBeNull();
      expect(await isActive(f.ours, f.id)).toBe(false);
      expect(await claims(f.ours)).toEqual([]);
      expect(await providerExists(f.providerId)).toBe(false);
      expect(await providersOf(f.user)).toEqual([]);
      expect((await claims(f.theirs)).map((c) => c.domain)).toEqual([
        f.theirDomain
      ]);
    }
  );

  postgrestTest(
    "leaves everything as it was when GoTrue refuses to delete the provider",
    async (client) => {
      const f = await setUp();
      gotrue.down = "DELETE sso/providers";
      try {
        expect(
          await deactivateSsoConnection(client, db, {
            companyId: f.ours,
            userId: ADMIN
          })
        ).toEqual({ data: null, error: "gotrue down" });
      } finally {
        gotrue.down = null;
      }

      expect(await isActive(f.ours, f.id)).toBe(true);
      expect((await claims(f.ours)).map((c) => c.domain)).toEqual([f.domain]);
      expect(await goTrueDomains(f.providerId)).toEqual([f.domain]);
      expect(await providersOf(f.user)).toEqual([`sso:${f.providerId}`]);
    }
  );
});

// Its callers delete every provider it answers.
postgrestTest(
  "findOrphanedSsoProviders never answers the provider of an active connection",
  async () => {
    const [live, dead] = [newDomain(), newDomain()];
    const ours = await newCompany();
    const orphan = await connect(ours, { domains: { [dead]: "verified" } });
    await db
      .updateTable("ssoConnection")
      .set({ active: false })
      .where("id", "=", orphan.id)
      .where("companyId", "=", ours)
      .execute();
    await connect(ours, { domains: { [live]: "verified" } });

    const orphaned = (filter: { domain: string } | { companyId: string }) =>
      findOrphanedSsoProviders(db, filter);
    const found = { data: [orphan.providerId], error: null };
    expect(await orphaned({ companyId: ours })).toEqual(found);
    expect(await orphaned({ domain: dead.toUpperCase() })).toEqual(found);
    expect(await orphaned({ domain: live })).toEqual({ data: [], error: null });
  }
);

describe("upsertSsoConnection", () => {
  const metadataUrl = "https://idp.example/new";

  postgrestTest(
    "creates a connection with no domains, replacing what a failed deactivate left of this company's",
    async (client) => {
      const [ours, theirs] = [await newCompany(), await newCompany()];
      const left = await connect(ours, {
        active: false,
        domains: { [newDomain()]: "verified" }
      });
      const theirLeft = await connect(theirs, {
        active: false,
        domains: { [newDomain()]: "pending" }
      });

      const result = await upsertSsoConnection(client, db, {
        companyId: ours,
        metadataUrl,
        userId: ADMIN
      });

      expect(result.data).toMatchObject({
        companyId: ours,
        metadataUrl,
        active: true,
        requireSso: false
      });
      expect(await claims(ours)).toEqual([]);
      expect(await providerExists(left.providerId)).toBe(false);
      expect(await claims(theirs)).toHaveLength(1);
      expect(await providerExists(theirLeft.providerId)).toBe(true);
    }
  );

  postgrestTest(
    "changes the metadata of the company's own connection and keeps its verified domains routed",
    async (client) => {
      const domain = newDomain();
      const [ours, theirs] = [await newCompany(), await newCompany()];
      const { id, providerId } = await connect(ours, {
        domains: { [domain]: "verified", [newDomain()]: "pending" }
      });
      const other = await connect(theirs);

      const result = await upsertSsoConnection(client, db, {
        companyId: ours,
        metadataUrl,
        userId: ADMIN
      });

      expect(result.data).toMatchObject({ id, providerId, metadataUrl });
      expect(await goTrueDomains(providerId)).toEqual([domain]);
      const untouched = await getSsoConnection(client, theirs);
      expect(untouched.data).toMatchObject({
        id: other.id,
        metadataUrl: "https://idp.example/metadata"
      });
    }
  );
});

describe("sign-in identities", () => {
  postgrestTest(
    "seedSsoIdentityForUser gives the user one identity per provider, however often it runs",
    async () => {
      const email = `Jane@${newDomain()}`;
      const user = await authUser(email);
      const providerId = await newProvider();
      const seed = () =>
        seedSsoIdentityForUser(db, { userId: user, email, providerId });

      expect(await seed()).toEqual({ data: { seeded: true }, error: null });
      expect(await seed()).toEqual({ data: { seeded: false }, error: null });
      const { rows } = await sql`SELECT provider, email FROM auth.identities
        WHERE user_id = ${user}::uuid`.execute(db);
      expect(rows).toEqual([
        { provider: `sso:${providerId}`, email: email.toLowerCase() }
      ]);
    }
  );

  postgrestTest(
    "seedSsoIdentityForUser answers with the failure instead of throwing",
    async () => {
      const result = await seedSsoIdentityForUser(db, {
        userId: crypto.randomUUID(),
        email: `jane@${newDomain()}`,
        providerId: await newProvider()
      });
      expect(result.data).toBeNull();
      expect(result.error).toContain("identities_user_id_fkey");
    }
  );

  postgrestTest(
    "linkSsoIdentityToUser moves the new SSO identity onto the account and drops its old one",
    async () => {
      const domain = newDomain();
      const email = `jane@${domain}`;
      const [account, duplicate, bystander] = [
        await authUser(email),
        await authUser(email, true),
        await authUser(`bob@${domain}`)
      ];
      const [oldProvider, newProviderId] = [
        `sso:${await newProvider()}`,
        `sso:${await newProvider()}`
      ];
      await identity(account, "email", email);
      await identity(account, oldProvider, email);
      await identity(duplicate, newProviderId, email);
      await identity(bystander, oldProvider, `bob@${domain}`);

      expect(
        await linkSsoIdentityToUser(db, {
          fromUserId: duplicate,
          toUserId: account
        })
      ).toEqual({ data: { moved: 1 }, error: null });
      expect(await providersOf(account)).toEqual(["email", newProviderId]);
      expect(await providersOf(duplicate)).toEqual([]);
      expect(await providersOf(bystander)).toEqual([oldProvider]);
    }
  );
});

// What a refused SAML sign-in may delete: the account GoTrue made for that
// sign-in, and nothing else.
describe("deleteJitSsoUser", () => {
  /** An access token as GoTrue mints it for a SAML session. Unsigned: only
   *  its claims are read. `amr` times are Unix seconds. */
  const token = (userId: string, method = "sso/saml") => {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const timestamp = Math.floor(Date.now() / 1000);
    return [
      encode({ alg: "HS256", typ: "JWT" }),
      encode({ sub: userId, amr: [{ method, timestamp }] }),
      "signature"
    ].join(".");
  };

  /** The account a SAML sign-in has just created. */
  const jitUser = async () => {
    const email = `jit@${newDomain()}`;
    const id = await authUser(email, true);
    await identity(id, `sso:${await newProvider()}`, email);
    return { id, email };
  };

  const left = async (id: string) => ({
    auth:
      (await sql`SELECT 1 FROM auth.users WHERE id = ${id}::uuid`.execute(db))
        .rows.length === 1,
    profile: Boolean(
      await db
        .selectFrom("user")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst()
    ),
    permissions: Boolean(
      await db
        .selectFrom("userPermission")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst()
    )
  });
  const everything = { auth: true, profile: true, permissions: true };
  const nothing = { auth: false, profile: false, permissions: false };

  postgrestTest(
    "deletes the account, its profile and its permissions, and no other account's",
    async (client) => {
      const { id } = await jitUser();
      const other = await jitUser();

      expect(
        await deleteJitSsoUser(client, db, {
          userId: id,
          accessToken: token(id)
        })
      ).toEqual({ data: { deleted: true }, error: null });
      expect(await left(id)).toEqual(nothing);
      expect(await left(other.id)).toEqual(everything);
    }
  );

  postgrestTest(
    "keeps an account that belongs to a company",
    async (client) => {
      const { id } = await jitUser();
      await db
        .insertInto("userToCompany")
        .values({ userId: id, companyId: await newCompany(), role: "employee" })
        .execute();

      expect(
        await deleteJitSsoUser(client, db, {
          userId: id,
          accessToken: token(id)
        })
      ).toEqual({ data: { deleted: false }, error: null });
      expect(await left(id)).toEqual(everything);
    }
  );

  const kept: [
    string,
    (user: { id: string; email: string }) => Promise<string> | string
  ][] = [
    [
      "has an email identity (invited, seeded or admin)",
      async ({ id, email }) => {
        await identity(id, "email", email);
        return token(id);
      }
    ],
    [
      "is older than this sign-in",
      async ({ id }) => {
        await sql`UPDATE auth.users SET created_at = now() - interval '1 day'
          WHERE id = ${id}::uuid`.execute(db);
        return token(id);
      }
    ],
    [
      "is reached by a session that did not sign in through SAML",
      ({ id }) => token(id, "otp")
    ],
    [
      "is reached with another user's token",
      () => token(crypto.randomUUID())
    ],
    ["is reached with an unreadable token", () => "not-a-jwt"]
  ];
  for (const [why, arrange] of kept) {
    postgrestTest(
      `keeps an account with no company that ${why}`,
      async (client) => {
        const user = await jitUser();
        const accessToken = await arrange(user);

        expect(
          await deleteJitSsoUser(client, db, { userId: user.id, accessToken })
        ).toEqual({ data: { deleted: false }, error: null });
        expect(await left(user.id)).toEqual(everything);
      }
    );
  }

  // A profile without its auth account can never be invited again; an auth
  // account without its profile heals on the next sign-in.
  postgrestTest(
    "returns GoTrue's failure with the profile already gone",
    async (client) => {
      const { id } = await jitUser();
      gotrue.down = "DELETE users";
      try {
        expect(
          await deleteJitSsoUser(client, db, {
            userId: id,
            accessToken: token(id)
          })
        ).toEqual({ data: null, error: "gotrue down" });
      } finally {
        gotrue.down = null;
      }
      expect(await left(id)).toEqual({ ...nothing, auth: true });
    }
  );
});

// A first SAML sign-in that accepts an invite: what it grants, and when it may
// not.
describe("migrateUserToSso", () => {
  /** A pending invite of our company, for the id a sign-in has just made. */
  const invited = async ({
    profile = false,
    ...values
  }: { profile?: boolean; revokedAt?: string } = {}) => {
    const companyId = await newCompany();
    const email = `invitee@${newDomain()}`;
    const newUserId = await authUser(email, true);
    // GoTrue's insert made the profile; an older account of the same email
    // would have kept it from doing so.
    if (!profile) {
      await db
        .deleteFrom("userPermission")
        .where("id", "=", newUserId)
        .execute();
      await db.deleteFrom("user").where("id", "=", newUserId).execute();
    }
    const invite = await db
      .insertInto("invite")
      .values({
        code: `${prefix}-${next++}`,
        email,
        role: "employee",
        permissions: JSON.stringify({ sales_view: [companyId] }),
        companyId,
        createdBy: ADMIN,
        ...values
      })
      .returning(["id", "companyId", "role", "permissions"])
      .executeTakeFirstOrThrow();
    return { companyId, email, newUserId, invite };
  };

  const addEmployee = (
    f: { companyId: string; newUserId: string },
    active = false
  ) =>
    db.transaction().execute(async (trx) => {
      // The employee's own triggers want a seeded company.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const type = await trx
        .insertInto("employeeType")
        .values({ name: "Employee", companyId: f.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("employee")
        .values({
          id: f.newUserId,
          companyId: f.companyId,
          employeeTypeId: type.id,
          active
        })
        .execute();
    });

  const accept = (
    client: SupabaseClient<Database>,
    f: Awaited<ReturnType<typeof invited>>
  ) =>
    migrateUserToSso(db, client, {
      newUserId: f.newUserId,
      email: f.email,
      companyId: f.companyId,
      invite: f.invite as never
    });

  const granted = async (f: { companyId: string; newUserId: string }) => {
    const [user, permission, membership, employee] = await Promise.all([
      db
        .selectFrom("user")
        .select(["email", "active"])
        .where("id", "=", f.newUserId)
        .executeTakeFirst(),
      db
        .selectFrom("userPermission")
        .select("permissions")
        .where("id", "=", f.newUserId)
        .executeTakeFirst(),
      db
        .selectFrom("userToCompany")
        .select(["companyId", "role"])
        .where("userId", "=", f.newUserId)
        .execute(),
      db
        .selectFrom("employee")
        .select("active")
        .where("id", "=", f.newUserId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirst()
    ]);
    return {
      user,
      permissions: permission?.permissions,
      memberships: membership,
      employeeActive: employee?.active
    };
  };
  const nothingGranted = {
    user: undefined,
    permissions: undefined,
    memberships: []
  };

  postgrestTest(
    "grants exactly the invite, and takes the email over from an inactive account",
    async (client) => {
      const f = await invited();
      await addEmployee(f);
      const oldId = `${prefix}-old-${next++}`;
      authUsers.push(oldId);
      await db
        .insertInto("user")
        .values({
          id: oldId,
          email: f.email,
          firstName: "Old",
          lastName: "Account",
          active: false
        })
        .execute();

      expect(await accept(client, f)).toEqual({
        data: { userId: f.newUserId, alreadyAccepted: false },
        error: null
      });
      expect(await granted(f)).toEqual({
        user: { email: f.email, active: true },
        permissions: { sales_view: [f.companyId] },
        memberships: [{ companyId: f.companyId, role: "employee" }],
        employeeActive: true
      });
      const old = await db
        .selectFrom("user")
        .select("email")
        .where("id", "=", oldId)
        .executeTakeFirstOrThrow();
      expect(old.email).toBe(`sso-archived+${oldId}+${f.email}`);

      // A second callback for the same sign-in finds it done.
      expect(await accept(client, f)).toEqual({
        data: { userId: f.newUserId, alreadyAccepted: true },
        error: null
      });
    }
  );

  postgrestTest(
    "adds to what the account holds in its other companies, and activates nothing there",
    async (client) => {
      const f = await invited({ profile: true });
      await addEmployee(f);
      const elsewhere = { companyId: await newCompany(), newUserId: f.newUserId };
      await addEmployee(elsewhere);
      await db
        .updateTable("userPermission")
        .set({
          permissions: JSON.stringify({
            sales_view: [elsewhere.companyId],
            parts_view: [elsewhere.companyId]
          })
        })
        .where("id", "=", f.newUserId)
        .execute();

      expect((await accept(client, f)).error).toBeNull();
      expect(await granted(f)).toEqual({
        user: { email: f.email, active: true },
        permissions: {
          sales_view: [elsewhere.companyId, f.companyId],
          parts_view: [elsewhere.companyId]
        },
        memberships: [{ companyId: f.companyId, role: "employee" }],
        employeeActive: true
      });
      expect((await granted(elsewhere)).employeeActive).toBe(false);
    }
  );

  postgrestTest(
    "grants nothing on a revoked invite, or one with no account to activate",
    async (client) => {
      const revoked = await invited({ revokedAt: "2026-01-01T00:00:00Z" });
      await addEmployee(revoked);
      expect((await accept(client, revoked)).error).toBe(
        "Invite has been revoked"
      );
      expect(await granted(revoked)).toEqual({
        ...nothingGranted,
        employeeActive: false
      });

      const unprepared = await invited();
      expect((await accept(client, unprepared)).error).toContain(
        "No employee record exists for this invite"
      );
      expect(await granted(unprepared)).toEqual({
        ...nothingGranted,
        employeeActive: undefined
      });
      const invite = await db
        .selectFrom("invite")
        .select("acceptedAt")
        .where("id", "=", unprepared.invite.id)
        .executeTakeFirstOrThrow();
      expect(invite.acceptedAt).toBeNull();
    }
  );

  postgrestTest(
    "never takes the email of an active account",
    async (client) => {
      const f = await invited();
      await addEmployee(f);
      const holder = `${prefix}-holder-${next++}`;
      authUsers.push(holder);
      await db
        .insertInto("user")
        .values({
          id: holder,
          email: f.email,
          firstName: "Live",
          lastName: "Account",
          active: true
        })
        .execute();

      const result = await accept(client, f);

      expect(result.data).toBeNull();
      expect(result.error).toContain("An active account already owns");
      expect(await granted(f)).toEqual({
        ...nothingGranted,
        employeeActive: false
      });
      const kept = await db
        .selectFrom("user")
        .select("email")
        .where("id", "=", holder)
        .executeTakeFirstOrThrow();
      expect(kept.email).toBe(f.email);
    }
  );
});
