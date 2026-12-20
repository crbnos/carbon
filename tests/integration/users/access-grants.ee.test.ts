// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The one grant write (`writeAccessGrants`) and
// the API key operations that reach it: what it refuses, and what a save
// clears.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { getPermissionCacheKey } from "@carbon/auth/users.server";
import { claimsFor, pagesOf } from "@carbon/database/access";
import {
  accessVersion,
  readGrants,
  replaceGrants
} from "@carbon/database/access-write";
import type { KyselyTx } from "@carbon/database/client";
import {
  adminRemovalRefusal,
  bulkEditPeople,
  saveEmployeeType,
  writeAccessGrants
} from "@carbon/ee/permissions.server";
import { redis } from "@carbon/kv";
import { insertCompany, insertMembers } from "@tests/helpers/company";
import { type Db, testId, withoutTriggers } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { createApiKey, updateApiKey } from "~/modules/settings/settings.server";

const prefix = testId();
const ids = {
  user: `${prefix}-user`,
  mover: `${prefix}-mover`,
  adminA: `${prefix}-admin-a`,
  adminB: `${prefix}-admin-b`,
  self: `${prefix}-self`,
  ours: `${prefix}-ours`,
  ourGroup: `${prefix}-our-group`,
  theirs: `${prefix}-theirs`,
  theirGroup: `${prefix}-their-group`,
  ourType: `${prefix}-our-type`,
  otherType: `${prefix}-other-type`,
  adminType: `${prefix}-admin-type`,
  selfType: `${prefix}-self-type`,
  theirType: `${prefix}-their-type`,
  ourKey: `${prefix}-our-key`,
  theirKey: `${prefix}-their-key`
};

let db: Db;

const all = (companyId: string) => ({
  view: [companyId],
  create: [companyId],
  update: [companyId],
  delete: [companyId]
});

/** A user of our company holding every Settings page at Full, and nothing else. */
const settingsEditor = () =>
  createServiceContext({
    actor: {
      type: "user",
      role: "employee",
      userId: ids.user,
      permissions: Object.fromEntries(
        pagesOf("settings").map((page) => [page, all(ids.ours)])
      )
    },
    company: { id: ids.ours, groupId: ids.ourGroup },
    // An enterprise company skips the plan check; nothing else reads these.
    caller: {} as never,
    system: () => ({}) as never,
    pg: () => db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

const keyGrants = (keyId: string) =>
  db
    .selectFrom("permission")
    .select(["module", "page", "level"])
    .where("apiKeyId", "=", keyId)
    .where("companyId", "=", ids.ours)
    .execute();

const keysNamed = (name: string) =>
  db
    .selectFrom("apiKey")
    .select("id")
    .where("companyId", "=", ids.ours)
    .where("name", "=", name)
    .execute();

test.beforeAll(async ({ db: connection }) => {
  db = connection;
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values(
        [ids.user, ids.mover].map((id) => ({
          id,
          email: `${id}@carbon.ms`,
          firstName: "Grants",
          lastName: "Test"
        }))
      )
      .execute();
    for (const [companyId, groupId] of [
      [ids.ours, ids.ourGroup],
      [ids.theirs, ids.theirGroup]
    ] as const) {
      await insertCompany(trx, { prefix: companyId, companyId, groupId });
    }
    await trx
      .insertInto("employeeType")
      .values([
        { id: ids.ourType, name: prefix, companyId: ids.ours },
        { id: ids.otherType, name: `${prefix}-other`, companyId: ids.ours },
        {
          id: ids.adminType,
          name: `${prefix}-admin`,
          companyId: ids.ours,
          systemType: "Admin"
        },
        { id: ids.selfType, name: `${prefix}-self`, companyId: ids.ours },
        { id: ids.theirType, name: prefix, companyId: ids.theirs }
      ])
      .execute();
    await trx
      .insertInto("employee")
      .values(
        [ids.user, ids.mover].map((id) => ({
          id,
          companyId: ids.ours,
          employeeTypeId: ids.ourType,
          active: true
        }))
      )
      .execute();
    // Active members, as the last-admin lock counts them.
    await insertMembers(trx, ids.ours, [
      { id: ids.adminA, employeeTypeId: ids.adminType },
      { id: ids.adminB, employeeTypeId: ids.ourType },
      { id: ids.self, employeeTypeId: ids.selfType }
    ]);
    await trx
      .insertInto("apiKey")
      .values(
        [
          [ids.ourKey, ids.ours],
          [ids.theirKey, ids.theirs]
        ].map(([id, companyId]) => ({
          id: id!,
          companyId: companyId!,
          name: id!,
          keyHash: id!,
          createdBy: ids.user
        }))
      )
      .execute();
  });
});

