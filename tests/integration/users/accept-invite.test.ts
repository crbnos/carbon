// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CONTROLLED_ENVIRONMENT":"true"}

// Accepting an invite is one unit of work: the account is active, the person is
// in the company and their groups, and the invited permissions are added to
// what they already hold, or nothing changed. A controlled environment is on,
// where an invite also expires after seven days.

import { getAuthSession, setAuthSession } from "@carbon/auth/session.server";
import type { TwoCompanies } from "@tests/helpers/callers";
import { type Company, USER } from "@tests/helpers/company";
import {
  type Connect,
  type Db,
  withoutTriggers
} from "@tests/helpers/database";
import { backendPid } from "@tests/helpers/row-lock-race";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import { acceptInvite } from "~/modules/users/users.service";
import {
  action as joinRoute,
  loader as invitePage
} from "~/routes/_public+/invite.$code";

type Role = "employee" | "customer" | "supplier";

/** A person with no account anywhere. */
async function person({ company }: TwoCompanies) {
  const id = `${company.prefix}-pat`;
  const email = `${id}@example.com`;
  await withoutTriggers(company.db, (trx) =>
    trx.insertInto("user").values({ id, email }).execute()
  );
  return { id, email };
}

type Person = Awaited<ReturnType<typeof person>>;

/** The company's invite of the person, with their inactive account. */
async function invite(
  f: Company,
  { id, email }: Person,
  {
    role = "employee",
    permissions = {},
    revoked = false,
    daysOld = 0
  }: {
    role?: Role;
    permissions?: Record<string, string[]>;
    revoked?: boolean;
    daysOld?: number;
  } = {}
) {
  const { companyId } = f;
  const code = `${f.prefix}-invite`;
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("invite")
      .values({
        id: code,
        code,
        // As it was typed: auth emails are lower case.
        email: email.replace("example", "Example"),
        role,
        permissions: JSON.stringify(permissions),
        revokedAt: revoked ? sql<string>`now()` : null,
        createdAt: sql<string>`now() - make_interval(days => ${daysOld})`,
        companyId,
        createdBy: USER
      })
      .execute();
    if (role === "customer") {
      await trx
        .insertInto("customerAccount")
        .values({ id, customerId: f.customerId, companyId })
        .execute();
    } else if (role === "supplier") {
      await trx
        .insertInto("supplierAccount")
        .values({ id, supplierId: f.supplierId, companyId })
        .execute();
    } else {
      const typeId = typeOf(f);
      await trx
        .insertInto("employeeType")
        .values({ id: typeId, name: "Welder", companyId })
        .execute();
      await trx
        .insertInto("group")
        .values({ id: typeId, name: "Welder", companyId })
        .execute();
      await trx
        .insertInto("employee")
        .values({ id, employeeTypeId: typeId, companyId, active: false })
        .execute();
    }
  });
  return code;
}

const typeOf = (f: Company) => `${f.prefix}-type`;

