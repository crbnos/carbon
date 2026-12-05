// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Inviting, revoking, deactivating and grouping people, each in one company:
// the users are global rows, read and written with the service role.
import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import type { ExpandedClaims } from "@carbon/database/access";
import { errorIn, expectOk, expectRefusal } from "@carbon/testing/result";
import { createClient } from "@supabase/supabase-js";
import { insertCompany } from "@tests/helpers/company";
import { testId, type Db } from "@tests/helpers/database";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { pageClaims } from "@tests/helpers/page-claims";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  bulkUpdatePermissions,
  createGroup,
  deactivateUsers,
  inviteCustomerContact,
  inviteSupplierContact,
  resendInvites,
  revokeInvites,
  updateGroup
} from "~/modules/users/users.server";
import {
  readInviteRevocations,
  refuseUninvitableContact
} from "~/modules/users/users.service";

type Role = "employee" | "customer" | "supplier";
type Grants = Record<
  string,
  Partial<Record<"view" | "create" | "update" | "delete", string[]>>
>;

const ORIGIN = { ip: "203.0.113.9", city: "Oslo", userAgent: "agent/1.0" };
// What a caller sent as arguments once reached the email and the audit log.
const FORGED = { ip: "6.6.6.6", city: "Nowhere", userAgent: "forged" };
const REVOKED_AT = "2026-11-24T11:00:00+00:00";
const ACCEPTED_AT = "2026-11-24T10:00:00+00:00";