describe("writeAccessGrants", () => {
  const write = (args: Partial<Parameters<typeof writeAccessGrants>[1]>) =>
    writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { apiKeyId: ids.ourKey },
      change: { set: [] },
      actor: settingsEditor().actor,
      actorId: ids.user,
      ...args
    });

  test("refuses another company's key, role or person", async () => {
    for (const subject of [
      { apiKeyId: ids.theirKey },
      { employeeTypeId: ids.theirType },
      { userId: `${prefix}-nobody` }
    ]) {
      const { error } = await write({
        subject,
        change: { set: [{ module: "Sales", page: null, level: "View" }] }
      });
      expect(error?.category).toBe("notFound");
    }
    const theirs = await db
      .selectFrom("permission")
      .select("id")
      .where("companyId", "=", ids.ours)
      .where((eb) =>
        eb.or([
          eb("apiKeyId", "=", ids.theirKey),
          eb("employeeTypeId", "=", ids.theirType)
        ])
      )
      .execute();
    expect(theirs).toEqual([]);
  });

  test("refuses Workflows on a key", async () => {
    const { error } = await write({
      change: { set: [{ module: "Workflows", page: null, level: "View" }] }
    });
    expect(error?.category).toBe("validation");
    expect(await keyGrants(ids.ourKey)).toEqual([]);
  });

  test("refuses a key above its writer and keeps what it had", async () => {
    expect(
      (
        await write({
          change: { set: [{ module: "Sales", page: null, level: "View" }] },
          actor: { type: "system", onBehalfOf: ids.user }
        })
      ).error
    ).toBeNull();

    const { error } = await write({
      change: {
        set: [{ module: "Users", page: "users.accounts", level: "Full" }]
      }
    });
    expect(error?.category).toBe("forbidden");
    expect(await keyGrants(ids.ourKey)).toEqual([
      { module: "Sales", page: null, level: "View" }
    ]);
  });
});

// The cap a key has, for a role and a person too: an Accounts or Employee
// Types editor gives no one access they do not hold themselves.
test.for(["role", "person"] as const)(
  "refuses a %s above its writer and keeps what it had",
  async (type) => {
    const subject =
      type === "role"
        ? { employeeTypeId: ids.otherType }
        : { userId: ids.mover };
    const before = await readGrants(db, ids.ours, subject);

    const { error } = await writeAccessGrants(db, {
      companyId: ids.ours,
      subject,
      change: {
        set: [{ module: "Accounting", page: null, level: "Full" }]
      },
      actor: settingsEditor().actor,
      actorId: ids.user
    });

    expect(error).toMatchObject({
      category: "forbidden",
      message: expect.stringMatching(/cannot have more access than you/)
    });
    expect(await readGrants(db, ids.ours, subject)).toEqual(before);
  }
);

describe("createApiKey", () => {
  test("refuses a key with more access than its creator, and creates none", async () => {
    const name = `${prefix}-users-full`;
    const result = await createApiKey(settingsEditor(), {
      name,
      grants: [{ module: "Users", page: "users.accounts", level: "Full" }]
    });
    expect(result).toBeRefused({ category: "forbidden" });
    expect(await keysNamed(name)).toEqual([]);
  });

  test("creates a key within its creator's access", async () => {
    const name = `${prefix}-settings-full`;
    const result = await createApiKey(settingsEditor(), {
      name,
      grants: [{ module: "Settings", page: null, level: "Full" }]
    });
    expect(result).toBeOk();
    expect(await keysNamed(name)).toHaveLength(1);
  });
});

// An editor open before someone else's save would otherwise put back what it showed.
describe("updateApiKey", () => {
  test("refuses a save over a newer change, keeping it, and saves with the current version", async () => {
    const name = `${prefix}-versioned`;
    const settings = (level: "View" | "Edit" | "Full") => [
      { module: "Settings" as const, page: null, level }
    ];
    expect(
      await createApiKey(settingsEditor(), { name, grants: settings("View") })
    ).toBeOk();
    const { id } = await db
      .selectFrom("apiKey")
      .select("id")
      .where("companyId", "=", ids.ours)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
    const opened = accessVersion(
      await readGrants(db, ids.ours, { apiKeyId: id }),
      null
    );

    expect(
      await updateApiKey(settingsEditor(), {
        id,
        name,
        grants: settings("Edit"),
        expectedVersion: opened
      })
    ).toBeOk({ id });
    expect(
      await updateApiKey(settingsEditor(), {
        id,
        name,
        grants: settings("Full"),
        expectedVersion: opened
      })
    ).toBeRefused({ category: "conflict" });
    expect(await keyGrants(id)).toEqual(settings("Edit"));
  });
});

