// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createJob, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { triggerRework } from "~/modules/production/production.service";

test("a rework copy keeps each step's pictures", async ({ company, db }) => {
  const job = await createJob(company, "rework-slides");
  const steps = await db
    .insertInto("jobOperationStep")
    .values(
      ["Fit tubes", "Weld"].map((name, i) => ({
        operationId: job.operationId,
        name,
        type: "Task" as const,
        sortOrder: i + 1,
        companyId: company.companyId,
        createdBy: USER
      }))
    )
    .returning(["id", "name"])
    .execute();
  const fit = steps.find((step) => step.name === "Fit tubes")!;
  await db
    .insertInto("jobOperationStepSlide")
    .values(
      ["fit-1.png", "fit-2.png"].map((imagePath, i) => ({
        stepId: fit.id,
        imagePath,
        caption: `Picture ${i + 1}`,
        sortOrder: i + 1,
        companyId: company.companyId,
        createdBy: USER
      }))
    )
    .execute();

  const result = await triggerRework(
    systemServiceOf(company.ctx, company.groupId),
    {
      jobId: job.jobId,
      triggeredAtJobOperationId: job.operationId,
      targetJobOperationId: job.operationId,
      reason: "Leak at weld",
      quantity: 1
    }
  );

  const copies = await db
    .selectFrom("jobOperationStep")
    .leftJoin(
      "jobOperationStepSlide",
      "jobOperationStepSlide.stepId",
      "jobOperationStep.id"
    )
    .select([
      "jobOperationStep.name",
      "jobOperationStepSlide.imagePath",
      "jobOperationStepSlide.caption"
    ])
    .where("jobOperationStep.operationId", "in", result.clonedOperationIds)
    .orderBy("jobOperationStep.sortOrder")
    .orderBy("jobOperationStepSlide.sortOrder")
    .execute();
  expect(copies).toEqual([
    { name: "Fit tubes", imagePath: "fit-1.png", caption: "Picture 1" },
    { name: "Fit tubes", imagePath: "fit-2.png", caption: "Picture 2" },
    { name: "Weld", imagePath: null, caption: null }
  ]);
});