/** Two companies, ours and theirs, each with an employee type and a group. */
async function createPeople(db: Db) {
  const prefix = testId();
  const ours = `${prefix}-ours`;
  const theirs = `${prefix}-theirs`;
  const admin = `${prefix}-admin`;
  /** Writes rows in any state, without the interceptors' side effects. */
  const seed = async (write: (trx: Db) => Promise<unknown>) => {
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await write(trx);
    });
  };
  await seed(async (trx) => {
    for (const id of [ours, theirs]) {
      await insertCompany(trx, {
        prefix: id,
        companyId: id,
        groupId: `${id}-grp`
      });
      await trx
        .insertInto("employeeType")
        .values({ id: `${id}-type`, name: "Employee", companyId: id })
        .execute();
      await trx
        .insertInto("group")
        .values({ id: `${id}-welders`, name: "Welders", companyId: id })
        .execute();
    }
    await trx
      .insertInto("group")
      .values({ id: `${ours}-painters`, name: "Painters", companyId: ours })
      .execute();
  });
  const email = (id: string) => `${id}@example.com`;
  const person = async (name: string) => {
    const id = `${prefix}-${name}`;
    await seed((trx) =>
      trx
        .insertInto("user")
        .values({ id, email: email(id), firstName: "Pat", lastName: name })
        .execute()
    );
    return id;
  };
  await person("admin");
  const invite = async (
    id: string,
    {
      companyId = ours,
      role = "employee" as Role,
      acceptedAt = null as string | null,
      revokedAt = null as string | null
    } = {}
  ) =>
    seed((trx) =>
      trx
        .insertInto("invite")
        .values({
          id: `${id}-${companyId}`,
          code: `${id}-${companyId}`,
          email: email(id),
          companyId,
          role,
          acceptedAt,
          revokedAt,
          createdBy: admin
        } as never)
        .execute()
    );
  const employee = (id: string, companyId = ours, active = false) =>
    seed((trx) =>
      trx
        .insertInto("employee")
        .values({ id, companyId, employeeTypeId: `${companyId}-type`, active })
        .execute()
    );
  const member = (id: string, companyId = ours, role: Role = "employee") =>
    seed((trx) =>
      trx
        .insertInto("userToCompany")
        .values({ userId: id, companyId, role })
        .execute()
    );
  /** People invited to our company as employees, not yet accepted. */
  const invited = (...names: string[]) =>
    Promise.all(
      names.map(async (name) => {
        const id = await person(name);
        await invite(id);
        await employee(id);
        return id;
      })
    );
  /** The invite accepted, as `acceptInvite` commits it. */
  const accept = (id: string) =>
    seed(async (trx) => {
      await trx
        .updateTable("invite")
        .set({ acceptedAt: ACCEPTED_AT })
        .where("id", "=", `${id}-${ours}`)
        .execute();
      await trx
        .insertInto("userToCompany")
        .values({ userId: id, companyId: ours, role: "employee" })
        .execute();
      await trx
        .updateTable("employee")
        .set({ active: true })
        .where("id", "=", id)
        .where("companyId", "=", ours)
        .execute();
    });
  const stateOf = async (id: string, companyId = ours) => {
    const row = await db
      .selectFrom("invite")
      .select([
        "code",
        "role",
        // As PostgREST answers them.
        sql<string | null>`to_json("acceptedAt") #>> '{}'`.as("acceptedAt"),
        sql<string | null>`to_json("revokedAt") #>> '{}'`.as("revokedAt")
      ])
      .where("id", "=", `${id}-${companyId}`)
      .executeTakeFirst();
    const account = await db
      .selectFrom("employee")
      .select("active")
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    const membership = await db
      .selectFrom("userToCompany")
      .select("userId")
      .where("userId", "=", id)
      .where("companyId", "=", companyId)
      .execute();
    return {
      ...row,
      active: account?.active,
      isMember: membership.length === 1
    };
  };
  /** Runs `then` once, after the service role's first read of `table`
   *  answers, or before its first `PATCH`: what another request commits in
   *  between. A read that others run beside is no such moment. */
  const clientThat = (
    table: string,
    then: () => Promise<unknown>,
    method: "GET" | "PATCH" = "GET"
  ) => {
    let done = false;
    const run = async () => {
      if (done) return;
      done = true;
      await then();
    };
    return createClient<Database>(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      {
        auth: { autoRefreshToken: false, persistSession: false },
        global: {
          fetch: async (input, init) => {
            const path = new URL(String(input)).pathname;
            const matches = path.endsWith(`/${table}`);
            if (matches && method === "PATCH" && init?.method === "PATCH") {
              await run();
            }
            const response = await fetch(input, init);
            if (matches && method === "GET") await run();
            return response;
          }
        }
      }
    );
  };
  const claimsOf = (grants: Grants): ExpandedClaims =>
    pageClaims(
      Object.fromEntries(
        Object.entries(grants).map(([module, actions]) => [
          module,
          { view: [], create: [], update: [], delete: [], ...actions }
        ])
      )
    );
  const as = (grants: Grants, client = getTestServiceRoleClient()) =>
    createServiceContext({
      actor: {
        type: "user",
        userId: admin,
        role: "employee",
        permissions: claimsOf(grants)
      },
      company: { id: ours, groupId: `${ours}-grp` },
      origin: ORIGIN,
      caller: client as never,
      system: () => client as never,
      pg: () => db as never,
      kv: () => {
        throw new Error("No kv in a database test");
      }
    });
  return {
    db,
    prefix,
    ours,
    theirs,
    admin,
    email,
    seed,
    person,
    invite,
    invited,
    employee,
    member,
    accept,
    stateOf,
    clientThat,
    as,
    /** The `user-admin` and `update-permissions` events sent for our company. */
    queued: async () =>
      receivedEvents({ companyId: ours })
        .filter(({ name }) =>
          ["carbon/user-admin", "carbon/update-permissions"].includes(name)
        )
        .map(({ data }) => data),
    emails: async () =>
      receivedEvents({ companyId: ours })
        .filter(({ name }) => name === "carbon/send-email")
        .map(({ data }) => data),
    auditedInvites: async () => {
      const { rows } = await sql<{
        recordId: string;
        metadata: unknown;
      }>`SELECT "recordId", "metadata" FROM ${sql.id(`auditLog_${ours}`)} WHERE "tableName" = 'invite' ORDER BY "recordId"`.execute(
        db
      );
      return rows;
    },
    membersOf: (groupId: string) =>
      db
        .selectFrom("membership")
        .select(["memberGroupId", "memberUserId"])
        .where("groupId", "=", groupId)
        .orderBy("memberGroupId")
        .orderBy("memberUserId")
        .execute()
  };
}

type Fixture = Awaited<ReturnType<typeof createPeople>>;

