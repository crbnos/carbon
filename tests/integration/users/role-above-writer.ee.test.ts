// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Putting a person on a role gives them the role's access, so a writer may
// not put anyone on a role that holds more than they do, past the role the
// person had: by a move or by an invite.
import { writeAccessGrants } from "@carbon/ee/permissions.server";
import {
  type Company,
  createEmployee,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import * as users from "~/modules/users/users.server";

/** An employee type of the company holding Accounting at Full. */
async function accountingType(company: Company) {
  const id = `${company.prefix}-accounting-type`;
  await seedBatch(company, async (trx) => {
    // No triggers: the type's interceptor wants the groups a company's seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({ id, name: "Accounting", companyId: company.companyId })
      .execute();
    await trx
      .insertInto("permission")
      .values({
        module: "Accounting",
        page: null,
        level: "Full",
        employeeTypeId: id,
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
  });
  return id;
}

const typeOf = async (company: Company, userId: string) =>
  (
    await company.db
      .selectFrom("employee")
      .select("employeeTypeId")
      .where("id", "=", userId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).employeeTypeId;

test("refuses moving a person onto a role above the writer, and keeps their role", async ({
  as,
  company
}) => {
  const richType = await accountingType(company);
  const person = await createEmployee(company);
  const before = await typeOf(company, person);

  const { error } = await writeAccessGrants(company.db, {
    companyId: company.companyId,
    subject: { userId: person },
    change: { keep: true },
    employeeType: richType,
    actor: as.employee({ "users.accounts": "all" }).actor,
    actorId: USER
  });

  expect(error).toMatchObject({
    category: "forbidden",
    message: expect.stringMatching(
      /^This employee type has more access than you/
    )
  });
  expect(await typeOf(company, person)).toBe(before);
});

test("refuses inviting someone onto a role above the inviter", async ({
  as,
  company
}) => {
  const richType = await accountingType(company);

  const result = await users.inviteEmployee(
    as.employee({ "users.accounts": "all", "people.employees": "all" }),
    {
      email: `${company.prefix}-invitee@example.com`,
      firstName: "In",
      lastName: "Vitee",
      employeeType: richType,
      locationId: company.locationId
    }
  );

  expect(result).toBeRefused({ category: "forbidden" });
  expect(
    await company.db
      .selectFrom("user")
      .select("id")
      .where("email", "=", `${company.prefix}-invitee@example.com`)
      .execute()
  ).toEqual([]);
});
