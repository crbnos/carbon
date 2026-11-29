// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A user is one row shared by every company they belong to. Removing them from
// one company takes exactly what that company gave them.
import {
  deactivateCustomer,
  deactivateEmployee,
  deactivateSupplier,
  deactivateUser
} from "@carbon/auth/users.server";
import { sql } from "kysely";
import { expect } from "vitest";
import { type Fixture, seed as write, USER } from "./fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "./two-companies";

type Role = "employee" | "customer" | "supplier";

/** Rows as they are, without the groups the triggers would add for them. */
const seed: typeof write = (f, fn) =>
  write(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await fn(trx);
  });

/** A person with `role` in both companies, each having given them the same. */
async function member(t: TwoCompanies, role: Role): Promise<string> {
  const id = `${t.ours.prefix}-pat-${role}`;
  await seed(t.ours, (trx) =>
    trx
      .insertInto("user")
      .values({
        id,
        email: `${id}@example.com`,
        firstName: "Pat",
        lastName: role
      })
      .execute()
  );
  for (const f of [t.ours, t.theirs]) await join(f, id, role);
  await t.ours.db
    .insertInto("userPermission")
    .values({
      id,
      permissions: JSON.stringify({
        sales_view: [t.ours.companyId, t.theirs.companyId],
        sales_update: [t.ours.companyId]
      })
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet((eb) => ({
        permissions: eb.ref("excluded.permissions")
      }))
    )
    .execute();
  return id;
}

async function join(f: Fixture, id: string, role: Role) {
  const companyId = f.companyId;
  await seed(f, async (trx) => {
    await trx
      .insertInto("userToCompany")
      .values({ userId: id, companyId, role })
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
      await trx
        .insertInto("employeeType")
        .values({ id: `${f.prefix}-type`, name: "Employee", companyId })
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id,
          companyId,
          employeeTypeId: `${f.prefix}-type`,
          active: true
        })
        .execute();
      await trx
        .insertInto("employeeJob")
        .values({ id, companyId, locationId: f.locationId, title: "Welder" })
        .execute();
      await trx
        .insertInto("permission")
        .values({
          companyId,
          userId: id,
          module: "Inventory",
          level: "Edit",
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("group")
      .values({ id: `${f.prefix}-team-${role}`, name: "Team", companyId })
      .execute();
    await trx
      .insertInto("membership")
      .values({ groupId: `${f.prefix}-team-${role}`, memberUserId: id })
      .execute();
    await trx
      .insertInto("invite")
      .values({
        code: `${f.prefix}-${role}`,
        email: `${id}@example.com`,
        companyId,
        role,
        createdBy: USER
      } as never)
      .execute();
  });
}

/** What the person holds in `f`'s company. */
async function held(f: Fixture, id: string) {
  const { db, companyId } = f;
  const inCompany = (
    table:
      | "customerAccount"
      | "supplierAccount"
      | "employee"
      | "employeeJob"
  ) =>
    db
      .selectFrom(table)
      .selectAll()
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .execute();
  const [permissions, memberships, groups, grants, invites] =
    await Promise.all([
      db
        .selectFrom("userPermission")
        .select("permissions")
        .where("id", "=", id)
        .executeTakeFirst(),
      db
        .selectFrom("userToCompany")
        .select("role")
        .where("userId", "=", id)
        .where("companyId", "=", companyId)
        .execute(),
      db
        .selectFrom("membership")
        .innerJoin("group", "group.id", "membership.groupId")
        .select("group.name")
        .where("memberUserId", "=", id)
        .where("group.companyId", "=", companyId)
        .execute(),
      db
        .selectFrom("permission")
        .select("module")
        .where("userId", "=", id)
        .where("companyId", "=", companyId)
        .execute(),
      db
        .selectFrom("invite")
        .select("revokedAt")
        .where("email", "=", `${id}@example.com`)
        .where("companyId", "=", companyId)
        .orderBy("code")
        .execute()
    ]);
  const keys = permissions?.permissions as Record<string, string[]>;
  return {
    membership: memberships.map((row) => row.role),
    portalKeys: Object.keys(keys).filter((key) =>
      keys[key]?.includes(companyId)
    ),
    groups: groups.map((row) => row.name),
    grants: grants.map((row) => row.module),
    employee: (await inCompany("employee")).map((row) => ({
      active: "active" in row && row.active
    })),
    jobs: (await inCompany("employeeJob")).length,
    accounts:
      (await inCompany("customerAccount")).length +
      (await inCompany("supplierAccount")).length,
    openInvites: invites.filter((row) => row.revokedAt === null).length
  };
}

const COMMON = {
  groups: ["Team"],
  openInvites: 1
};

const HELD: Record<Role, Record<string, unknown>> = {
  employee: {
    ...COMMON,
    membership: ["employee"],
    grants: ["Inventory"],
    employee: [{ active: true }],
    jobs: 1,
    accounts: 0
  },
  customer: {
    ...COMMON,
    membership: ["customer"],
    grants: [],
    employee: [],
    jobs: 0,
    accounts: 1
  },
  supplier: {
    ...COMMON,
    membership: ["supplier"],
    grants: [],
    employee: [],
    jobs: 0,
    accounts: 1
  }
};

const TAKEN: Record<Role, Record<string, unknown>> = {
  employee: {
    membership: [],
    portalKeys: [],
    groups: [],
    grants: [],
    // The row stays, inactive, and so does the org placement: a re-invite
    // could not reconstruct it.
    employee: [{ active: false }],
    jobs: 1,
    accounts: 0,
    openInvites: 0
  },
  customer: {
    membership: [],
    portalKeys: [],
    groups: [],
    grants: [],
    employee: [],
    jobs: 0,
    accounts: 0,
    openInvites: 0
  },
  supplier: {
    membership: [],
    portalKeys: [],
    groups: [],
    grants: [],
    employee: [],
    jobs: 0,
    accounts: 0,
    openInvites: 0
  }
};

for (const role of ["employee", "customer", "supplier"] as const) {
  twoCompanyTest(
    `deactivating a ${role} takes what our company gave them and nothing of another's`,
    async (t) => {
      const id = await member(t, role);
      const bystander = `${id}-2`;
      await seed(t.ours, async (trx) => {
        await trx
          .insertInto("user")
          .values({
            id: bystander,
            email: `${bystander}@example.com`,
            firstName: "Kim",
            lastName: role
          })
          .execute();
        await trx
          .insertInto("userToCompany")
          .values({ userId: bystander, companyId: t.ours.companyId, role })
          .execute();
        await trx
          .insertInto("membership")
          .values({
            groupId: `${t.ours.prefix}-team-${role}`,
            memberUserId: bystander
          })
          .execute();
      });
      expect(await held(t.ours, id)).toEqual({
        ...HELD[role],
        portalKeys: ["sales_view", "sales_update"]
      });

      const result = await deactivateUser(
        t.client,
        id,
        t.ours.companyId,
        USER
      );

      expect(result.success).toBe(true);
      expect(await held(t.ours, id)).toEqual(TAKEN[role]);
      expect(await held(t.theirs, id)).toEqual({
        ...HELD[role],
        portalKeys: ["sales_view"]
      });
      expect(
        await t.ours.db
          .selectFrom("userToCompany")
          .innerJoin("membership", "memberUserId", "userId")
          .select("userId")
          .where("userId", "=", bystander)
          .execute()
      ).toEqual([{ userId: bystander }]);
    }
  );
}

// The create*Account rollbacks call these directly, not `deactivateUser`.
for (const [role, deactivate] of [
  ["employee", deactivateEmployee],
  ["customer", deactivateCustomer],
  ["supplier", deactivateSupplier]
] as const) {
  twoCompanyTest(
    `rolling back a ${role} account takes their access and leaves their invite open`,
    async (t) => {
      const id = await member(t, role);
      const result = await deactivate(t.client, id, t.ours.companyId);
      expect(result.success).toBe(true);
      expect(await held(t.ours, id)).toEqual({
        ...TAKEN[role],
        openInvites: 1
      });
      expect(await held(t.theirs, id)).toEqual({
        ...HELD[role],
        portalKeys: ["sales_view"]
      });
    }
  );
}

twoCompanyTest(
  "an invite already revoked keeps the moment it was revoked",
  async (t) => {
    const id = await member(t, "employee");
    const invite = () =>
      t.ours.db
        .selectFrom("invite")
        .select("revokedAt")
        .where("email", "=", `${id}@example.com`)
        .where("companyId", "=", t.ours.companyId)
        .executeTakeFirstOrThrow();
    await t.ours.db
      .updateTable("invite")
      .set({ revokedAt: "2026-01-02T00:00:00Z" })
      .where("email", "=", `${id}@example.com`)
      .where("companyId", "=", t.ours.companyId)
      .execute();
    const before = await invite();
    await deactivateUser(t.client, id, t.ours.companyId, USER);
    expect(await invite()).toEqual(before);
  }
);

twoCompanyTest(
  "a person who never joined is deactivated by their own company's invite only",
  async (t) => {
    const id = await member(t, "employee");
    await seed(t.ours, (trx) =>
      trx.deleteFrom("userToCompany").where("userId", "=", id).execute()
    );
    await seed(t.ours, (trx) =>
      trx
        .deleteFrom("invite")
        .where("email", "=", `${id}@example.com`)
        .where("companyId", "=", t.ours.companyId)
        .execute()
    );

    const result = await deactivateUser(t.client, id, t.ours.companyId, USER);

    // Another company's invite says nothing about ours.
    expect(result).toEqual({
      success: true,
      message: "User already deactivated"
    });
    expect(await held(t.ours, id)).toMatchObject({
      grants: ["Inventory"],
      employee: [{ active: true }]
    });
  }
);

twoCompanyTest(
  "a person of two companies with no invite is deactivated in the one that asks",
  async (t) => {
    const id = await member(t, "employee");
    await t.ours.db
      .deleteFrom("invite")
      .where("email", "=", `${id}@example.com`)
      .execute();

    const result = await deactivateUser(
      t.client,
      id,
      t.ours.companyId,
      USER
    );

    expect(result.success).toBe(true);
    expect((await held(t.ours, id)).membership).toEqual([]);
    expect((await held(t.theirs, id)).membership).toEqual(["employee"]);
  }
);
