// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A user is one row shared by every company they belong to. Removing them from
// one company takes exactly what that company gave them.
import { apiKeyCacheKey } from "@carbon/auth/auth.server";
import {
  deactivateCustomer,
  deactivateEmployee,
  deactivateSupplier,
  deactivateUser,
  getPermissionCacheKey
} from "@carbon/auth/users.server";
import { setEmployeePin, verifyEmployeePin } from "@carbon/ee/console.server";
import { redis } from "@carbon/kv";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, seed as write, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";

type Role = "employee" | "customer" | "supplier";

/** Rows as they are, without the groups the triggers would add for them. */
const seed: typeof write = (f, fn) =>
  write(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    return fn(trx);
  });

/** A person with `role` in both companies, each having given them the same. */
async function member(t: TwoCompanies, role: Role): Promise<string> {
  const id = `${t.company.prefix}-pat-${role}`;
  await seed(t.company, (trx) =>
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
  for (const f of [t.company, t.otherCompany]) await join(f, id, role);
  await t.company.db
    .insertInto("userPermission")
    .values({
      id,
      permissions: JSON.stringify({
        sales_view: [t.company.companyId, t.otherCompany.companyId],
        sales_update: [t.company.companyId]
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

async function join(company: Company, id: string, role: Role) {
  const companyId = company.companyId;
  await seed(company, async (trx) => {
    await trx
      .insertInto("userToCompany")
      .values({ userId: id, companyId, role })
      .execute();
    if (role === "customer") {
      await trx
        .insertInto("customerAccount")
        .values({ id, customerId: company.customerId, companyId })
        .execute();
    } else if (role === "supplier") {
      await trx
        .insertInto("supplierAccount")
        .values({ id, supplierId: company.supplierId, companyId })
        .execute();
    } else {
      await trx
        .insertInto("employeeType")
        .values({ id: `${company.prefix}-type`, name: "Employee", companyId })
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id,
          companyId,
          employeeTypeId: `${company.prefix}-type`,
          active: true
        })
        .execute();
      await trx
        .insertInto("employeeJob")
        .values({
          id,
          companyId,
          locationId: company.locationId,
          title: "Welder"
        })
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
      .values({ id: `${company.prefix}-team-${role}`, name: "Team", companyId })
      .execute();
    await trx
      .insertInto("membership")
      .values({ groupId: `${company.prefix}-team-${role}`, memberUserId: id })
      .execute();
    await trx
      .insertInto("invite")
      .values({
        code: `${company.prefix}-${role}`,
        email: `${id}@example.com`,
        companyId,
        role,
        createdBy: USER
      } as never)
      .execute();
  });
}

/** What the person holds in `f`'s company. */
async function held(company: Company, id: string) {
  const { db, companyId } = company;
  const inCompany = (
    table: "customerAccount" | "supplierAccount" | "employee" | "employeeJob"
  ) =>
    db
      .selectFrom(table)
      .selectAll()
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .execute();
  const [permissions, memberships, groups, grants, invites] = await Promise.all(
    [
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
    ]
  );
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
  test(`deactivating a ${role} takes what our company gave them and nothing of another's`, async ({
    client,
    companies,
    company,
    otherCompany
  }) => {
    const id = await member(companies, role);
    const bystander = `${id}-2`;
    await seed(company, async (trx) => {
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
        .values({
          userId: bystander,
          companyId: company.companyId,
          role
        })
        .execute();
      await trx
        .insertInto("membership")
        .values({
          groupId: `${company.prefix}-team-${role}`,
          memberUserId: bystander
        })
        .execute();
    });
    expect(await held(company, id)).toEqual({
      ...HELD[role],
      portalKeys: ["sales_view", "sales_update"]
    });

    const result = await deactivateUser(client, id, company.companyId, USER);

    expect(result.success).toBe(true);
    expect(await held(company, id)).toEqual(TAKEN[role]);
    expect(await held(otherCompany, id)).toEqual({
      ...HELD[role],
      portalKeys: ["sales_view"]
    });
    expect(
      await company.db
        .selectFrom("userToCompany")
        .innerJoin("membership", "memberUserId", "userId")
        .select("userId")
        .where("userId", "=", bystander)
        .execute()
    ).toEqual([{ userId: bystander }]);
  });
}

// A console PIN signs in as its person. Kept through deactivation, it would
// come back with a re-invite, however old or widely known it had become.
test("deactivating an employee removes their console PIN in our company only", async ({
  client,
  companies,
  company,
  otherCompany
}) => {
  const id = await member(companies, "employee");
  for (const f of [company, otherCompany]) {
    await setEmployeePin(f.db, {
      employeeId: id,
      companyId: f.companyId,
      pin: "4821",
      updatedBy: USER
    });
  }

  const result = await deactivateUser(client, id, company.companyId, USER);

  expect(result.success).toBe(true);
  expect({
    ours: await verifyEmployeePin(company.db, {
      employeeId: id,
      companyId: company.companyId,
      pin: "4821"
    }),
    other: await verifyEmployeePin(otherCompany.db, {
      employeeId: id,
      companyId: otherCompany.companyId,
      pin: "4821"
    })
  }).toEqual({
    ours: { hasPin: false, valid: false },
    other: { hasPin: true, valid: true }
  });
});

/** An API key `createdBy` made in `company`, its lookup cached. */
async function cachedKey(company: Company, createdBy: string) {
  const id = `${createdBy}-key-${company.companyId}`;
  await seed(company, (trx) =>
    trx
      .insertInto("apiKey")
      .values({
        id,
        companyId: company.companyId,
        name: id,
        keyHash: id,
        createdBy
      })
      .execute()
  );
  await redis.set(apiKeyCacheKey(id), "{}", "EX", 30);
  return {
    id,
    state: async () => ({
      rows: (
        await company.db
          .selectFrom("apiKey")
          .select("id")
          .where("id", "=", id)
          .execute()
      ).length,
      cached: await redis.exists(apiKeyCacheKey(id))
    })
  };
}

// A key authenticates as its creator with no membership check, so one that
// outlived the membership would keep the person's access open.
test("deactivating a person deletes the API keys they made in our company only, and they stop at once", async ({
  client,
  companies,
  company,
  otherCompany
}) => {
  const id = await member(companies, "employee");
  const ours = await cachedKey(company, id);
  const theirs = await cachedKey(otherCompany, id);
  const colleagues = await cachedKey(company, USER);

  const result = await deactivateUser(client, id, company.companyId, USER);

  expect(result.success).toBe(true);
  expect({
    ours: await ours.state(),
    theirs: await theirs.state(),
    colleagues: await colleagues.state()
  }).toEqual({
    ours: { rows: 0, cached: 0 },
    theirs: { rows: 1, cached: 1 },
    colleagues: { rows: 1, cached: 1 }
  });
});

// After the membership is gone a retry takes the "already deactivated" branch
// and never reaches the keys, which would keep working.
test("a person whose API keys cannot be deleted keeps their membership, so a retry runs it all again", async ({
  client,
  companies,
  company
}) => {
  const id = await member(companies, "employee");
  const key = await cachedKey(company, id);
  const before = await held(company, id);
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const request = new Request(input, init);
    return request.method === "DELETE" &&
      new URL(request.url).pathname === "/rest/v1/apiKey"
      ? Response.json({ message: "refused" }, { status: 500 })
      : network(input, init);
  }) satisfies typeof fetch);
  try {
    const refused = await deactivateUser(client, id, company.companyId, USER);
    expect(refused.success).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(await held(company, id)).toEqual(before);
  expect((await key.state()).rows).toBe(1);

  const retried = await deactivateUser(client, id, company.companyId, USER);

  expect(retried.success).toBe(true);
  expect(await key.state()).toEqual({ rows: 0, cached: 0 });
  expect((await held(company, id)).membership).toEqual([]);
});

// The create*Account rollbacks call these directly, not `deactivateUser`.
for (const [role, deactivate] of [
  ["employee", deactivateEmployee],
  ["customer", deactivateCustomer],
  ["supplier", deactivateSupplier]
] as const) {
  test(`rolling back a ${role} account takes their access and leaves their invite open`, async ({
    client,
    companies,
    company,
    otherCompany
  }) => {
    const id = await member(companies, role);
    const result = await deactivate(client, id, company.companyId);
    expect(result.success).toBe(true);
    expect(await held(company, id)).toEqual({
      ...TAKEN[role],
      openInvites: 1
    });
    expect(await held(otherCompany, id)).toEqual({
      ...HELD[role],
      portalKeys: ["sales_view"]
    });
  });
}

test("an invite already revoked keeps the moment it was revoked", async ({
  client,
  companies,
  company
}) => {
  const id = await member(companies, "employee");
  const invite = () =>
    company.db
      .selectFrom("invite")
      .select("revokedAt")
      .where("email", "=", `${id}@example.com`)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
  await company.db
    .updateTable("invite")
    .set({ revokedAt: "2026-01-02T00:00:00Z" })
    .where("email", "=", `${id}@example.com`)
    .where("companyId", "=", company.companyId)
    .execute();
  const before = await invite();
  await deactivateUser(client, id, company.companyId, USER);
  expect(await invite()).toEqual(before);
});

test("a person who never joined is deactivated by their own company's invite only", async ({
  client,
  companies,
  company
}) => {
  const id = await member(companies, "employee");
  await seed(company, (trx) =>
    trx.deleteFrom("userToCompany").where("userId", "=", id).execute()
  );
  await seed(company, (trx) =>
    trx
      .deleteFrom("invite")
      .where("email", "=", `${id}@example.com`)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const result = await deactivateUser(client, id, company.companyId, USER);

  // Another company's invite says nothing about ours.
  expect(result).toEqual({
    success: true,
    message: "User already deactivated"
  });
  expect(await held(company, id)).toMatchObject({
    grants: ["Inventory"],
    employee: [{ active: true }]
  });
});

test("a person of two companies with no invite is deactivated in the one that asks", async ({
  client,
  companies,
  company,
  otherCompany
}) => {
  const id = await member(companies, "employee");
  await company.db
    .deleteFrom("invite")
    .where("email", "=", `${id}@example.com`)
    .execute();

  const result = await deactivateUser(client, id, company.companyId, USER);

  expect(result.success).toBe(true);
  expect((await held(company, id)).membership).toEqual([]);
  expect((await held(otherCompany, id)).membership).toEqual(["employee"]);
});

// requirePermissions reads this cache before the database for an hour.
test("deactivating an employee clears their cached claims, in every company", async ({
  client,
  companies,
  company,
  otherCompany
}) => {
  const id = await member(companies, "employee");
  const bystander = `${id}-2`;
  for (const companyId of [company.companyId, otherCompany.companyId])
    await redis.hset(getPermissionCacheKey(id), companyId, "{}");
  await redis.hset(getPermissionCacheKey(bystander), company.companyId, "{}");

  const result = await deactivateEmployee(client, id, company.companyId);

  expect(result.success).toBe(true);
  expect(await redis.exists(getPermissionCacheKey(id))).toBe(0);
  expect(
    await redis.hget(getPermissionCacheKey(bystander), company.companyId)
  ).toBe("{}");
});
