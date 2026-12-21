// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Recording a step issues the untracked parts it owns, one unit's worth per
// recorded unit: a part assigned to steps on any of them, at its link
// quantity, and a loose part on the operation's first step.

import { registerPostings } from "@carbon/api/postings.server";
import { backflushStepRecord } from "@packages/jobs/src/inngest/functions/tasks/step-record-backflush";
import { type Company, seed, USER } from "@tests/helpers/company";
import { mesFloor } from "@tests/helpers/mes-floor";
import { expect, test } from "@tests/helpers/test";
import { postings } from "~/modules/postings.server";

registerPostings(postings);

const run = <T>(_id: string, fn: () => Promise<T>) => fn();

async function twoStepOperation(company: Company) {
  const floor = await mesFloor(company, { later: false });
  const first = `${company.prefix}-step-1`;
  const second = `${company.prefix}-step-2`;
  const assigned = `${company.prefix}-assigned`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("jobOperationStep")
      .values(
        [first, second].map((id, i) => ({
          id,
          operationId: floor.operationId,
          name: `Step ${i + 1}`,
          type: "Task" as const,
          sortOrder: i + 1,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    const loose = await trx
      .selectFrom("jobMaterial")
      .selectAll()
      .where("id", "=", floor.materialId)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobMaterial")
      .values({
        id: assigned,
        jobId: loose.jobId,
        jobMakeMethodId: loose.jobMakeMethodId,
        jobOperationId: floor.operationId,
        itemId: loose.itemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Screw",
        quantity: 4,
        estimatedQuantity: 12,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    // The second step uses 1 of the line's 4 a unit.
    await trx
      .insertInto("jobMaterialStep")
      .values({
        jobMaterialId: assigned,
        jobOperationStepId: second,
        quantity: 1
      })
      .execute();
  });

  const record = (stepId: string, index: number) =>
    company.db
      .insertInto("jobOperationStepRecord")
      .values({
        jobOperationStepId: stepId,
        index,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  const backflush = (stepId: string) =>
    backflushStepRecord(
      company.db,
      {
        jobOperationStepId: stepId,
        companyId: company.companyId,
        userId: USER
      },
      run
    );
  const issued = async () =>
    Object.fromEntries(
      (
        await company.db
          .selectFrom("jobMaterial")
          .select(["id", "quantityIssued"])
          .where("id", "in", [floor.materialId, assigned])
          .execute()
      ).map((m) => [
        m.id === assigned ? "assigned" : "loose",
        Number(m.quantityIssued)
      ])
    );
  return { first, second, record, backflush, issued };
}

test("a part assigned to a step issues its link quantity when that step is recorded, and a loose part waits for the first step", async ({
  company
}) => {
  const op = await twoStepOperation(company);

  await op.record(op.second, 0);
  expect(await op.backflush(op.second)).toEqual({ issued: 1, failed: [] });
  expect(await op.issued()).toEqual({ loose: 0, assigned: 1 });

  await op.record(op.first, 0);
  expect(await op.backflush(op.first)).toEqual({ issued: 1, failed: [] });
  expect(await op.issued()).toEqual({ loose: 2, assigned: 1 });
});

test("each recorded unit issues its own worth, and a repeated run issues nothing twice", async ({
  company
}) => {
  const op = await twoStepOperation(company);

  await op.record(op.second, 0);
  await op.record(op.second, 1);
  expect(await op.backflush(op.second)).toEqual({ issued: 1, failed: [] });
  expect(await op.issued()).toEqual({ loose: 0, assigned: 2 });
  expect(await op.backflush(op.second)).toEqual({ issued: 0, failed: [] });
  expect(await op.issued()).toEqual({ loose: 0, assigned: 2 });
});

test("a unit with both steps recorded issues both parts in one run", async ({
  company
}) => {
  const op = await twoStepOperation(company);

  await op.record(op.first, 0);
  await op.record(op.second, 0);
  expect(await op.backflush(op.second)).toEqual({ issued: 2, failed: [] });
  expect(await op.issued()).toEqual({ loose: 2, assigned: 1 });
});

// The line was copied before its part became batch tracked.
test("a batch part whose line still says untracked is left to its numbered issue, and the other part still issues", async ({
  company
}) => {
  const op = await twoStepOperation(company);
  const batchPart = `${company.prefix}-batch-part`;
  await seed(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: batchPart,
        readableId: batchPart,
        name: "Batch part",
        type: "Part",
        itemTrackingType: "Batch",
        replenishmentSystem: "Buy",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  await company.db
    .updateTable("jobMaterial")
    .set({ itemId: batchPart })
    .where("id", "=", `${company.prefix}-assigned`)
    .execute();

  await op.record(op.first, 0);
  await op.record(op.second, 0);
  expect(await op.backflush(op.second)).toEqual({
    issued: 1,
    failed: [
      {
        materialId: `${company.prefix}-assigned`,
        message: expect.stringContaining("issue it by batch number")
      }
    ]
  });
  expect(await op.issued()).toEqual({ loose: 2, assigned: 0 });
});
