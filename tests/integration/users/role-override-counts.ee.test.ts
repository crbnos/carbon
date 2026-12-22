// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The bulk "Reset all to role" job reads the actor's claims as the actor, so this file
// gets real tokens from the vitest config (`AS_A_USER`).
import { replaceGrants } from "@carbon/database/access-write";
import { MOVED_OFF_TYPE_MESSAGE } from "@packages/ee/src/access-write-guards.server";
import { insertCompany, insertMembers } from "@tests/helpers/company";
import { type Db, testId, withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import {
  readRoleOverrideCounts,
  readRoleOverrideIds,
  readRoleOverridePeople
} from "~/modules/users/users.service";
import { tableJobHandlers } from "~/utils/table-jobs.server";

/** A role with four members: a and b have their own settings, c has none,
 *  gone has them but is deactivated; moved has them but moved to another role.
 *  The actor manages accounts through a role of their own. */
async function roleWithOverrides(db: Db) {
  const prefix = testId();
  const ids = {
    prefix,
    company: `${prefix}-company`,
    group: `${prefix}-group`,
    role: `${prefix}-role`,
    other: `${prefix}-other`,
    manager: `${prefix}-manager`,
    // A user id is a uuid: the actor's token carries it as `auth.uid()`.
    actor: crypto.randomUUID(),
    a: crypto.randomUUID(),
    b: crypto.randomUUID(),
    c: crypto.randomUUID(),
    gone: crypto.randomUUID(),
    moved: crypto.randomUUID()
  };
  const typeOf = (id: string) =>
    id === ids.actor ? ids.manager : id === ids.moved ? ids.other : ids.role;
  const everyone = [ids.actor, ids.a, ids.b, ids.c, ids.gone, ids.moved];
  await withoutTriggers(db, async (trx) => {
    await insertCompany(trx, {
      prefix,
      companyId: ids.company,
      groupId: ids.group
    });
    await trx
      .insertInto("employeeType")
      .values(
        [ids.role, ids.other, ids.manager].map((id) => ({
          id,
          name: id,
          companyId: ids.company
        }))
      )
      .execute();
    await insertMembers(
      trx,
      ids.company,
      everyone.map((id, i) => ({
        id,
        // The email names the run, by which its teardown finds a uuid user.
        email: `${prefix}-${i}@carbon.ms`,
        firstName: "Override",
        lastName: String(i),
        employeeTypeId: typeOf(id),
        active: id !== ids.gone
      }))
    );
    await replaceGrants(trx, {
      companyId: ids.company,
      subject: { employeeTypeId: ids.manager },
      grants: [{ module: "Users", page: "users.accounts", level: "Edit" }],
      userId: ids.actor
    });
    for (const userId of [ids.a, ids.b, ids.gone, ids.moved]) {
      await replaceGrants(trx, {
        companyId: ids.company,
        subject: { userId },
        grants: [{ module: "Sales", page: null, level: "Edit" }],
        userId: ids.actor
      });
    }
  });
  return ids;
}

const ownSettings = (db: Db, companyId: string) =>
  db
    .selectFrom("permission")
    .select("userId")
    .where("companyId", "=", companyId)
    .where("userId", "is not", null)
    .orderBy("userId")
    .execute();

test("counts the active members with their own settings, and resets them to the role", async ({
  db
}) => {
  const ids = await roleWithOverrides(db);

  expect(await readRoleOverrideCounts(db, ids.company)).toEqual({
    [ids.role]: 2,
    [ids.other]: 1
  });
  // The role editor reads its own role's count only.
  expect(await readRoleOverrideCounts(db, ids.company, ids.role)).toEqual({
    [ids.role]: 2
  });
  expect(
    await readRoleOverrideCounts(db, ids.company, `${ids.prefix}-none`)
  ).toEqual({});
  expect(
    (await readRoleOverridePeople(db, ids.company, ids.role)).map(
      (person) => person.userId
    )
  ).toEqual([ids.a, ids.b]);
  expect(await readRoleOverrideIds(db, ids.company, ids.role)).toEqual(
    [ids.a, ids.b].sort()
  );

  // `moved` was on the role when the reset was decided: the write sees the move under its lock.
  const result = await tableJobHandlers.runBulkAction(
    { key: "users.resetToRole", params: { employeeTypeId: ids.role } },
    [ids.a, ids.b, ids.c, ids.moved],
    { companyId: ids.company, userId: ids.actor }
  );
  expect(result).toEqual({
    done: 2,
    skipped: 2,
    failed: 0,
    problems: [`Override 5: ${MOVED_OFF_TYPE_MESSAGE}`],
    problemCount: 1
  });
  expect(await readRoleOverrideCounts(db, ids.company)).toEqual({
    [ids.other]: 1
  });
  expect(await ownSettings(db, ids.company)).toEqual(
    [ids.gone, ids.moved].sort().map((userId) => ({ userId }))
  );
});

// The notification of a bulk run lists its counts and names whom it refused; a person who
// would take away their own Edit on Accounts is one of them.
test("a bulk edit that lowers the actor's own Accounts access skips the actor with the reason and edits the others", async ({
  db
}) => {
  const ids = await roleWithOverrides(db);

  const result = await tableJobHandlers.runBulkAction(
    {
      key: "users.permissions",
      params: {
        grants: [{ module: "Users", page: "users.accounts", level: "View" }],
        addOnly: false
      }
    },
    [ids.a, ids.b, ids.actor],
    { companyId: ids.company, userId: ids.actor }
  );
  expect(result).toEqual({
    done: 2,
    skipped: 1,
    failed: 0,
    problems: [
      "Override 0: This change removes your own access to manage users."
    ],
    problemCount: 1
  });
  expect(
    await db
      .selectFrom("permission")
      .select("userId")
      .where("companyId", "=", ids.company)
      .where("page", "=", "users.accounts")
      .where("userId", "is not", null)
      .orderBy("userId")
      .execute()
  ).toEqual([ids.a, ids.b].sort().map((userId) => ({ userId })));
});

// Each step re-reads the actor's claims, so one who lost Accounts Edit mid-run resets no one after.
test("a reset by an actor without Accounts Edit resets no one", async ({
  db
}) => {
  const ids = await roleWithOverrides(db);
  await db
    .deleteFrom("permission")
    .where("companyId", "=", ids.company)
    .where("employeeTypeId", "=", ids.manager)
    .execute();

  const result = await tableJobHandlers.runBulkAction(
    { key: "users.resetToRole", params: { employeeTypeId: ids.role } },
    [ids.a],
    { companyId: ids.company, userId: ids.actor }
  );
  expect(result).toEqual({
    done: 0,
    skipped: 1,
    failed: 0,
    problems: ["Override 1: You do not have permission to update permissions"],
    problemCount: 1
  });
  expect(await readRoleOverrideCounts(db, ids.company, ids.role)).toEqual({
    [ids.role]: 2
  });
});
