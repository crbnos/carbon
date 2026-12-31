// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise","AUTH_PROVIDERS":"email,sso"}

// After a SAML sign-in, GoTrue sends the browser to the ERP's callback with
// the new session. GoTrue has already taken the IdP's word for the email; the
// callback decides what Carbon lets it into: only the connection's own
// company, only on a domain the company proved, only with an invite. A refused
// sign-in leaves no account behind. Only GoTrue is faked: it answers the
// session the SAML sign-in made, and keeps its users in its own tables.

import { getAuthSession } from "@carbon/auth/session.server";
import { insertCompany, USER, seedBatch } from "@tests/helpers/company";
import { connectLocalTestDatabase, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";
import { action as callback } from "~/routes/_public+/callback";

type Db = Awaited<ReturnType<typeof connectLocalTestDatabase>>;
let db: Db;

const prefix = testId();
let next = 0;
const authUsers: string[] = [];
const providers: string[] = [];

beforeAll(async () => {
  db = await connectLocalTestDatabase({ maxConnections: 2 });
});

// GoTrue's rows name no company, so the run's teardown does not see them.
afterAll(async () => {
  vi.unstubAllGlobals();
  if (!db) return;
  await sql`DELETE FROM auth.sso_providers WHERE id = ANY(${providers}::uuid[])`.execute(
    db
  );
  await sql`DELETE FROM auth.users WHERE id::text = ANY(${authUsers})`.execute(
    db
  );
  await db
    .deleteFrom("user")
    .where("id", "in", ["", ...authUsers])
    .execute();
  await db.destroy();
});

/** What GoTrue knows of each SAML sign-in, by its refresh token. */
const sessions = new Map<
  string,
  { userId: string; email: string; providerId: string; token: string }
>();

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    if (url.pathname.endsWith("/auth/v1/token")) {
      const { refresh_token } = JSON.parse(String(init?.body));
      const session = sessions.get(refresh_token);
      if (!session) return reply({ msg: "invalid refresh token" }, 400);
      return reply({
        access_token: session.token,
        refresh_token,
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: await authUser(session.userId)
      });
    }
    const [, id] = url.pathname.match(/\/auth\/v1\/admin\/users\/(.+)$/) ?? [];
    if (!id) return realFetch(input, init);
    if (method === "DELETE") {
      await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`.execute(db);
      return reply({});
    }
    const user = await authUser(id);
    return user ? reply(user) : reply({ msg: "not found" }, 404);
  }
);

/** The auth user as GoTrue's admin API answers it. */
async function authUser(id: string) {
  const { rows } = await sql<{ id: string; email: string; created_at: string }>`
    SELECT id, email, created_at FROM auth.users WHERE id = ${id}::uuid`.execute(
    db
  );
  const [user] = rows;
  if (!user) return null;
  const session = [...sessions.values()].find((s) => s.userId === id);
  return {
    ...user,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    identities: session
      ? [
          {
            id: `${id}-saml`,
            user_id: id,
            provider: `sso:${session.providerId}`,
            identity_data: { email: user.email }
          }
        ]
      : []
  };
}

/** A company with a SAML connection whose proven domain is `domain`. */
async function connected(domain: string) {
  const companyId = `${prefix}-company-${next++}`;
  await seedBatch({ db }, (trx) =>
    insertCompany(trx, { prefix: companyId, companyId, groupId: companyId })
  );
  const providerId = crypto.randomUUID();
  providers.push(providerId);
  await sql`INSERT INTO auth.sso_providers (id) VALUES (${providerId}::uuid)`.execute(
    db
  );
  const { id } = await db
    .insertInto("ssoConnection")
    .values({
      companyId,
      providerId,
      metadataUrl: "https://idp.example/metadata",
      active: true,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("ssoDomain")
    .values({
      companyId,
      connectionId: id,
      domain,
      status: "verified",
      verificationToken: `token-${domain}`,
      createdBy: USER
    })
    .execute();
  return { companyId, providerId };
}

/** A token GoTrue would sign for a SAML sign-in that just happened. The
 *  callback reads its claims and leaves checking it to GoTrue. */
function samlToken(userId: string, email: string) {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: userId,
    email,
    role: "authenticated",
    aud: "authenticated",
    exp: now + 3600,
    amr: [{ method: "sso/saml", timestamp: now }]
  })}.signature`;
}

/** Signs `email` in through the company's IdP: GoTrue makes the account
 *  (its insert makes the profile) and sends the browser to the callback. */
async function signInThroughIdp(
  { providerId }: { providerId: string },
  email: string,
  invited?: (userId: string) => Promise<void>
) {
  const userId = crypto.randomUUID();
  authUsers.push(userId);
  await sql`INSERT INTO auth.users (id, email, is_sso_user, created_at)
    VALUES (${userId}::uuid, ${email}, true, now())`.execute(db);
  await invited?.(userId);
  const refreshToken = `${prefix}-refresh-${next++}`;
  sessions.set(refreshToken, {
    userId,
    email,
    providerId,
    token: samlToken(userId, email)
  });
  const body = new FormData();
  body.set("refreshToken", refreshToken);
  body.set("userId", userId);
  const response = await callback({
    request: new Request("http://localhost/callback", { method: "POST", body })
  } as never);
  return { userId, response: response as Response };
}

/** The session a browser holds after `response`. */
const sessionAfter = (response: Response) =>
  getAuthSession(
    new Request("http://localhost", {
      headers: {
        Cookie: response.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0])
          .join("; ")
      }
    })
  );