const deactivation = (f: Fixture, id: string, revokedAt: unknown) => ({
  id,
  type: "deactivate",
  companyId: f.ours,
  actorId: f.admin,
  ip: ORIGIN.ip,
  revokedAt
});

test("revoking one invite deactivates its user and audits the request's origin", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [id] = await people.invited("a");
  await people.member(id!, people.theirs);
  await people.employee(id!, people.theirs, true);
  await people.seed((trx) =>
    trx
      .insertInto("membership")
      .values({ groupId: `${people.ours}-welders`, memberUserId: id })
      .execute()
  );
  const result = await revokeInvites(
    people.as({ users: { delete: [people.ours] } }),
    {
      userIds: [id!],
      ...FORGED
    } as never
  );
  expect(expectOk(result)).toEqual({ revoked: 1 });
  expect(await people.stateOf(id!)).toMatchObject({
    revokedAt: expect.any(String),
    active: false
  });
  expect(await people.stateOf(id!, people.theirs)).toMatchObject({
    active: true,
    isMember: true
  });
  expect(await people.membersOf(`${people.ours}-welders`)).toEqual([]);
  expect(await people.queued()).toEqual([]);
  expect(await people.auditedInvites()).toEqual([
    {
      recordId: `${id}-${people.ours}`,
      metadata: { ipAddress: ORIGIN.ip, userAgent: ORIGIN.userAgent }
    }
  ]);
});

test("revoking several invites queues their deactivations with the request's IP", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [a, b] = await people.invited("a", "b");
  const result = await revokeInvites(
    people.as({ users: { delete: [people.ours] } }),
    {
      userIds: [a!, b!],
      ...FORGED
    } as never
  );
  expect(expectOk(result)).toEqual({ revoked: 2 });
  expect((await people.auditedInvites()).map((row) => row.metadata)).toEqual([
    { ipAddress: ORIGIN.ip, userAgent: ORIGIN.userAgent },
    { ipAddress: ORIGIN.ip, userAgent: ORIGIN.userAgent }
  ]);
  const queued = await people.queued();
  expect(queued).toEqual([
    deactivation(people, a!, expect.any(String)),
    deactivation(people, b!, queued[0]!.revokedAt)
  ]);
});

// The revoke is decided at its write: an acceptance after the check keeps the
// account active and the invite accepted.
test("revoking leaves an invite accepted after the check, and its account, alone", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  for (const others of [[], ["c", "d"]]) {
    const name = `late-${others.length}`;
    const [id, ...rest] = await people.invited(name, ...others);
    // Past the check's reads, before the revocation is written.
    const client = people.clientThat(
      "invite",
      () => people.accept(id!),
      "PATCH"
    );
    const result = await revokeInvites(
      people.as({ users: { delete: [people.ours] } }, client),
      { userIds: [id!, ...rest] }
    );
    expect(expectOk(result)).toEqual({ revoked: rest.length });
    expect(await people.stateOf(id!)).toMatchObject({
      revokedAt: null,
      active: true,
      isMember: true
    });
    expect((await people.queued()).map((event) => event.id)).toEqual(rest);
  }
});

// The send can reject after Inngest accepted the events: an invite whose
// deactivation may still run is never reopened.
test("invites stay revoked when queuing their deactivation fails, and a second revoke finishes it", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [a, b] = await people.invited("a", "b");
  const ctx = people.as({ users: { delete: [people.ours] } });
  const failed = await refusingEvents({ companyId: people.ours }, () =>
    revokeInvites(ctx, { userIds: [a!, b!] })
  );
  expect(expectRefusal(failed).category).toBe("internal");
  const stamps = [
    (await people.stateOf(a!)).revokedAt,
    (await people.stateOf(b!)).revokedAt
  ];
  expect(stamps).toEqual([expect.any(String), expect.any(String)]);
  expect(await people.queued()).toEqual([]);
  expect(await people.auditedInvites()).toHaveLength(2);

  const retried = await revokeInvites(ctx, { userIds: [a!, b!] });
  expect(expectOk(retried)).toEqual({ revoked: 0 });
  expect((await people.queued()).map((event) => event.id)).toEqual([a, b]);
  expect([
    (await people.stateOf(a!)).revokedAt,
    (await people.stateOf(b!)).revokedAt
  ]).toEqual(stamps);
  expect(await people.auditedInvites()).toHaveLength(2);
});