describe("a role save", () => {
  test("clears the claims of every member of the role", async () => {
    const cached = getPermissionCacheKey(ids.user);
    await redis.set(cached, "{}");
    expect(await redis.get(cached)).toBe("{}");

    const { error } = await writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { employeeTypeId: ids.ourType },
      change: { set: [{ module: "Sales", page: null, level: "View" }] },
      actorId: ids.user
    });
    expect(error).toBeNull();
    expect(await redis.get(cached)).toBeNull();
  });
});

// Converting a console operator: the user row and the type move commit or
// roll back together.
describe("a type move that keeps the grants", () => {
  const renameMover = (lastName: string) => (tx: KyselyTx) =>
    tx
      .updateTable("user")
      .set({ lastName })
      .where("id", "=", ids.mover)
      .execute();
  const move = (employeeType: string, lastName = "Moved") =>
    writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { userId: ids.mover },
      change: { keep: true },
      employeeType,
      subjectRow: renameMover(lastName),
      actorId: ids.user
    });
  const mover = () =>
    db
      .selectFrom("employee")
      .innerJoin("user", "user.id", "employee.id")
      .select(["employee.employeeTypeId", "user.lastName"])
      .where("employee.id", "=", ids.mover)
      .where("employee.companyId", "=", ids.ours)
      .executeTakeFirstOrThrow();
  const moverGrants = () =>
    db
      .selectFrom("permission")
      .select(["module", "page", "level"])
      .where("userId", "=", ids.mover)
      .where("companyId", "=", ids.ours)
      .execute();

  test("moves the person and writes their row, keeping their own grants", async () => {
    const own = await writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { userId: ids.mover },
      change: { set: [{ module: "Sales", page: null, level: "View" }] },
      actorId: ids.user
    });
    expect(own.error).toBeNull();

    expect((await move(ids.otherType)).error).toBeNull();
    expect(await mover()).toEqual({
      employeeTypeId: ids.otherType,
      lastName: "Moved"
    });
    expect(await moverGrants()).toEqual([
      { module: "Sales", page: null, level: "View" }
    ]);
  });

  test("refuses a move to another company's type and rolls the person's row back", async () => {
    const before = await mover();
    const { error } = await move(ids.theirType, "Never");
    expect(error?.category).toBe("notFound");
    expect(await mover()).toEqual(before);
  });

  test("refuses keeping the grants with no type to move to", async () => {
    for (const args of [
      { subject: { userId: ids.mover } },
      { subject: { employeeTypeId: ids.ourType }, employeeType: ids.otherType }
    ]) {
      const { error } = await writeAccessGrants(db, {
        companyId: ids.ours,
        change: { keep: true },
        actorId: ids.user,
        ...args
      });
      expect(error?.category).toBe("validation");
    }
  });

  test("clears the person's claims after a move, and leaves them after a refused one", async () => {
    const cached = getPermissionCacheKey(ids.mover);
    await redis.set(cached, "{}");
    expect((await move(ids.theirType)).error?.category).toBe("notFound");
    expect(await redis.get(cached)).toBe("{}");

    expect((await move(ids.ourType)).error).toBeNull();
    expect(await redis.get(cached)).toBeNull();
  });
});