/** Whether the sign-in left an account behind, in GoTrue or in Carbon. */
async function accountLeft(userId: string) {
  const { rows } =
    await sql`SELECT 1 FROM auth.users WHERE id = ${userId}::uuid`.execute(db);
  const profile = await db
    .selectFrom("user")
    .select("id")
    .where("id", "=", userId)
    .executeTakeFirst();
  return { auth: rows.length > 0, profile: profile !== undefined };
}

const NO_ACCOUNT = { auth: false, profile: false };

test("an email off the connection's proven domains is refused, and its new account removed", async () => {
  const domain = `${prefix}-${next++}.example`;
  const company = await connected(domain);

  const { userId, response } = await signInThroughIdp(
    company,
    `pat@other-${domain}`
  );

  expect(response.status).toBe(302);
  expect(await sessionAfter(response)).toBeUndefined();
  expect(await accountLeft(userId)).toEqual(NO_ACCOUNT);
});

test("an email on a proven domain with no invite is refused, and its new account removed", async () => {
  const domain = `${prefix}-${next++}.example`;
  const company = await connected(domain);

  const { userId, response } = await signInThroughIdp(company, `pat@${domain}`);

  expect(await sessionAfter(response)).toBeUndefined();
  expect(await accountLeft(userId)).toEqual(NO_ACCOUNT);
});

test("an invited email on a proven domain is signed in to the connection's company, and the invite accepted", async () => {
  const domain = `${prefix}-${next++}.example`;
  const company = await connected(domain);
  const email = `jackson@${domain}`;
  await db
    .insertInto("invite")
    .values({
      code: `${prefix}-invite-${next++}`,
      email,
      role: "employee",
      permissions: JSON.stringify({ sales_view: [company.companyId] }),
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

  // The invite waits as an inactive employee of the company.
  const { userId, response } = await signInThroughIdp(company, email, (id) =>
    db.transaction().execute(async (trx) => {
      // The employee's own triggers want a company made by onboarding.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const type = await trx
        .insertInto("employeeType")
        .values({ name: "Employee", companyId: company.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("employee")
        .values({
          id,
          companyId: company.companyId,
          employeeTypeId: type.id,
          active: false
        })
        .execute();
    })
  );

  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/x");
  const session = await sessionAfter(response);
  expect(session).toMatchObject({
    userId,
    companyId: company.companyId,
    ssoCompanyId: company.companyId
  });
  // Not the person's own code, which their other companies ask for.
  expect(session?.mfaVerified).toBeUndefined();
  const invite = await db
    .selectFrom("invite")
    .select("acceptedAt")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(invite).toEqual({ acceptedAt: expect.any(Date) });
});