// The person keeps groups and overrides until the deactivation runs.
test("revoking an invite revoked earlier deactivates its user without revoking again", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const id = await people.person("a");
  await people.invite(id, { revokedAt: REVOKED_AT });
  await people.employee(id);
  await people.seed(async (trx) => {
    await trx
      .insertInto("membership")
      .values([
        { groupId: `${people.ours}-welders`, memberUserId: id },
        { groupId: `${people.theirs}-welders`, memberUserId: id }
      ])
      .execute();
    await trx
      .insertInto("permission")
      .values(
        [people.ours, people.theirs].map((companyId) => ({
          userId: id,
          companyId,
          module: "Sales" as const,
          level: "View" as const,
          createdBy: people.admin
        }))
      )
      .execute();
  });
  const result = await revokeInvites(
    people.as({ users: { delete: [people.ours] } }),
    {
      userIds: [id]
    }
  );
  expect(expectOk(result)).toEqual({ revoked: 0 });
  expect((await people.stateOf(id)).revokedAt).toBe(REVOKED_AT);
  expect(await people.membersOf(`${people.ours}-welders`)).toEqual([]);
  // The other company's group and override are not this one's to remove.
  expect(await people.membersOf(`${people.theirs}-welders`)).toHaveLength(1);
  const permissions = await people.db
    .selectFrom("permission")
    .select("companyId")
    .where("userId", "=", id)
    .execute();
  expect(permissions).toEqual([{ companyId: people.theirs }]);
});

test("revoking refuses a member, an accepted invite, another company's invite and no one", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const revoke = (userIds: string[]) =>
    revokeInvites(people.as({ users: { delete: [people.ours] } }), { userIds });
  const [pending] = await people.invited("pending");
  const active = await people.person("active");
  await people.invite(active);
  await people.member(active);
  const accepted = await people.person("accepted");
  await people.invite(accepted, { acceptedAt: ACCEPTED_AT });
  const elsewhere = await people.person("elsewhere");
  await people.invite(elsewhere, { companyId: people.theirs });
  await people.employee(elsewhere, people.theirs);

  for (const id of [active, accepted]) {
    expect(expectRefusal(await revoke([id])).category).toBe("rule");
  }
  for (const ids of [
    [pending!, elsewhere],
    [pending!, "nobody"]
  ]) {
    const settled = await revoke(ids);
    const error = errorIn(settled);
    expect(error?.category).toBe("notFound");
    // Users are read across companies: the email is not the caller's to see.
    expect(error?.message).not.toContain(people.email(elsewhere));
  }
  expect((await people.stateOf(elsewhere, people.theirs)).revokedAt).toBeNull();
  expect((await people.stateOf(pending!)).revokedAt).toBeNull();

  const forbidden = await revokeInvites(
    people.as({ users: { create: [people.ours] } }),
    { userIds: [pending!] }
  );
  expect(expectRefusal(forbidden).category).toBe("forbidden");
});

// Resending clears the acceptance, and accepting again would merge the
// invite's grants back over what an admin removed since.
test("resending refuses an active account, a deactivated contact, and a person this company did not invite", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const resend = (userIds: string[]) =>
    resendInvites(people.as({ users: { create: [people.ours] } }), { userIds });
  const [pending] = await people.invited("pending");
  const active = await people.person("active");
  await people.invite(active, { acceptedAt: ACCEPTED_AT });
  await people.employee(active, people.ours, true);
  await people.member(active);
  const contact = await people.person("contact");
  await people.invite(contact, { role: "customer" });
  const elsewhere = await people.person("elsewhere");
  await people.invite(elsewhere, { companyId: people.theirs });
  await people.employee(elsewhere, people.theirs);

  for (const [id, category] of [
    [active, "rule"],
    [contact, "rule"],
    [elsewhere, "notFound"],
    ["nobody", "notFound"]
  ] as const) {
    for (const ids of [[id], [pending!, id]]) {
      expect(expectRefusal(await resend(ids)).category).toBe(category);
    }
  }
  expect(await people.queued()).toEqual([]);
  expect(await people.emails()).toEqual([]);
  expect(await people.stateOf(active)).toMatchObject({
    code: `${active}-${people.ours}`,
    acceptedAt: ACCEPTED_AT
  });
});

