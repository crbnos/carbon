// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { createBillingCompany } from "@tests/helpers/project-billing";
import { expect, test } from "@tests/helpers/test";
import { generateContractBillableItems } from "~/modules/sales/sales.service";
import { invokePosting } from "~/modules/shared/shared.service";

test("the backfill bills the rows with no item, once", async ({ db }) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("bf", "BF");
  // Posted before the contract exists: the first row gets no item.
  const [first] = await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 200,
      postingDate: "2026-01-15"
    }
  ]);
  const { lineId } = await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  // Posted under the live line: posting writes this row's item.
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 100,
      postingDate: "2026-02-15"
    }
  ]);
  expect(await company.items(project.projectId)).toHaveLength(1);

  const run = () =>
    invokePosting(
      handlesOf(company.ctx),
      "generate-contract-billable-items",
      {
        customerContractLineId: lineId,
        through: "2026-03-01"
      },
      generateContractBillableItems
    );
  const once = await run();
  expect(once.error).toBeNull();
  expect(once.data).toEqual({ generated: 1 });

  const items = await company.items(project.projectId);
  expect(items).toHaveLength(2);
  const backfilled = items.find((item) => item.projectLedgerId === first!.id);
  expect(Number(backfilled?.amount)).toBe(220);
  expect(backfilled?.customerContractLineId).toBe(lineId);

  const twice = await run();
  expect(twice.data).toEqual({ generated: 0 });
});

test("the backfill skips the rows posted before the line starts", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("pre", "PRE");
  // A Fixed Price line covered the element through February; a T&M line
  // takes over from March 1.
  const fixed = await company.addContract({
    key: "fp",
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Fixed",
    revenueMethod: "Percent Complete"
  });
  const { lineId } = await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId
  });
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("customerContractLine")
      .set({ endDate: "2026-02-28" })
      .where("id", "=", fixed.lineId)
      .execute();
    await trx
      .updateTable("customerContractLine")
      .set({ startDate: "2026-03-01" })
      .where("id", "=", lineId)
      .execute();
  });

  // Cost the Fixed Price line covered: no T&M item at posting.
  const [covered] = await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 200,
      postingDate: "2026-02-15"
    }
  ]);
  // A February row reversed in March: neither has an item, so the pair
  // must not bill, and the reversal must not credit.
  const [reversed] = await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 50,
      postingDate: "2026-02-20"
    }
  ]);
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: -50,
      postingDate: "2026-03-05",
      reversalOfId: reversed!.id
    }
  ]);
  // Cost under the T&M line: posting writes its item.
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 100,
      postingDate: "2026-03-10"
    }
  ]);
  expect(await company.items(project.projectId)).toHaveLength(1);

  const result = await invokePosting(
    handlesOf(company.ctx),
    "generate-contract-billable-items",
    {
      customerContractLineId: lineId,
      through: "2026-03-31"
    },
    generateContractBillableItems
  );
  expect(result.error).toBeNull();
  expect(result.data).toEqual({ generated: 0 });

  const items = await company.items(project.projectId);
  expect(items).toHaveLength(1);
  expect(items.some((item) => item.projectLedgerId === covered!.id)).toBe(
    false
  );
  expect(Number(items[0]?.amount)).toBe(110);
});

test("a Cost Plus line is refused", async ({ db }) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("cp", "CP");
  const { lineId } = await company.addContract({
    key: "cp",
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Cost Plus"
  });
  const result = await invokePosting(
    handlesOf(company.ctx),
    "generate-contract-billable-items",
    {
      customerContractLineId: lineId,
      through: "2026-03-01"
    },
    generateContractBillableItems
  );
  expect(result.error?.message).toContain(
    "Cost Plus items come from the Project Revenue feature"
  );
});

test("an unallowable cost is never billed, at posting or by the backfill", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("una", "UNA");
  const material = (amount: number, unallowable: boolean) => ({
    projectId: project.projectId,
    projectElementId: project.childId,
    costType: "Material" as const,
    amount,
    unallowable
  });
  // Posted before the contract exists: the backfill bills the allowable one.
  const [backfilled] = await company.post([
    material(200, false),
    material(300, true)
  ]);
  const { lineId } = await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  // Posted under the live line: posting bills the allowable one.
  const [posted] = await company.post([
    material(100, false),
    material(400, true)
  ]);

  const result = await invokePosting(
    handlesOf(company.ctx),
    "generate-contract-billable-items",
    { customerContractLineId: lineId, through: "2026-03-01" },
    generateContractBillableItems
  );

  expect(result).toEqual({ data: { generated: 1 }, error: null });
  const items = await company.items(project.projectId);
  expect(
    new Map(items.map((item) => [item.projectLedgerId, Number(item.amount)]))
  ).toEqual(
    // Cost plus 10% material handling.
    new Map([
      [posted!.id, 110],
      [backfilled!.id, 220]
    ])
  );
});