// Accounts Edit alone must not make or unmake an Admin.
describe("a move onto or off the Admin type", () => {
  const writer = {
    type: "user",
    role: "employee",
    userId: ids.user,
    permissions: {}
  } as const;
  const moveAs = (
    actor: Parameters<typeof writeAccessGrants>[1]["actor"],
    employeeType: string
  ) =>
    writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { userId: ids.mover },
      change: { keep: true },
      employeeType,
      actor,
      actorId: ids.user
    });
  const typeOf = async (id: string) =>
    (
      await db
        .selectFrom("employee")
        .select("employeeTypeId")
        .where("id", "=", id)
        .where("companyId", "=", ids.ours)
        .executeTakeFirstOrThrow()
    ).employeeTypeId;
  const setWriterType = (employeeTypeId: string) =>
    db
      .updateTable("employee")
      .set({ employeeTypeId })
      .where("id", "=", ids.user)
      .where("companyId", "=", ids.ours)
      .execute();

  test("lets only an Admin or the system move a person onto or off it", async () => {
    const before = await typeOf(ids.mover);
    for (const actor of [
      writer,
      { type: "apiKey", createdBy: ids.user, permissions: {} } as const,
      undefined
    ]) {
      expect((await moveAs(actor, ids.adminType)).error?.category).toBe(
        "forbidden"
      );
    }
    expect(await typeOf(ids.mover)).toBe(before);

    await setWriterType(ids.adminType);
    try {
      expect((await moveAs(writer, ids.adminType)).error).toBeNull();
      expect(await typeOf(ids.mover)).toBe(ids.adminType);
    } finally {
      await setWriterType(ids.ourType);
    }

    expect((await moveAs(writer, ids.ourType)).error?.category).toBe(
      "forbidden"
    );
    expect(await typeOf(ids.mover)).toBe(ids.adminType);
    expect(
      (await moveAs({ type: "system", onBehalfOf: ids.user }, ids.ourType))
        .error
    ).toBeNull();
    expect(await typeOf(ids.mover)).toBe(ids.ourType);
  });

  test("lets only an Admin or the system remove an Admin", async () => {
    const setMoverType = (employeeTypeId: string) =>
      db
        .updateTable("employee")
        .set({ employeeTypeId })
        .where("id", "=", ids.mover)
        .where("companyId", "=", ids.ours)
        .execute();
    const remove = (
      actor: Parameters<typeof adminRemovalRefusal>[1]["actor"]
    ) =>
      adminRemovalRefusal(db, {
        companyId: ids.ours,
        actor,
        userIds: [ids.mover]
      });
    await setMoverType(ids.adminType);
    try {
      expect((await remove(writer))?.category).toBe("forbidden");
      expect(await remove({ type: "system", onBehalfOf: ids.user })).toBeNull();
      await setWriterType(ids.adminType);
      try {
        expect(await remove(writer)).toBeNull();
      } finally {
        await setWriterType(ids.ourType);
      }
    } finally {
      await setMoverType(ids.ourType);
    }
    // Removing someone who is not an Admin needs no Admin.
    expect(await remove(writer)).toBeNull();
  });
});