// The job runs later: it may clear only the revocation the request saw.
test("resending several queues each with the request's origin and its revocation", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [a] = await people.invited("a");
  const b = await people.person("b");
  await people.invite(b, { revokedAt: REVOKED_AT });
  await people.employee(b);
  const result = await resendInvites(
    people.as({ users: { create: [people.ours] } }),
    {
      userIds: [a!, b],
      ...FORGED
    } as never
  );
  expect(expectOk(result)).toEqual({ queued: true });
  const event = {
    type: "resend",
    companyId: people.ours,
    location: ORIGIN.city,
    ip: ORIGIN.ip
  };
  expect(await people.queued()).toEqual([
    { ...event, id: a, revokedAt: null },
    { ...event, id: b, revokedAt: REVOKED_AT }
  ]);
});

test("resending to a user named twice sends one new link, from the request's origin", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [id] = await people.invited("a");
  const result = await resendInvites(
    people.as({ users: { create: [people.ours] } }),
    {
      userIds: [id!, id!],
      ...FORGED
    } as never
  );
  expect(expectOk(result)).toEqual({ queued: false });
  expect(await people.queued()).toEqual([]);
  const { code } = await people.stateOf(id!);
  expect(code).not.toBe(`${id}-${people.ours}`);
  const emails = await people.emails();
  expect(emails.map((email) => email.to)).toEqual([people.email(id!)]);
  expect(emails[0]!.text).toContain(code);
  expect(emails[0]!.text).toContain(ORIGIN.ip);
  expect(emails[0]!.text).not.toContain(FORGED.ip);
});

// The refresh is decided at its write: no new code and no email.
test("resending sends nothing for an invite accepted or revoked after the check", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [accepted, revoked] = await people.invited("accepted", "revoked");
  const revoke = () =>
    people.seed((trx) =>
      trx
        .updateTable("invite")
        .set({ revokedAt: REVOKED_AT })
        .where("id", "=", `${revoked}-${people.ours}`)
        .execute()
    );
  for (const [id, then, category, state] of [
    [
      accepted!,
      () => people.accept(accepted!),
      "rule",
      { acceptedAt: ACCEPTED_AT }
    ],
    [revoked!, revoke, "conflict", { revokedAt: REVOKED_AT }]
  ] as const) {
    const result = await resendInvites(
      people.as(
        { users: { create: [people.ours] } },
        people.clientThat("company", then)
      ),
      { userIds: [id] }
    );
    expect(expectRefusal(result).category).toBe(category);
    expect(await people.stateOf(id)).toMatchObject({
      code: `${id}-${people.ours}`,
      ...state
    });
  }
  expect(await people.emails()).toEqual([]);
});

// The table's bulk Send Invites queues through this read.
test("a user's revocation is read from this company's invite, not another's", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [a, b] = [await people.person("a"), await people.person("b")];
  await people.invite(a, { companyId: people.theirs });
  await people.invite(a, { revokedAt: REVOKED_AT });
  await people.invite(b);
  await people.invite(b, { companyId: people.theirs, revokedAt: REVOKED_AT });
  const revokedAt = await readInviteRevocations(
    getTestServiceRoleClient(),
    people.ours,
    [a, b, a]
  );
  expect(Object.fromEntries(revokedAt)).toEqual({
    [a]: REVOKED_AT,
    [b]: null
  });
});

