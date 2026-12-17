// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The accounting enable re-costs a Project Issue posted after the cutover.
// Cost Plus billing and the project cost summary read the project ledger,
// so both show the re-costed cost.

import {
  addReleasedProject,
  enableWithStockAtTen,
  type UnbookedCompany,
  moveBeforeCutover,
  receiveFiveParts,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { sql } from "kysely";
import { postProjectIssue } from "~/modules/projects/projects.service";
import { invokePosting } from "~/modules/shared/shared.service";

import { generateCostPlusItems } from "@carbon/ee/project-revenue.server";
import { expect, test } from "@tests/helpers/test";

/** A Cost Plus line (fee 8 %) billing the project's element. */
async function costPlusLine(
  company: UnbookedCompany,
  args: { projectId: string; elementId: string }
) {
  await seedBatch(company, async (trx) => {
    const contract = await trx
      .insertInto("customerContract")
      .values({
        customerContractId: "CON-1",
        name: "Cost Plus",
        customerId: company.customerId,
        status: "Active",
        closeDate: company.beforeCutover,
        startDate: company.beforeCutover,
        endDate: company.today,
        billingFrequency: "Month",
        billingAlignment: "Calendar",
        billingTiming: "Arrears",
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("customerContractLine")
      .values({
        customerContractId: contract.id,
        revenueType: "One-time",
        itemId: company.serviceId,
        description: "Cost Plus",
        quantity: 1,
        rate: 0,
        startDate: company.beforeCutover,
        billingMethod: "Cost Plus",
        revenueMethod: "Right to Invoice",
        feePercent: 0.08,
        projectId: args.projectId,
        projectElementId: args.elementId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

test("Cost Plus billing and the project cost summary show a Project Issue's re-costed cost", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // 5 at 8.00 and 5 at 12.00 before the cutover; it opens 10 at 10.00.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const { projectId, elementId } = await addReleasedProject(company, {
    costTreatment: "Contract"
  });
  await costPlusLine(company, { projectId, elementId });

  // After the cutover 5 go to the project from the 8.00 layer: 40.00.
  const issued = await invokePosting(
    handlesOf(company.ctx),
    "post-project-issue",
    {
      projectId,
      projectElementId: elementId,
      itemId: company.partId,
      locationId: company.locationId,
      quantity: 5,
      direction: "Issue"
    },
    postProjectIssue
  );
  expect(issued.error).toBeNull();
  expect(issued.data?.cost).toBe(40);

  // Against the opening layer the 5 cost 50.00.
  await enableWithStockAtTen(company);

  const { rows: summary } = await sql<{ actual: number }>`
        SELECT coalesce(sum("actual"), 0) AS "actual"
        FROM get_project_cost_summary(${projectId}, ${company.companyId})
      `.execute(db);
  expect(Number(summary[0]?.actual)).toBe(50);

  const generated = await generateCostPlusItems(db, {
    companyId: company.companyId,
    userId: USER,
    through: company.today
  });
  expect(generated).toEqual({ generated: 2, gated: false });
  const items = await db
    .selectFrom("projectBillableItem")
    .select("amount")
    .where("companyId", "=", company.companyId)
    .where("projectId", "=", projectId)
    .orderBy("amount", "desc")
    .execute();
  // cost × 1.08: 40.00 → 43.20, and the 10.00 re-cost → 10.80.
  expect(items.map((item) => Number(item.amount))).toEqual([43.2, 10.8]);
});