/** Everything acceptance decides about the person in the company. */
async function stateIn(f: Company, { id }: Person) {
  const account = async (
    table: "employee" | "customerAccount" | "supplierAccount"
  ) =>
    (
      await f.db
        .selectFrom(table)
        .select("active")
        .where("id", "=", id)
        .where("companyId", "=", f.companyId)
        .execute()
    ).map(({ active }) => ({ table, active }));
  const [member, groups, granted, invited] = await Promise.all([
    f.db
      .selectFrom("userToCompany")
      .select("role")
      .where("userId", "=", id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirst(),
    f.db
      .selectFrom("membership")
      .innerJoin("group", "group.id", "membership.groupId")
      .select("group.id")
      .where("membership.memberUserId", "=", id)
      .where("group.companyId", "=", f.companyId)
      .execute(),
    f.db
      .selectFrom("userPermission")
      .select("permissions")
      .where("id", "=", id)
      .executeTakeFirst(),
    f.db
      .selectFrom("invite")
      .select("acceptedAt")
      .where("companyId", "=", f.companyId)
      .executeTakeFirst()
  ]);
  return {
    accounts: [
      ...(await account("employee")),
      ...(await account("customerAccount")),
      ...(await account("supplierAccount"))
    ],
    role: member?.role ?? null,
    groups: groups.map((group) => group.id),
    permissions: (granted?.permissions ?? null) as Record<
      string,
      string[]
    > | null,
    accepted: invited?.acceptedAt != null
  };
}

/** The person after an invite they never accepted. */
const NOTHING_DONE = {
  accounts: [{ table: "employee", active: false }],
  role: null,
  groups: [],
  permissions: null,
  accepted: false
};

test("accepting makes the employee active, a member, and in their type's group, and adds the permissions to what they hold elsewhere", async ({
  companies
}) => {
  const { company, otherCompany, client } = companies;
  const pat = await person(companies);
  const [ours, theirs] = [company.companyId, otherCompany.companyId];
  const code = await invite(company, pat, {
    permissions: { sales_view: [ours], parts_view: [ours] }
  });
  await withoutTriggers(company.db, (trx) =>
    trx
      .insertInto("userPermission")
      .values({
        id: pat.id,
        permissions: JSON.stringify({
          sales_view: [theirs],
          users_update: [theirs]
        })
      })
      .execute()
  );

  const result = await acceptInvite(client, company.db, code, pat.email);

  expect(result).toMatchObject({ data: { code }, error: null });
  expect(await stateIn(company, pat)).toEqual({
    accounts: [{ table: "employee", active: true }],
    role: "employee",
    groups: [typeOf(company)],
    permissions: {
      sales_view: [theirs, ours],
      users_update: [theirs],
      parts_view: [ours]
    },
    accepted: true
  });
});

test.for([
  ["customer", "customerAccount"],
  ["supplier", "supplierAccount"]
] as const)(
  "accepting a %s invite activates their account and makes them a member",
  async ([role, table], { companies }) => {
    const { company, client } = companies;
    const pat = await person(companies);
    const permissions = { sales_view: [company.companyId] };
    const code = await invite(company, pat, { role, permissions });

    await acceptInvite(client, company.db, code, pat.email);

    expect(await stateIn(company, pat)).toEqual({
      accounts: [{ table, active: true }],
      role,
      groups: [],
      permissions,
      accepted: true
    });
  }
);

test("only the invited address may accept, whatever its letter case", async ({
  companies
}) => {
  const { company, client } = companies;
  const pat = await person(companies);
  const code = await invite(company, pat);

  expect(
    await acceptInvite(client, company.db, code, "mallory@example.com")
  ).toMatchObject({ data: null, error: { code: "email_mismatch" } });
  expect(await stateIn(company, pat)).toEqual(NOTHING_DONE);

  const accepted = await acceptInvite(
    client,
    company.db,
    code,
    pat.email.toUpperCase()
  );
  expect(accepted.error).toBeNull();
});

test("an invite is accepted once", async ({ companies }) => {
  const { company, client } = companies;
  const pat = await person(companies);
  const code = await invite(company, pat);
  await acceptInvite(client, company.db, code, pat.email);
  const before = await stateIn(company, pat);

  const again = await acceptInvite(client, company.db, code, pat.email);

  expect(again).toMatchObject({ data: null, error: expect.anything() });
  expect(await stateIn(company, pat)).toEqual(before);
});

test("a revoked invite is refused", async ({ companies }) => {
  const { company, client } = companies;
  const pat = await person(companies);
  const code = await invite(company, pat, { revoked: true });

  const result = await acceptInvite(client, company.db, code, pat.email);

  expect(result).toMatchObject({ data: null, error: expect.anything() });
  expect(await stateIn(company, pat)).toEqual(NOTHING_DONE);
});

test("in a controlled environment an invite is refused after seven days", async ({
  companies
}) => {
  const { company, otherCompany, client } = companies;
  const pat = await person(companies);
  const expired = await invite(company, pat, { daysOld: 8 });
  const fresh = await invite(otherCompany, pat, { daysOld: 6 });

  const refused = await acceptInvite(client, company.db, expired, pat.email);
  expect(refused).toMatchObject({ data: null, error: expect.anything() });
  expect(await stateIn(company, pat)).toEqual(NOTHING_DONE);

  expect(
    (await acceptInvite(client, company.db, fresh, pat.email)).error
  ).toBeNull();
});

/** Starts every acceptance, each on a connection of its own, while another holds
 *  the person's row, and lets go when all of them wait for it and `meanwhile`
 *  is done. */
async function acceptAtOnce<T>(
  connect: Connect,
  { id }: Person,
  accepts: ((db: Db) => Promise<T>)[],
  meanwhile?: () => Promise<unknown>
): Promise<T[]> {
  const holder = await connect();
  const connections = await Promise.all(accepts.map(() => connect()));
  const pids = await Promise.all(connections.map(backendPid));
  let accepting: Promise<T>[] = [];
  await holder.transaction().execute(async (trx) => {
    await trx
      .selectFrom("user")
      .select("id")
      .where("id", "=", id)
      .forNoKeyUpdate()
      .execute();
    accepting = accepts.map((accept, i) => accept(connections[i]!));
    await vi.waitUntil(
      async () => {
        const { rows } = await sql<{ waiting: number }>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'`.execute(trx);
        return rows[0]!.waiting === accepts.length;
      },
      { timeout: 15_000, interval: 25 }
    );
    await meanwhile?.();
  });
  return Promise.all(accepting);
}

test("a revoke while the acceptance runs wins, and nothing of it remains", async ({
  companies,
  connect
}) => {
  const { company, client } = companies;
  const pat = await person(companies);
  const code = await invite(company, pat, {
    permissions: { sales_view: [company.companyId] }
  });

  const [result] = await acceptAtOnce(
    connect,
    pat,
    [(db) => acceptInvite(client, db, code, pat.email)],
    () =>
      company.db
        .updateTable("invite")
        .set({ revokedAt: sql<string>`now()` })
        .where("code", "=", code)
        .execute()
  );

  expect(result).toMatchObject({ data: null, error: expect.anything() });
  expect(await stateIn(company, pat)).toEqual(NOTHING_DONE);
});

test("first acceptances in two companies at once keep both companies' permissions", async ({
  companies,
  connect
}) => {
  const { company, otherCompany, client } = companies;
  const pat = await person(companies);
  const codes = [
    await invite(company, pat, {
      permissions: { sales_view: [company.companyId] }
    }),
    await invite(otherCompany, pat, {
      permissions: { sales_view: [otherCompany.companyId] }
    })
  ];

  const results = await acceptAtOnce(
    connect,
    pat,
    codes.map((code) => (db) => acceptInvite(client, db, code, pat.email))
  );

  expect(results.map(({ error }) => error)).toEqual([null, null]);
  const { permissions } = await stateIn(company, pat);
  expect(permissions).toEqual({ sales_view: expect.any(Array) });
  expect(new Set(permissions?.sales_view)).toEqual(
    new Set([company.companyId, otherCompany.companyId])
  );
});

/** Presses Join on the invite's page, with the browser's cookies; answers
 *  the redirect the route throws. */
async function join(code: string, headers: Record<string, string> = {}) {
  const request = new Request(`http://localhost/invite/${code}`, {
    method: "POST",
    headers,
    body: new FormData()
  });
  return joinRoute({ request, params: { code } } as never).then(
    () => {
      throw new Error("joining answered without a redirect");
    },
    (response: Response) => response
  );
}

/** The cookies a browser keeps from `response`, as its next request sends them. */
const keptCookies = (response: Response) => ({
  Cookie: response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ")
});

// The invite code travels through the inviting company's mailbox and backups,
// so holding it is not proof of the invited address: signed out, Join accepts
// nothing and sends the visitor to sign in.
test("a signed-out Join sends the visitor to sign in and accepts nothing", async ({
  companies
}) => {
  const { company } = companies;
  const pat = await person(companies);
  const code = await invite(company, pat);

  const refused = await join(code);

  expect(refused.status).toBe(302);
  expect(refused.headers.get("Location")).toBe(
    `/login?redirectTo=${encodeURIComponent(`/invite/${code}`)}`
  );
  expect(await stateIn(company, pat)).toEqual(NOTHING_DONE);
});

/** A browser signed in as the person: the session Join reads the email from. */
async function signedInAs(person: Person) {
  const cookie = await setAuthSession(new Request("http://localhost"), {
    authSession: {
      accessToken: "test",
      refreshToken: "test",
      userId: person.id,
      companyId: "",
      companyGroupId: "",
      email: person.email,
      expiresIn: 3600,
      expiresAt: Number.MAX_SAFE_INTEGER,
      mfaVerified: true
    }
  });
  return { Cookie: cookie.split(";")[0]! };
}

/** Opens the invite page with the browser's cookies; answers a redirect. */
async function openInvite(code: string, headers: Record<string, string> = {}) {
  const request = new Request(`http://localhost/invite/${code}`, { headers });
  return invitePage({ request, params: { code } } as never).then(
    () => {
      throw new Error("the invite page answered without a redirect");
    },
    (response: Response) => response
  );
}

// Someone else signed in on the invitee's browser (a shared machine, an admin
// trying the link) must not end up holding the invite, nor see an error: they
// are signed out and the invite opens again for the invitee.
test("joining while signed in as someone else signs them out and leaves the invite to its invitee", async ({
  companies
}) => {
  const { company } = companies;
  const pat = await person(companies);
  const code = await invite(company, pat);
  const someoneElse = await employeeSession(company, [
    { module: "Users", page: "users.accounts", level: "View" }
  ]);

  const refused = await join(code, someoneElse.headers);

  expect(refused.status).toBe(302);
  expect(refused.headers.get("Location")).toBe(`/invite/${code}`);
  const after = new Request("http://localhost", {
    headers: keptCookies(refused)
  });
  expect(await getAuthSession(after)).toBeUndefined();
  expect(await stateIn(company, pat)).toEqual(NOTHING_DONE);

  // Signed in as the invited address, Join accepts it.
  const joined = await join(code, await signedInAs(pat));
  expect(joined.status).toBe(302);
  expect(joined.headers.get("Location")).toBe("/x");
  expect(await stateIn(company, pat)).toMatchObject({
    accounts: [{ table: "employee", active: true }],
    accepted: true
  });

  // Opening the invite again after signing in returns the person to the app.
  const returned = await openInvite(code, await signedInAs(pat));
  expect(returned.status).toBe(302);
  expect(returned.headers.get("Location")).toBe(
    `/api/link?companyId=${company.companyId}`
  );
});