test("deactivating refuses a person of another company and takes every kind of tie to this one", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const deactivate = (userIds: string[]) =>
    deactivateUsers(people.as({ users: { delete: [people.ours] } }), {
      userIds
    });
  const member = await people.person("member");
  await people.member(member);
  const employee = await people.person("employee");
  await people.employee(employee);
  const invitee = await people.person("invitee");
  await people.invite(invitee);
  const customer = await people.person("customer");
  const elsewhere = await people.person("elsewhere");
  await people.member(elsewhere, people.theirs);
  await people.employee(elsewhere, people.theirs, true);
  await people.invite(elsewhere, { companyId: people.theirs });
  await people.seed((trx) =>
    trx
      .insertInto("customerAccount")
      .values({ id: customer, customerId: "none", companyId: people.ours })
      .execute()
  );

  for (const ids of [[elsewhere], [member, elsewhere]]) {
    expect(expectRefusal(await deactivate(ids)).category).toBe("notFound");
  }
  expect(await people.queued()).toEqual([]);
  expect(await people.stateOf(elsewhere, people.theirs)).toMatchObject({
    active: true,
    isMember: true,
    revokedAt: null
  });

  const ids = [member, employee, invitee, customer];
  expect((await deactivate(ids)).unwrap()?.queued).toBe(true);
  expect((await people.queued()).map((event) => event.id)).toEqual(ids);

  expect(expectRefusal(await deactivate([people.admin])).category).toBe("rule");
});

test("a bulk permission change takes the company's employees and carries the request's IP", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [a] = await people.invited("a");
  const elsewhere = await people.person("elsewhere");
  await people.employee(elsewhere, people.theirs);
  const grants = [{ module: "Sales", page: null, level: "View" }];
  const change = (userIds: string[]) =>
    bulkUpdatePermissions(people.as({ users: { update: [people.ours] } }), {
      editType: "add",
      userIds,
      grants,
      ...FORGED
    } as never);
  expect(expectRefusal(await change([a!, elsewhere])).category).toBe(
    "notFound"
  );
  expect(await people.queued()).toEqual([]);

  expect(expectOk(await change([a!, a!]))).toEqual({ count: 1 });
  expect(await people.queued()).toEqual([
    {
      id: a,
      grants,
      addOnly: true,
      companyId: people.ours,
      actorId: people.admin,
      ip: ORIGIN.ip
    }
  ]);
});

// Members are written with the service role, keyed on global ids.
test("a group takes only the company's people and groups, once each", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const [a] = await people.invited("a");
  const elsewhere = await people.person("elsewhere");
  await people.employee(elsewhere, people.theirs);
  const welders = `${people.ours}-welders`;
  const editor = { users: { view: [people.ours], update: [people.ours] } };
  const update = (
    selections: string[],
    id = welders,
    grants: Grants = editor
  ) => updateGroup(people.as(grants), { id, name: "Fitters", selections });

  const refused = [
    [[`user_${a}`], `${people.theirs}-welders`, "notFound"],
    [[`user_${a}`, `user_${elsewhere}`], welders, "notFound"],
    [[`user_${a}`, `group_${people.theirs}-welders`], welders, "notFound"],
    [[`user_${a}`, `group_${welders}`], welders, "validation"]
  ] as const;
  for (const [selections, id, category] of refused) {
    expect(expectRefusal(await update([...selections], id)).category).toBe(
      category
    );
  }
  expect(
    expectRefusal(
      await update([`user_${a}`], welders, { users: { view: [people.ours] } })
    ).category
  ).toBe("forbidden");
  for (const id of [welders, `${people.theirs}-welders`]) {
    expect(await people.membersOf(id)).toEqual([]);
  }

  const painters = `${people.ours}-painters`;
  const selections = [
    `user_${a}`,
    `group_${painters}`,
    `user_${a}`,
    `group_${painters}`
  ];
  expect(expectOk(await update(selections))).toEqual({ id: welders });
  expect(await people.membersOf(welders)).toEqual([
    { memberGroupId: painters, memberUserId: null },
    { memberGroupId: null, memberUserId: a }
  ]);
  await update([`user_${a}`]);
  expect(await people.membersOf(welders)).toEqual([
    { memberGroupId: null, memberUserId: a }
  ]);
  const names = await people.db
    .selectFrom("group")
    .select(["companyId", "name"])
    .where("id", "in", [welders, `${people.theirs}-welders`])
    .orderBy("companyId")
    .execute();
  expect(names).toEqual([
    { companyId: people.ours, name: "Fitters" },
    { companyId: people.theirs, name: "Welders" }
  ]);

  const creator = { users: { create: [people.ours], update: [people.ours] } };
  const foreign = await createGroup(people.as(creator), {
    name: "Night shift",
    selections: [`user_${elsewhere}`]
  });
  expect(expectRefusal(foreign).category).toBe("notFound");
  const created = await createGroup(people.as(creator), {
    name: "Night shift",
    selections: [`user_${a}`, `user_${a}`]
  });
  expectOk(created);
  expect(await people.membersOf(created.unwrap()!.id)).toEqual([
    { memberGroupId: null, memberUserId: a }
  ]);
  expect(
    await people.db
      .selectFrom("group")
      .select(["id", "companyId"])
      .where("name", "=", "Night shift")
      .where("companyId", "in", [people.ours, people.theirs])
      .execute()
  ).toEqual([{ id: created.unwrap()!.id, companyId: people.ours }]);
});

