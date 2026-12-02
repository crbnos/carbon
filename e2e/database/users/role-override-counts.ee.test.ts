// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The bulk "Reset all to role" job reads the actor's claims as the actor, so this file
// gets real tokens from the vitest config (`AS_A_USER`).
import { replaceGrants } from "@carbon/database/access-write";
import { insertCompany } from "@e2e/helpers/company";
import { type Db, testId } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  readRoleOverrideCounts,
  readRoleOverridePeople
} from "~/modules/users/users.service";
import { tableJobHandlers } from "~/utils/table-jobs.server";

/** A role with an actor and four members: a and b have their own settings, c
 *  has none, gone has them but is deactivated. */
async function roleWithOverrides(db: Db) {
  const prefix = testId();
  const ids = {
    prefix,
    company: `${prefix}-company`,
    group: `${prefix}-group`,
    role: `${prefix}-role`,
    // A user id is a uuid: the actor's token carries it as `auth.uid()`.
    actor: crypto.randomUUID(),
    a: crypto.randomUUID(),
    b: crypto.randomUUID(),
    c: crypto.randomUUID(),
    gone: crypto.randomUUID()
  };
  const members = [ids.a, ids.b, ids.c, ids.gone];
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values(
        [ids.actor, ...members].map((id, i) => ({
          id,
          // The email names the run, by which its teardown finds a uuid user.
          email: `${prefix}-${i}@carbon.ms`,
          firstName: "Override",
          lastName: String(i)
        }))
      )
      .execute();
    await insertCompany(trx, {
      prefix,
      companyId: ids.company,
      groupId: ids.group
    });
    await trx
      .insertInto("employeeType")
      .values({ id: ids.role, name: prefix, companyId: ids.company })
      .execute();
    await trx
      .insertInto("employee")
      .values(
        [ids.actor, ...members].map((id) => ({
          id,
          companyId: ids.company,
          employeeTypeId: ids.role,
          active: id !== ids.gone
        }))
      )
      .execute();
    await trx
      .insertInto("userToCompany")
      .values(
        [ids.actor, ...members].map((userId) => ({
          userId,
          companyId: ids.company,
          role: "employee" as const
        }))
      )
      .execute();
    for (const userId of [ids.a, ids.b, ids.gone]) {
      await replaceGrants(trx, {
        companyId: ids.company,
        subject: { userId },
        grants: [{ module: "Sales", page: null, level: "Edit" }],
        userId: ids.actor
      });
    }
  });
  return { ids, members };
}

test("counts the active members with their own settings, and resets them to the role", async ({
  db
}) => {
  const { ids, members } = await roleWithOverrides(db);

  expect(await readRoleOverrideCounts(db, ids.company)).toEqual({
    [ids.role]: 2
  });
  // The role editor reads its own role's count only.
  expect(await readRoleOverrideCounts(db, ids.company, ids.role)).toEqual({
    [ids.role]: 2
  });
  expect(
    await readRoleOverrideCounts(db, ids.company, `${ids.prefix}-other`)
  ).toEqual({});
  expect(
    (await readRoleOverridePeople(db, ids.company, ids.role)).map(
      (person) => person.userId
    )
  ).toEqual([ids.a, ids.b]);

  const result = await tableJobHandlers.runBulkAction(
    {
      key: "users.resetToRole",
      params: { employeeTypeId: ids.role }
    },
    members,
    { companyId: ids.company, userId: ids.actor }
  );
  // c has nothing to reset and gone is not an active member: both skipped.
  expect(result).toEqual({ done: 2, skipped: 2, failed: 0 });
  expect(await readRoleOverrideCounts(db, ids.company)).toEqual({});

  const left = await db
    .selectFrom("permission")
    .select("userId")
    .where("companyId", "=", ids.company)
    .where("userId", "is not", null)
    .execute();
  expect(left).toEqual([{ userId: ids.gone }]);
});