// A bulk edit merges what it reads; a save that commits before that read must
// survive the merge, not be written over by a stale copy.
describe("a bulk edit beside a single-person save", () => {
  const moverGrants = () =>
    db
      .selectFrom("permission")
      .select(["module", "page", "level"])
      .where("userId", "=", ids.mover)
      .where("companyId", "=", ids.ours)
      .execute();

  test("keeps a save that commits while the bulk edit waits on the person", async ({
    connect
  }) => {
    await db
      .insertInto("userToCompany")
      .values({ userId: ids.user, companyId: ids.ours, role: "employee" })
      .execute();
    const actor = await writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { userId: ids.user },
      change: {
        set: [{ module: "Users", page: "users.accounts", level: "Edit" }]
      },
      actorId: ids.user
    });
    expect(actor.error).toBeNull();
    const { rows } = await sql<{ claims: unknown }>`
      SELECT get_claims(${ids.user}, ${ids.ours}) AS claims
    `.execute(db);

    const holder = await connect();
    const bulkDb = await connect();
    let bulk: ReturnType<typeof bulkEditPeople> | undefined;
    try {
      const [holderPid, bulkPid] = await Promise.all([
        backendPid(holder),
        backendPid(bulkDb)
      ]);
      let finished = false;
      await holder.transaction().execute(async (trx) => {
        await trx
          .selectFrom("employee")
          .select("id")
          .where("id", "=", ids.mover)
          .where("companyId", "=", ids.ours)
          .forUpdate()
          .execute();
        // The table job's "Edit permissions" step, as the actor's claims give them.
        bulk = bulkEditPeople(bulkDb, {
          companyId: ids.ours,
          userIds: [ids.mover],
          grants: [{ module: "Purchasing", page: null, level: "View" }],
          addOnly: false,
          actorId: ids.user,
          actorClaims: claimsFor(rows[0]?.claims, ids.ours)
        }).finally(() => {
          finished = true;
        });
        await waitUntilBlocked(db, holderPid, bulkPid, () => finished);
        // The single-person save, as `writeAccessGrants` writes it under the lock.
        await replaceGrants(trx, {
          companyId: ids.ours,
          subject: { userId: ids.mover },
          grants: [{ module: "Sales", page: "sales.quotes", level: "Full" }],
          userId: ids.user
        });
      });
      expect(await bulk).toEqual([
        { userId: ids.mover, error: null, changed: true }
      ]);
      expect(await moverGrants()).toEqual(
        expect.arrayContaining([
          { module: "Sales", page: "sales.quotes", level: "Full" },
          {
            module: "Purchasing",
            page: "purchasing.purchaseOrders",
            level: "View"
          }
        ])
      );
    } finally {
      await Promise.allSettled([bulk]);
    }
  });

  // A page level equal to the role's stores nothing, so the later person must merge against the saved role.
  test("merges each person against the role as it is when their turn comes", async ({
    connect
  }) => {
    const role = `${prefix}-bulk-role`;
    const [first, second] = [`${prefix}-bulk-a`, `${prefix}-bulk-b`];
    const quotes = {
      module: "Sales",
      page: "sales.quotes",
      level: "View"
    } as const;
    await withoutTriggers(db, async (trx) => {
      await trx
        .insertInto("employeeType")
        .values({ id: role, name: role, companyId: ids.ours })
        .execute();
      await insertMembers(
        trx,
        ids.ours,
        [first, second].map((id) => ({ id, employeeTypeId: role }))
      );
    });
    const ownGrants = (userId: string) =>
      db
        .selectFrom("permission")
        .select(["module", "page", "level"])
        .where("userId", "=", userId)
        .where("companyId", "=", ids.ours)
        .execute();

    const holder = await connect();
    const bulkDb = await connect();
    let bulk: ReturnType<typeof bulkEditPeople> | undefined;
    try {
      const [holderPid, bulkPid] = await Promise.all([
        backendPid(holder),
        backendPid(bulkDb)
      ]);
      let finished = false;
      await holder.transaction().execute(async (trx) => {
        await trx
          .selectFrom("employee")
          .select("id")
          .where("id", "=", second)
          .where("companyId", "=", ids.ours)
          .forUpdate()
          .execute();
        bulk = bulkEditPeople(bulkDb, {
          companyId: ids.ours,
          userIds: [first, second],
          grants: [quotes],
          addOnly: false,
          actorId: ids.user,
          actorClaims: {
            role: "employee",
            permissions: { "users.accounts": all(ids.ours) }
          }
        }).finally(() => {
          finished = true;
        });
        // The first person is written; the second waits.
        await waitUntilBlocked(db, holderPid, bulkPid, () => finished);
        const saved = await writeAccessGrants(db, {
          companyId: ids.ours,
          subject: { employeeTypeId: role },
          change: { set: [quotes] },
          actorId: ids.user
        });
        expect(saved.error).toBeNull();
      });
      expect(await bulk).toEqual([
        { userId: first, error: null, changed: true },
        { userId: second, error: null, changed: false }
      ]);
      expect(await ownGrants(first)).toEqual([quotes]);
      expect(await ownGrants(second)).toEqual([]);
    } finally {
      await Promise.allSettled([bulk]);
    }
  });
});

