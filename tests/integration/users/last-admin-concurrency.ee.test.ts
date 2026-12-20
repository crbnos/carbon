// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A move off Admin and a deactivation each lock every Admin row before the person's own,
// so two racing on a company with two Admins leave one, never none.
import { deactivateEmployee, deactivateUser } from "@carbon/auth/users.server";
import { LAST_ADMIN_MESSAGE } from "@carbon/database/access-write";
import { writeAccessGrants } from "@carbon/ee/permissions.server";
import { insertCompany, insertMembers } from "@tests/helpers/company";
import { type Db, testId, withoutTriggers } from "@tests/helpers/database";
import { raceBehindRowLock } from "@tests/helpers/row-lock-race";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { deactivateUsers } from "~/modules/users/users.server";

type Outcome = { committed: boolean; message: string | null };
type Ids = Awaited<ReturnType<typeof twoAdmins>>;

/** A company with two active Admins (`a` sorts first) and a role to move them to. */
async function twoAdmins(db: Db) {
  const prefix = testId();
  const ids = {
    company: `${prefix}-company`,
    group: `${prefix}-group`,
    adminType: `${prefix}-admin-type`,
    otherType: `${prefix}-other-type`,
    a: `${prefix}-a`,
    b: `${prefix}-b`
  };
  await withoutTriggers(db, async (trx) => {
    await insertCompany(trx, {
      prefix,
      companyId: ids.company,
      groupId: ids.group
    });
    await trx
      .insertInto("employeeType")
      .values([
        {
          id: ids.adminType,
          name: `${prefix}-admin`,
          companyId: ids.company,
          systemType: "Admin"
        },
        { id: ids.otherType, name: prefix, companyId: ids.company }
      ])
      .execute();
    await insertMembers(
      trx,
      ids.company,
      [ids.a, ids.b].map((id) => ({ id, employeeTypeId: ids.adminType }))
    );
  });
  return ids;
}

/** The ids of the company's active Admins, as the last-admin lock counts them. */
async function activeAdmins(db: Db, ids: Ids) {
  const rows = await db
    .selectFrom("employee")
    .innerJoin("userToCompany", (join) =>
      join
        .onRef("userToCompany.userId", "=", "employee.id")
        .onRef("userToCompany.companyId", "=", "employee.companyId")
    )
    .select("employee.id")
    .where("employee.companyId", "=", ids.company)
    .where("employee.employeeTypeId", "=", ids.adminType)
    .where("employee.active", "=", true)
    .execute();
  return rows.map((row) => row.id);
}

const moveOffAdmin = async (
  db: Db,
  ids: Ids,
  userId: string
): Promise<Outcome> => {
  const result = await writeAccessGrants(db, {
    companyId: ids.company,
    subject: { userId },
    change: { keep: true },
    employeeType: ids.otherType,
    actor: { type: "system", onBehalfOf: ids.a },
    actorId: ids.a
  });
  return {
    committed: result.error === null,
    message: result.error?.message ?? null
  };
};

const deactivate = async (
  db: Db,
  ids: Ids,
  userId: string
): Promise<Outcome> => {
  const result = await deactivateEmployee(db, {
    userId,
    companyId: ids.company,
    actorId: ids.a
  });
  return {
    committed: result.isOk(),
    message: result.isErr() ? result.error.message : null
  };
};

const refused = { committed: false, message: LAST_ADMIN_MESSAGE };

describe("the last active Admin", () => {
  test("survives two moves off Admin at once", async ({ db, connect }) => {
    const ids = await twoAdmins(db);

    const outcomes = await raceBehindRowLock(
      connect,
      { table: "employee", id: ids.a },
      [
        (first) => moveOffAdmin(first, ids, ids.a),
        (second) => moveOffAdmin(second, ids, ids.b)
      ]
    );

    expect(outcomes).toEqual(
      expect.arrayContaining([{ committed: true, message: null }, refused])
    );
    expect(await activeAdmins(db, ids)).toHaveLength(1);
  });

  // The move of `a` waits on held `b`; only the deactivation's own Admin lock makes it
  // wait for that move and see `b` as the last Admin.
  test("survives a deactivation that starts while a move off Admin waits", async ({
    db,
    connect
  }) => {
    const ids = await twoAdmins(db);

    const outcomes = await raceBehindRowLock(
      connect,
      { table: "employee", id: ids.b },
      [
        (mover) => moveOffAdmin(mover, ids, ids.a),
        (deactivator) => deactivate(deactivator, ids, ids.b)
      ]
    );

    expect(outcomes).toEqual([{ committed: true, message: null }, refused]);
    expect(await activeAdmins(db, ids)).toEqual([ids.b]);
  });

  test("refuses to deactivate the only active Admin, who stays a member", async ({
    db,
    client
  }) => {
    const ids = await twoAdmins(db);
    expect(await deactivate(db, ids, ids.b)).toEqual({
      committed: true,
      message: null
    });

    const result = await deactivateUser(db, {
      userId: ids.a,
      companyId: ids.company,
      actorId: ids.a
    });

    expect(result).toBeRefused({
      category: "forbidden",
      message: LAST_ADMIN_MESSAGE
    });
    expect(await activeAdmins(db, ids)).toEqual([ids.a]);

    // The service function reports it as a refusal, never a server error.
    const ctx = operationContext(
      { db, companyId: ids.company, groupId: ids.group },
      client,
      ids.b
    );
    expect(await deactivateUsers(ctx, { userIds: [ids.a] })).toBeRefused({
      category: "forbidden",
      message: LAST_ADMIN_MESSAGE
    });
    expect(await activeAdmins(db, ids)).toEqual([ids.a]);
  });
});
