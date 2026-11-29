// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The revenue run without PROJECT_REVENUE, which the community edition never
// has: it runs, and writes nothing for a Percent Complete line.

import { expect } from "vitest";
import { proposeRevenueRecognitionRun } from "~/modules/accounting/accounting.service";
import { databaseTest } from "../../fixtures/local-database";
import { projectBillingTestFixture } from "../../fixtures/project-billing";

databaseTest(
  "without PROJECT_REVENUE the run writes no Percent Complete month",
  async () => {
    const f = await projectBillingTestFixture();
    try {
      await f.addAccounting();
      const project = await f.addProject("pc", "PC");
      await f.addContract({
        key: "pc",
        projectId: project.projectId,
        projectElementId: project.rootId,
        billingMethod: "Cost Plus",
        revenueMethod: "Percent Complete",
        materialHandlingPercent: null
      });
      await f.db
        .updateTable("projectElement")
        .set({ estimateAtCompletion: 100000 })
        .where("id", "=", project.rootId)
        .where("companyId", "=", f.companyId)
        .execute();
      const [journalLineId] = await f.addJournalLines(
        [{ account: "wip", amount: 25000 }],
        "2026-09-10"
      );
      await f.post([
        {
          projectId: project.projectId,
          projectElementId: project.rootId,
          costType: "Material",
          amount: 25000,
          postingDate: "2026-09-10",
          journalLineId
        }
      ]);

      await proposeRevenueRecognitionRun(f.service, { periodEnd: "2026-09-30" });

      const written = await Promise.all(
        (["customerContractRevenue", "projectCostRelief"] as const).map(
          (table) =>
            f.db
              .selectFrom(table)
              .select("id")
              .where("companyId", "=", f.companyId)
              .execute()
        )
      );
      expect(written).toEqual([[], []]);
      expect(await f.items(project.projectId)).toEqual([]);
    } finally {
      await f.cleanup();
    }
  }
);
