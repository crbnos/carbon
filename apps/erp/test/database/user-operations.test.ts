// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// Inviting, revoking, deactivating and grouping people, each in one company:
// the users are global rows, read and written with the service role.
import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import type { ExpandedClaims } from "@carbon/database/access";
import { createClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { expect, it } from "vitest";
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
import { receivedEvents, refusingEvents } from "../inngest-receiver";
import { pageClaims } from "../page-claims";
import {
  connectLocalTestDatabase,
  hasLocalDatabase,
  removeTestRows
} from "./fixtures/local-database";
import { localServiceRoleClient } from "./fixtures/local-supabase";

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
async function peopleFixture() {
  const db = await connectLocalTestDatabase();
  const prefix = `people-${crypto.randomUUID().slice(0, 8)}`;
  const ours = `${prefix}-ours`;
  const theirs = `${prefix}-theirs`;
  const admin = `${prefix}-admin`;
  const userIds: string[] = [];
  /** Writes rows in any state, without the interceptors' side effects. */
  const seed = async (
    write: (
      trx: Parameters<Parameters<typeof removeTestRows>[1]>[0]
    ) => Promise<unknown>
  ) => {
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await write(trx);
    });
  };
  await seed(async (trx) => {
    for (const id of [ours, theirs]) {
      await trx
        .insertInto("companyGroup")
        .values({ id: `${id}-grp`, name: id, createdBy: "system" })
        .execute();
      await trx
        .insertInto("company")
        .values({
          id,
          name: id,
          companyGroupId: `${id}-grp`,
          baseCurrencyCode: "USD",
          timezone: "America/New_York"
        })
        .execute();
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
    userIds.push(id);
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
  const as = (grants: Grants, client = localServiceRoleClient()!) =>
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
      (await receivedEvents({ companyId: ours }))
        .filter(({ name }) =>
          ["carbon/user-admin", "carbon/update-permissions"].includes(name)
        )
        .map(({ data }) => data),
    emails: async () =>
      (await receivedEvents({ companyId: ours }))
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
        .execute(),
    async cleanup() {
      await removeTestRows(db, async (trx) => {
        await trx
          .deleteFrom("company")
          .where("id", "in", [ours, theirs])
          .execute();
        await trx
          .deleteFrom("companyGroup")
          .where("id", "in", [`${ours}-grp`, `${theirs}-grp`])
          .execute();
        await trx.deleteFrom("user").where("id", "in", userIds).execute();
        await sql`DROP TABLE IF EXISTS ${sql.id(`auditLog_${ours}`)}`.execute(
          trx
        );
      });
      await db.destroy();
    }
  };
}

type Fixture = Awaited<ReturnType<typeof peopleFixture>>;

const hasStack = hasLocalDatabase && Boolean(localServiceRoleClient());
const peopleTest = (name: string, run: (f: Fixture) => Promise<void>) =>
  it.skipIf(!hasStack)(
    name,
    async () => {
      const f = await peopleFixture();
      try {
        await run(f);
      } finally {
        await f.cleanup();
      }
    },
    60_000
  );

const deactivation = (f: Fixture, id: string, revokedAt: unknown) => ({
  id,
  type: "deactivate",
  companyId: f.ours,
  actorId: f.admin,
  ip: ORIGIN.ip,
  revokedAt
});

peopleTest(
  "revoking one invite deactivates its user and audits the request's origin",
  async (f) => {
    const [id] = await f.invited("a");
    await f.member(id!, f.theirs);
    await f.employee(id!, f.theirs, true);
    await f.seed((trx) =>
      trx
        .insertInto("membership")
        .values({ groupId: `${f.ours}-welders`, memberUserId: id })
        .execute()
    );
    const result = await revokeInvites(f.as({ users: { delete: [f.ours] } }), {
      userIds: [id!],
      ...FORGED
    } as never);
    expect(result).toEqual({ data: { revoked: 1 }, error: null });
    expect(await f.stateOf(id!)).toMatchObject({
      revokedAt: expect.any(String),
      active: false
    });
    expect(await f.stateOf(id!, f.theirs)).toMatchObject({
      active: true,
      isMember: true
    });
    expect(await f.membersOf(`${f.ours}-welders`)).toEqual([]);
    expect(await f.queued()).toEqual([]);
    expect(await f.auditedInvites()).toEqual([
      {
        recordId: `${id}-${f.ours}`,
        metadata: { ipAddress: ORIGIN.ip, userAgent: ORIGIN.userAgent }
      }
    ]);
  }
);

peopleTest(
  "revoking several invites queues their deactivations with the request's IP",
  async (f) => {
    const [a, b] = await f.invited("a", "b");
    const result = await revokeInvites(f.as({ users: { delete: [f.ours] } }), {
      userIds: [a!, b!],
      ...FORGED
    } as never);
    expect(result).toEqual({ data: { revoked: 2 }, error: null });
    expect((await f.auditedInvites()).map((row) => row.metadata)).toEqual([
      { ipAddress: ORIGIN.ip, userAgent: ORIGIN.userAgent },
      { ipAddress: ORIGIN.ip, userAgent: ORIGIN.userAgent }
    ]);
    const queued = await f.queued();
    expect(queued).toEqual([
      deactivation(f, a!, expect.any(String)),
      deactivation(f, b!, queued[0]!.revokedAt)
    ]);
  }
);

// The revoke is decided at its write: an acceptance after the check keeps the
// account active and the invite accepted.
peopleTest(
  "revoking leaves an invite accepted after the check, and its account, alone",
  async (f) => {
    for (const others of [[], ["c", "d"]]) {
      const name = `late-${others.length}`;
      const [id, ...rest] = await f.invited(name, ...others);
      // Past the check's reads, before the revocation is written.
      const client = f.clientThat("invite", () => f.accept(id!), "PATCH");
      const result = await revokeInvites(
        f.as({ users: { delete: [f.ours] } }, client),
        { userIds: [id!, ...rest] }
      );
      expect(result).toEqual({ data: { revoked: rest.length }, error: null });
      expect(await f.stateOf(id!)).toMatchObject({
        revokedAt: null,
        active: true,
        isMember: true
      });
      expect((await f.queued()).map((event) => event.id)).toEqual(rest);
    }
  }
);

// The send can reject after Inngest accepted the events: an invite whose
// deactivation may still run is never reopened.
peopleTest(
  "invites stay revoked when queuing their deactivation fails, and a second revoke finishes it",
  async (f) => {
    const [a, b] = await f.invited("a", "b");
    const ctx = f.as({ users: { delete: [f.ours] } });
    const failed = await refusingEvents({ companyId: f.ours }, () =>
      revokeInvites(ctx, { userIds: [a!, b!] })
    );
    expect(failed.error?.category).toBe("internal");
    const stamps = [
      (await f.stateOf(a!)).revokedAt,
      (await f.stateOf(b!)).revokedAt
    ];
    expect(stamps).toEqual([expect.any(String), expect.any(String)]);
    expect(await f.queued()).toEqual([]);
    expect(await f.auditedInvites()).toHaveLength(2);

    const retried = await revokeInvites(ctx, { userIds: [a!, b!] });
    expect(retried).toEqual({ data: { revoked: 0 }, error: null });
    expect((await f.queued()).map((event) => event.id)).toEqual([a, b]);
    expect([
      (await f.stateOf(a!)).revokedAt,
      (await f.stateOf(b!)).revokedAt
    ]).toEqual(stamps);
    expect(await f.auditedInvites()).toHaveLength(2);
  }
);

// The person keeps groups and overrides until the deactivation runs.
peopleTest(
  "revoking an invite revoked earlier deactivates its user without revoking again",
  async (f) => {
    const id = await f.person("a");
    await f.invite(id, { revokedAt: REVOKED_AT });
    await f.employee(id);
    await f.seed(async (trx) => {
      await trx
        .insertInto("membership")
        .values([
          { groupId: `${f.ours}-welders`, memberUserId: id },
          { groupId: `${f.theirs}-welders`, memberUserId: id }
        ])
        .execute();
      await trx
        .insertInto("permission")
        .values(
          [f.ours, f.theirs].map((companyId) => ({
            userId: id,
            companyId,
            module: "Sales" as const,
            level: "View" as const,
            createdBy: f.admin
          }))
        )
        .execute();
    });
    const result = await revokeInvites(f.as({ users: { delete: [f.ours] } }), {
      userIds: [id]
    });
    expect(result).toEqual({ data: { revoked: 0 }, error: null });
    expect((await f.stateOf(id)).revokedAt).toBe(REVOKED_AT);
    expect(await f.membersOf(`${f.ours}-welders`)).toEqual([]);
    // The other company's group and override are not this one's to remove.
    expect(await f.membersOf(`${f.theirs}-welders`)).toHaveLength(1);
    const permissions = await f.db
      .selectFrom("permission")
      .select("companyId")
      .where("userId", "=", id)
      .execute();
    expect(permissions).toEqual([{ companyId: f.theirs }]);
  }
);

peopleTest(
  "revoking refuses a member, an accepted invite, another company's invite and no one",
  async (f) => {
    const revoke = (userIds: string[]) =>
      revokeInvites(f.as({ users: { delete: [f.ours] } }), { userIds });
    const [pending] = await f.invited("pending");
    const active = await f.person("active");
    await f.invite(active);
    await f.member(active);
    const accepted = await f.person("accepted");
    await f.invite(accepted, { acceptedAt: ACCEPTED_AT });
    const elsewhere = await f.person("elsewhere");
    await f.invite(elsewhere, { companyId: f.theirs });
    await f.employee(elsewhere, f.theirs);

    for (const id of [active, accepted]) {
      expect((await revoke([id])).error?.category).toBe("rule");
    }
    for (const ids of [
      [pending!, elsewhere],
      [pending!, "nobody"]
    ]) {
      const { error } = await revoke(ids);
      expect(error?.category).toBe("notFound");
      // Users are read across companies: the email is not the caller's to see.
      expect(error?.message).not.toContain(f.email(elsewhere));
    }
    expect((await f.stateOf(elsewhere, f.theirs)).revokedAt).toBeNull();
    expect((await f.stateOf(pending!)).revokedAt).toBeNull();

    const forbidden = await revokeInvites(
      f.as({ users: { create: [f.ours] } }),
      { userIds: [pending!] }
    );
    expect(forbidden.error?.category).toBe("forbidden");
  }
);

// Resending clears the acceptance, and accepting again would merge the
// invite's grants back over what an admin removed since.
peopleTest(
  "resending refuses an active account, a deactivated contact, and a person this company did not invite",
  async (f) => {
    const resend = (userIds: string[]) =>
      resendInvites(f.as({ users: { create: [f.ours] } }), { userIds });
    const [pending] = await f.invited("pending");
    const active = await f.person("active");
    await f.invite(active, { acceptedAt: ACCEPTED_AT });
    await f.employee(active, f.ours, true);
    await f.member(active);
    const contact = await f.person("contact");
    await f.invite(contact, { role: "customer" });
    const elsewhere = await f.person("elsewhere");
    await f.invite(elsewhere, { companyId: f.theirs });
    await f.employee(elsewhere, f.theirs);

    for (const [id, category] of [
      [active, "rule"],
      [contact, "rule"],
      [elsewhere, "notFound"],
      ["nobody", "notFound"]
    ] as const) {
      for (const ids of [[id], [pending!, id]]) {
        expect((await resend(ids)).error?.category).toBe(category);
      }
    }
    expect(await f.queued()).toEqual([]);
    expect(await f.emails()).toEqual([]);
    expect(await f.stateOf(active)).toMatchObject({
      code: `${active}-${f.ours}`,
      acceptedAt: ACCEPTED_AT
    });
  }
);

// The job runs later: it may clear only the revocation the request saw.
peopleTest(
  "resending several queues each with the request's origin and its revocation",
  async (f) => {
    const [a] = await f.invited("a");
    const b = await f.person("b");
    await f.invite(b, { revokedAt: REVOKED_AT });
    await f.employee(b);
    const result = await resendInvites(f.as({ users: { create: [f.ours] } }), {
      userIds: [a!, b],
      ...FORGED
    } as never);
    expect(result).toEqual({ data: { queued: true }, error: null });
    const event = {
      type: "resend",
      companyId: f.ours,
      location: ORIGIN.city,
      ip: ORIGIN.ip
    };
    expect(await f.queued()).toEqual([
      { ...event, id: a, revokedAt: null },
      { ...event, id: b, revokedAt: REVOKED_AT }
    ]);
  }
);

peopleTest(
  "resending to a user named twice sends one new link, from the request's origin",
  async (f) => {
    const [id] = await f.invited("a");
    const result = await resendInvites(f.as({ users: { create: [f.ours] } }), {
      userIds: [id!, id!],
      ...FORGED
    } as never);
    expect(result).toEqual({ data: { queued: false }, error: null });
    expect(await f.queued()).toEqual([]);
    const { code } = await f.stateOf(id!);
    expect(code).not.toBe(`${id}-${f.ours}`);
    const emails = await f.emails();
    expect(emails.map((email) => email.to)).toEqual([f.email(id!)]);
    expect(emails[0]!.text).toContain(code);
    expect(emails[0]!.text).toContain(ORIGIN.ip);
    expect(emails[0]!.text).not.toContain(FORGED.ip);
  }
);

// The refresh is decided at its write: no new code and no email.
peopleTest(
  "resending sends nothing for an invite accepted or revoked after the check",
  async (f) => {
    const [accepted, revoked] = await f.invited("accepted", "revoked");
    const revoke = () =>
      f.seed((trx) =>
        trx
          .updateTable("invite")
          .set({ revokedAt: REVOKED_AT })
          .where("id", "=", `${revoked}-${f.ours}`)
          .execute()
      );
    for (const [id, then, category, state] of [
      [
        accepted!,
        () => f.accept(accepted!),
        "rule",
        { acceptedAt: ACCEPTED_AT }
      ],
      [revoked!, revoke, "conflict", { revokedAt: REVOKED_AT }]
    ] as const) {
      const result = await resendInvites(
        f.as({ users: { create: [f.ours] } }, f.clientThat("company", then)),
        { userIds: [id] }
      );
      expect(result.error?.category).toBe(category);
      expect(await f.stateOf(id)).toMatchObject({
        code: `${id}-${f.ours}`,
        ...state
      });
    }
    expect(await f.emails()).toEqual([]);
  }
);

// The table's bulk Send Invites queues through this read.
peopleTest(
  "a user's revocation is read from this company's invite, not another's",
  async (f) => {
    const [a, b] = [await f.person("a"), await f.person("b")];
    await f.invite(a, { companyId: f.theirs });
    await f.invite(a, { revokedAt: REVOKED_AT });
    await f.invite(b);
    await f.invite(b, { companyId: f.theirs, revokedAt: REVOKED_AT });
    const revokedAt = await readInviteRevocations(
      localServiceRoleClient()!,
      f.ours,
      [a, b, a]
    );
    expect(Object.fromEntries(revokedAt)).toEqual({
      [a]: REVOKED_AT,
      [b]: null
    });
  }
);

peopleTest(
  "deactivating refuses a person of another company and takes every kind of tie to this one",
  async (f) => {
    const deactivate = (userIds: string[]) =>
      deactivateUsers(f.as({ users: { delete: [f.ours] } }), { userIds });
    const member = await f.person("member");
    await f.member(member);
    const employee = await f.person("employee");
    await f.employee(employee);
    const invitee = await f.person("invitee");
    await f.invite(invitee);
    const customer = await f.person("customer");
    const elsewhere = await f.person("elsewhere");
    await f.member(elsewhere, f.theirs);
    await f.employee(elsewhere, f.theirs, true);
    await f.invite(elsewhere, { companyId: f.theirs });
    await f.seed((trx) =>
      trx
        .insertInto("customerAccount")
        .values({ id: customer, customerId: "none", companyId: f.ours })
        .execute()
    );

    for (const ids of [[elsewhere], [member, elsewhere]]) {
      expect((await deactivate(ids)).error?.category).toBe("notFound");
    }
    expect(await f.queued()).toEqual([]);
    expect(await f.stateOf(elsewhere, f.theirs)).toMatchObject({
      active: true,
      isMember: true,
      revokedAt: null
    });

    const ids = [member, employee, invitee, customer];
    expect((await deactivate(ids)).data?.queued).toBe(true);
    expect((await f.queued()).map((event) => event.id)).toEqual(ids);

    expect((await deactivate([f.admin])).error?.category).toBe("rule");
  }
);

peopleTest(
  "a bulk permission change takes the company's employees and carries the request's IP",
  async (f) => {
    const [a] = await f.invited("a");
    const elsewhere = await f.person("elsewhere");
    await f.employee(elsewhere, f.theirs);
    const grants = [{ module: "Sales", page: null, level: "View" }];
    const change = (userIds: string[]) =>
      bulkUpdatePermissions(f.as({ users: { update: [f.ours] } }), {
        editType: "add",
        userIds,
        grants,
        ...FORGED
      } as never);
    expect((await change([a!, elsewhere])).error?.category).toBe("notFound");
    expect(await f.queued()).toEqual([]);

    expect(await change([a!, a!])).toEqual({ data: { count: 1 }, error: null });
    expect(await f.queued()).toEqual([
      {
        id: a,
        grants,
        addOnly: true,
        companyId: f.ours,
        actorId: f.admin,
        ip: ORIGIN.ip
      }
    ]);
  }
);

// Members are written with the service role, keyed on global ids.
peopleTest(
  "a group takes only the company's people and groups, once each",
  async (f) => {
    const [a] = await f.invited("a");
    const elsewhere = await f.person("elsewhere");
    await f.employee(elsewhere, f.theirs);
    const welders = `${f.ours}-welders`;
    const editor = { users: { view: [f.ours], update: [f.ours] } };
    const update = (
      selections: string[],
      id = welders,
      grants: Grants = editor
    ) => updateGroup(f.as(grants), { id, name: "Fitters", selections });

    const refused = [
      [[`user_${a}`], `${f.theirs}-welders`, "notFound"],
      [[`user_${a}`, `user_${elsewhere}`], welders, "notFound"],
      [[`user_${a}`, `group_${f.theirs}-welders`], welders, "notFound"],
      [[`user_${a}`, `group_${welders}`], welders, "validation"]
    ] as const;
    for (const [selections, id, category] of refused) {
      expect((await update([...selections], id)).error?.category).toBe(
        category
      );
    }
    expect(
      (await update([`user_${a}`], welders, { users: { view: [f.ours] } }))
        .error?.category
    ).toBe("forbidden");
    for (const id of [welders, `${f.theirs}-welders`]) {
      expect(await f.membersOf(id)).toEqual([]);
    }

    const painters = `${f.ours}-painters`;
    const selections = [
      `user_${a}`,
      `group_${painters}`,
      `user_${a}`,
      `group_${painters}`
    ];
    expect(await update(selections)).toEqual({
      data: { id: welders },
      error: null
    });
    expect(await f.membersOf(welders)).toEqual([
      { memberGroupId: painters, memberUserId: null },
      { memberGroupId: null, memberUserId: a }
    ]);
    await update([`user_${a}`]);
    expect(await f.membersOf(welders)).toEqual([
      { memberGroupId: null, memberUserId: a }
    ]);
    const names = await f.db
      .selectFrom("group")
      .select(["companyId", "name"])
      .where("id", "in", [welders, `${f.theirs}-welders`])
      .orderBy("companyId")
      .execute();
    expect(names).toEqual([
      { companyId: f.ours, name: "Fitters" },
      { companyId: f.theirs, name: "Welders" }
    ]);

    const creator = { users: { create: [f.ours], update: [f.ours] } };
    const foreign = await createGroup(f.as(creator), {
      name: "Night shift",
      selections: [`user_${elsewhere}`]
    });
    expect(foreign.error?.category).toBe("notFound");
    const created = await createGroup(f.as(creator), {
      name: "Night shift",
      selections: [`user_${a}`, `user_${a}`]
    });
    expect(created.error).toBeNull();
    expect(await f.membersOf(created.data!.id)).toEqual([
      { memberGroupId: null, memberUserId: a }
    ]);
    expect(
      await f.db
        .selectFrom("group")
        .select(["id", "companyId"])
        .where("name", "=", "Night shift")
        .where("companyId", "in", [f.ours, f.theirs])
        .execute()
    ).toEqual([{ id: created.data!.id, companyId: f.ours }]);
  }
);

// A second account insert fails, and its rollback deactivated the account the
// person already had.
peopleTest(
  "a portal invite refuses a person already tied to the company, and another party's contact",
  async (f) => {
    const id = await f.person("contact");
    const contactId = `${f.prefix}-contact`;
    await f.seed(async (trx) => {
      await trx
        .insertInto("contact")
        .values({
          id: contactId,
          companyId: f.ours,
          email: f.email(id).toUpperCase()
        })
        .execute();
      await trx
        .insertInto("customerContact")
        .values({
          id: contactId,
          contactId,
          customerId: "customer",
          companyId: f.ours
        })
        .execute();
      await trx
        .insertInto("supplierContact")
        .values({
          id: contactId,
          contactId,
          supplierId: "supplier",
          companyId: f.ours
        })
        .execute();
    });
    const all = { view: [f.ours], create: [f.ours], update: [f.ours] };
    const admin = { users: { create: [f.ours] }, sales: all, purchasing: all };
    const inviteCustomer = (grants: Grants = admin, customerId = "customer") =>
      inviteCustomerContact(f.as(grants), {
        customerContactId: contactId,
        customerId
      });
    const inviteSupplier = () =>
      inviteSupplierContact(f.as(admin), {
        supplierContactId: contactId,
        supplierId: "supplier"
      });

    expect((await inviteCustomer(admin, "other")).error?.category).toBe(
      "notFound"
    );
    // The account and its invite are written beside each other, under the
    // caller's row-level security.
    expect(
      (await inviteCustomer({ users: { create: [f.ours] } })).error?.category
    ).toBe("forbidden");

    // Ties to another company do not stand in the way.
    await f.member(id, f.theirs, "customer");
    await f.invite(id, { companyId: f.theirs });
    const portal = (
      role: "customer" | "supplier"
    ): Parameters<typeof refuseUninvitableContact>[1] =>
      role === "customer"
        ? { role, id: contactId, customerId: "customer" }
        : { role, id: contactId, supplierId: "supplier" };
    for (const role of ["customer", "supplier"] as const) {
      expect(
        await refuseUninvitableContact(f.as(admin), portal(role))
      ).toBeNull();
    }

    // The invite is upserted on (email, company): it would take the portal
    // role in place of the pending employee invite.
    await f.invite(id);
    for (const invite of [inviteCustomer, inviteSupplier]) {
      expect((await invite()).error?.category).toBe("conflict");
    }
    expect((await f.stateOf(id)).role).toBe("employee");

    await f.seed((trx) =>
      trx.deleteFrom("invite").where("id", "=", `${id}-${f.ours}`).execute()
    );
    const accounts = [
      [
        "customerAccount",
        { id, customerId: "customer", companyId: f.ours },
        inviteCustomer
      ],
      [
        "supplierAccount",
        { id, supplierId: "supplier", companyId: f.ours },
        inviteSupplier
      ]
    ] as const;
    for (const [table, account, invite] of accounts) {
      await f.seed((trx) =>
        trx
          .insertInto(table)
          .values(account as never)
          .execute()
      );
      expect((await invite()).error?.category).toBe("conflict");
    }
    await f.seed((trx) =>
      trx.deleteFrom("customerAccount").where("id", "=", id).execute()
    );
    await f.member(id);
    expect((await inviteCustomer()).error?.category).toBe("conflict");
  }
);