// A second account insert fails, and its rollback deactivated the account the
// person already had.
test("a portal invite refuses a person already tied to the company, and another party's contact", async ({
  db,
  client: _client
}) => {
  const people = await createPeople(db);
  const id = await people.person("contact");
  const contactId = `${people.prefix}-contact`;
  await people.seed(async (trx) => {
    await trx
      .insertInto("contact")
      .values({
        id: contactId,
        companyId: people.ours,
        email: people.email(id).toUpperCase()
      })
      .execute();
    await trx
      .insertInto("customerContact")
      .values({
        id: contactId,
        contactId,
        customerId: "customer",
        companyId: people.ours
      })
      .execute();
    await trx
      .insertInto("supplierContact")
      .values({
        id: contactId,
        contactId,
        supplierId: "supplier",
        companyId: people.ours
      })
      .execute();
  });
  const all = {
    view: [people.ours],
    create: [people.ours],
    update: [people.ours]
  };
  const admin = {
    users: { create: [people.ours] },
    sales: all,
    purchasing: all
  };
  const inviteCustomer = (grants: Grants = admin, customerId = "customer") =>
    inviteCustomerContact(people.as(grants), {
      customerContactId: contactId,
      customerId
    });
  const inviteSupplier = () =>
    inviteSupplierContact(people.as(admin), {
      supplierContactId: contactId,
      supplierId: "supplier"
    });

  expect(expectRefusal(await inviteCustomer(admin, "other")).category).toBe(
    "notFound"
  );
  // The account and its invite are written beside each other, under the
  // caller's row-level security.
  expect(
    errorIn(await inviteCustomer({ users: { create: [people.ours] } }))
      ?.category
  ).toBe("forbidden");

  // Ties to another company do not stand in the way.
  await people.member(id, people.theirs, "customer");
  await people.invite(id, { companyId: people.theirs });
  const portal = (
    role: "customer" | "supplier"
  ): Parameters<typeof refuseUninvitableContact>[1] =>
    role === "customer"
      ? { role, id: contactId, customerId: "customer" }
      : { role, id: contactId, supplierId: "supplier" };
  for (const role of ["customer", "supplier"] as const) {
    expect(
      await refuseUninvitableContact(people.as(admin), portal(role))
    ).toBeNull();
  }

  // The invite is upserted on (email, company): it would take the portal
  // role in place of the pending employee invite.
  await people.invite(id);
  for (const invite of [inviteCustomer, inviteSupplier]) {
    expect(expectRefusal(await invite()).category).toBe("conflict");
  }
  expect((await people.stateOf(id)).role).toBe("employee");

  await people.seed((trx) =>
    trx.deleteFrom("invite").where("id", "=", `${id}-${people.ours}`).execute()
  );
  const accounts = [
    [
      "customerAccount",
      { id, customerId: "customer", companyId: people.ours },
      inviteCustomer
    ],
    [
      "supplierAccount",
      { id, supplierId: "supplier", companyId: people.ours },
      inviteSupplier
    ]
  ] as const;
  for (const [table, account, invite] of accounts) {
    await people.seed((trx) =>
      trx
        .insertInto(table)
        .values(account as never)
        .execute()
    );
    expect(expectRefusal(await invite()).category).toBe("conflict");
  }
  await people.seed((trx) =>
    trx.deleteFrom("customerAccount").where("id", "=", id).execute()
  );
  await people.member(id);
  expect(expectRefusal(await inviteCustomer()).category).toBe("conflict");
});
