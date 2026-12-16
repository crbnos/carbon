// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// An approval rule names only people who can approve today. A request waits on
// its rule's approvers, so a rule naming a pending invitee, a deactivated
// person or a Console Operator account (MES only) leaves requests waiting on
// nobody.

import { upsertApprovalRule } from "@carbon/ee/approvals.server";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

type Person = "buyer" | "invited" | "gone" | "operator";

/** Four people of the company: an active Buyer, a pending invitee, a
 *  deactivated employee and a Console Operator account. */
async function people(company: Company) {
  const id = (person: Person) => `${company.prefix}-${person}`;
  await seed(company, async (trx) => {
    // No triggers: the employee type would want the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    const employeeTypeId = `${company.prefix}-buyer-type`;
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: "Buyer",
        companyId: company.companyId
      })
      .execute();
    const rows: [Person, string, boolean, boolean][] = [
      ["buyer", "Dana", true, false],
      ["invited", "Pat", false, false],
      ["gone", "Alex", false, false],
      ["operator", "Casey", true, true]
    ];
    for (const [person, firstName, active, isConsoleOperator] of rows) {
      await trx
        .insertInto("user")
        .values({
          id: id(person),
          email: isConsoleOperator
            ? `${id(person)}@console.internal`
            : `${id(person)}@acme.com`,
          firstName,
          lastName: "Test",
          isConsoleOperator
        })
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id: id(person),
          employeeTypeId,
          companyId: company.companyId,
          active
        })
        .execute();
    }
  });
  return id;
}

function newRule(
  company: Company,
  approvers: { approverGroupIds: string[]; defaultApproverId?: string }
) {
  return {
    companyId: company.companyId,
    createdBy: USER,
    documentType: "supplier" as const,
    enabled: true,
    lowerBoundAmount: 0,
    ...approvers
  };
}

async function ruleCount(company: Company) {
  const { count } = await company.db
    .selectFrom("approvalRule")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return Number(count);
}

test("a rule naming an active employee is saved", async ({
  client,
  company
}) => {
  const id = await people(company);

  const result = await upsertApprovalRule(
    client,
    newRule(company, {
      approverGroupIds: [id("buyer")],
      defaultApproverId: id("buyer")
    })
  );

  expect(result.error).toBeNull();
  expect(await ruleCount(company)).toBe(1);
});

test("a pending invitee or a deactivated employee is refused on the field that names them", async ({
  client,
  company
}) => {
  const id = await people(company);

  const result = await upsertApprovalRule(
    client,
    newRule(company, {
      approverGroupIds: [id("buyer"), id("invited")],
      defaultApproverId: id("gone")
    })
  );

  expect(result.error).toEqual({
    message:
      "Not an active employee: Pat Test. Not an active employee: Alex Test",
    fieldErrors: {
      approverGroupIds: "Not an active employee: Pat Test",
      defaultApproverId: "Not an active employee: Alex Test"
    }
  });
  expect(await ruleCount(company)).toBe(0);
});

test("a Console Operator account is refused", async ({ client, company }) => {
  const id = await people(company);

  const result = await upsertApprovalRule(
    client,
    newRule(company, { approverGroupIds: [id("operator")] })
  );

  expect(result.error).toEqual({
    message: "Console Operator accounts cannot approve: Casey Test",
    fieldErrors: {
      approverGroupIds: "Console Operator accounts cannot approve: Casey Test"
    }
  });
  expect(await ruleCount(company)).toBe(0);
});

test("an edit that keeps an approver deactivated since the rule was saved is refused", async ({
  client,
  company
}) => {
  const id = await people(company);
  const ruleId = `${company.prefix}-rule`;
  await seed(company, (trx) =>
    trx
      .insertInto("approvalRule")
      .values({
        id: ruleId,
        documentType: "supplier",
        approverGroupIds: [id("gone")],
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );

  const result = await upsertApprovalRule(client, {
    id: ruleId,
    updatedBy: USER,
    documentType: "supplier",
    enabled: false,
    approverGroupIds: [id("gone")]
  });

  expect(result.error).toEqual({
    message: "Not an active employee: Alex Test",
    fieldErrors: { approverGroupIds: "Not an active employee: Alex Test" }
  });
  const rule = await company.db
    .selectFrom("approvalRule")
    .select("enabled")
    .where("id", "=", ruleId)
    .executeTakeFirstOrThrow();
  expect(rule.enabled).toBe(true);
});

test("an employee of another company is not found", async ({
  client,
  company,
  otherCompany
}) => {
  const theirs = await people(otherCompany);

  const result = await upsertApprovalRule(
    client,
    newRule(company, { approverGroupIds: [theirs("buyer")] })
  );

  expect(result.error).toEqual({
    message: "Approver not found",
    fieldErrors: { approverGroupIds: "Approver not found" }
  });
  expect(await ruleCount(company)).toBe(0);
});