describe("the guards inside a grant write", () => {
  const system = { type: "system", onBehalfOf: ids.user } as const;
  const asSelf = {
    type: "user",
    role: "employee",
    userId: ids.self,
    permissions: {}
  } as const;
  const write = (args: Partial<Parameters<typeof writeAccessGrants>[1]>) =>
    writeAccessGrants(db, {
      companyId: ids.ours,
      subject: { userId: ids.self },
      change: { set: [] },
      actorId: ids.user,
      ...args
    });
  const grantsOf = (subject: Parameters<typeof readGrants>[2]) =>
    db
      .selectFrom("permission")
      .select(["module", "page", "level"])
      .where("companyId", "=", ids.ours)
      .where((eb) =>
        "userId" in subject
          ? eb("userId", "=", subject.userId)
          : "employeeTypeId" in subject
            ? eb("employeeTypeId", "=", subject.employeeTypeId)
            : eb("apiKeyId", "=", subject.apiKeyId)
      )
      .orderBy("module")
      .orderBy("page")
      .execute();
  const typeOf = async (id: string) =>
    (
      await db
        .selectFrom("employee")
        .select("employeeTypeId")
        .where("id", "=", id)
        .where("companyId", "=", ids.ours)
        .executeTakeFirstOrThrow()
    ).employeeTypeId;
  const setType = (id: string, employeeTypeId: string) =>
    db
      .updateTable("employee")
      .set({ employeeTypeId })
      .where("id", "=", id)
      .where("companyId", "=", ids.ours)
      .execute();

  test("refuses a change or a rename of the Admin role", async () => {
    const admin = { employeeTypeId: ids.adminType };
    expect(
      (
        await write({
          subject: admin,
          change: { set: [{ module: "Sales", page: null, level: "View" }] },
          actor: system
        })
      ).error?.category
    ).toBe("forbidden");
    expect(
      (
        await write({
          subject: admin,
          change: { remove: { module: "Sales", page: null } },
          actor: system
        })
      ).error?.category
    ).toBe("forbidden");

    const renamed = await saveEmployeeType(db, {
      companyId: ids.ours,
      employeeType: { id: ids.adminType, name: `${prefix}-renamed` },
      grants: [],
      actor: system,
      actorId: ids.user
    });
    expect(renamed.error?.category).toBe("forbidden");
    expect(
      await db
        .selectFrom("employeeType")
        .select("name")
        .where("id", "=", ids.adminType)
        .where("companyId", "=", ids.ours)
        .executeTakeFirstOrThrow()
    ).toEqual({ name: `${prefix}-admin` });
    expect(await grantsOf(admin)).toEqual([]);
  });

  test("refuses moving the last active Admin off the Admin role, and allows it with a second", async () => {
    const moveOff = () =>
      write({
        subject: { userId: ids.adminA },
        change: { keep: true },
        employeeType: ids.ourType,
        actor: system
      });
    // The mover may sit on the Admin role from another case; they have no membership, so they never count.
    const { error } = await moveOff();
    expect(error?.category).toBe("forbidden");
    expect(await typeOf(ids.adminA)).toBe(ids.adminType);

    await setType(ids.adminB, ids.adminType);
    try {
      expect((await moveOff()).error).toBeNull();
      expect(await typeOf(ids.adminA)).toBe(ids.ourType);
    } finally {
      await setType(ids.adminA, ids.adminType);
      await setType(ids.adminB, ids.ourType);
    }
  });

  test("refuses a user taking away their own Edit on Accounts, directly or through their role", async () => {
    const own = [
      { module: "Users", page: "users.accounts", level: "Edit" }
    ] as const;
    expect((await write({ change: { set: own } })).error).toBeNull();

    const lowered = await write({
      change: {
        set: [{ module: "Users", page: "users.accounts", level: "View" }]
      },
      actor: asSelf
    });
    expect(lowered.error?.category).toBe("forbidden");
    expect(await grantsOf({ userId: ids.self })).toEqual([
      { module: "Users", page: "users.accounts", level: "Edit" }
    ]);
    // A change that keeps their Edit passes (one that raises nothing: a
    // writer gives no one, themselves included, more than they hold).
    expect(
      (
        await write({
          change: {
            set: [...own, { module: "Sales", page: null, level: "None" }]
          },
          actor: asSelf
        })
      ).error
    ).toBeNull();

    // Their own setting gone, the role is what gives them Accounts.
    expect((await write({ change: { set: [] } })).error).toBeNull();
    const role = { employeeTypeId: ids.selfType };
    expect(
      (await write({ subject: role, change: { set: own } })).error
    ).toBeNull();
    const roleLowered = await write({
      subject: role,
      change: {
        set: [{ module: "Users", page: "users.accounts", level: "View" }]
      },
      actor: asSelf
    });
    expect(roleLowered.error?.category).toBe("forbidden");
    expect(await grantsOf(role)).toEqual([
      { module: "Users", page: "users.accounts", level: "Edit" }
    ]);
  });

  test("refuses a stale version as a conflict and writes the current one", async () => {
    const role = { employeeTypeId: ids.otherType };
    expect(
      (
        await write({
          subject: role,
          change: { set: [{ module: "Sales", page: null, level: "View" }] }
        })
      ).error
    ).toBeNull();
    const current = accessVersion(
      await readGrants(db, ids.ours, role),
      `${prefix}-other`
    );

    const stale = await write({
      subject: role,
      change: { set: [{ module: "Sales", page: null, level: "Edit" }] },
      expectedVersion: accessVersion([], `${prefix}-other`)
    });
    expect(stale.error?.category).toBe("conflict");
    expect(await grantsOf(role)).toEqual([
      { module: "Sales", page: null, level: "View" }
    ]);

    const fresh = await write({
      subject: role,
      change: { set: [{ module: "Sales", page: null, level: "Edit" }] },
      expectedVersion: current
    });
    expect(fresh.error).toBeNull();
    expect(await grantsOf(role)).toEqual([
      { module: "Sales", page: null, level: "Edit" }
    ]);
  });
});
