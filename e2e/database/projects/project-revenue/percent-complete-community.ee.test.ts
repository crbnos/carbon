// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The revenue run without PROJECT_REVENUE, which the community edition never
// has: it runs, and writes nothing for a Percent Complete line.

import { proposeRevenueRecognitionRun } from "~/modules/accounting/accounting.service";
import { createBillingCompany } from "../../../helpers/project-billing";
import { expect, test } from "../../../helpers/test";

test("without PROJECT_REVENUE the run writes no Percent Complete month", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  await company.addAccounting();
  const project = await company.addProject("pc", "PC");
  await company.addContract({
    key: "pc",
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Cost Plus",
    revenueMethod: "Percent Complete",
    materialHandlingPercent: null
  });
  await db
    .updateTable("projectElement")
    .set({ estimateAtCompletion: 100000 })
    .where("id", "=", project.rootId)
    .where("companyId", "=", company.companyId)
    .execute();
  const [journalLineId] = await company.addJournalLines(
    [{ account: "wip", amount: 25000 }],
    "2026-09-10"
  );
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.rootId,
      costType: "Material",
      amount: 25000,
      postingDate: "2026-09-10",
      journalLineId
    }
  ]);

  await proposeRevenueRecognitionRun(company.service, {
    periodEnd: "2026-09-30"
  });

  const written = await Promise.all(
    (["customerContractRevenue", "projectCostRelief"] as const).map((table) =>
      db
        .selectFrom(table)
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    )
  );
  expect(written).toEqual([[], []]);
  expect(await company.items(project.projectId)).toEqual([]);
});
