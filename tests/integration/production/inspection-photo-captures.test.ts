// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Inspection step's named photos are part of its definition: every copy of
// the step to or from a job keeps them, or the job silently stops asking the
// operator for the required photos. Most copies spread the whole row; these
// four list columns by hand.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import {
  createCompany,
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  getMethod,
  syncAssemblyInstructionToOperation
} from "~/modules/production/production.service";

const client = getTestServiceRoleClient();
const SYSTEM: Actor = { type: "system", onBehalfOf: USER };

// A six-view inspection: 6 numbered views, 2 with a reference image.
const SIX_VIEWS = {
  keepFullResolution: false,
  items: [
    "Aligned with Weld",
    "Clocked 90° to right",
    "Clocked 180° to right",
    "Clocked 270° to right",
    "Top View",
    "Down View"
  ].map((label, i) => ({
    id: `pc${i + 1}`,
    label,
    required: true,
    referenceImagePath: i < 2 ? `ref/${i + 1}.jpg` : null
  }))
};

let f: Company;
let processId: string;
// jobToItem needs a made item with its own make method to copy into.
let madeItemId: string;

test.beforeAll(async ({ db }) => {
  if (!client) return;
  f = await createCompany(db);
  // createJob makes the process the method operation uses.
  const job = await createJob(f, "source");
  processId = (
    await f.db
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", job.operationId)
      .executeTakeFirstOrThrow()
  ).processId;

  madeItemId = `${f.prefix}-assembly-2`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: madeItemId,
        readableId: `${f.prefix}-ASSY-2`,
        name: "Assembly 2",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    const makeMethod = await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("itemId", "=", f.assemblyId)
      .where("companyId", "=", f.companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId: makeMethod.id,
        processId,
        description: "Inspect",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperationStep")
      .values({
        operationId: operation.id,
        name: "Inspection images",
        type: "Inspection",
        photoCaptures: SIX_VIEWS,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
});

const context = () =>
  createServiceContext({
    actor: SYSTEM,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => f.db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

const allParts = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

async function jobInspectionSteps(jobId: string) {
  return f.db
    .selectFrom("jobOperationStep")
    .innerJoin(
      "jobOperation",
      "jobOperation.id",
      "jobOperationStep.operationId"
    )
    .select(["jobOperationStep.photoCaptures"])
    .where("jobOperation.jobId", "=", jobId)
    .where("jobOperationStep.type", "=", "Inspection")
    .execute();
}

describe("copying an Inspection step keeps its photo captures", () => {
  test("item to job, job to job and job back to an item", async () => {
    const first = await createJob(f, "first");
    await getMethod(context(), {
      type: "itemToJob",
      sourceId: f.assemblyId,
      targetId: first.jobId,
      parts: allParts
    });
    expect(await jobInspectionSteps(first.jobId)).toEqual([
      { photoCaptures: SIX_VIEWS }
    ]);

    const second = await createJob(f, "second");
    await getMethod(context(), {
      type: "jobToJob",
      sourceId: first.jobId,
      targetId: second.jobId,
      parts: allParts
    });
    expect(await jobInspectionSteps(second.jobId)).toEqual([
      { photoCaptures: SIX_VIEWS }
    ]);

    // jobToItem's target is the item's make method, not the item.
    const target = await f.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", madeItemId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await getMethod(context(), {
      type: "jobToItem",
      sourceId: second.jobId,
      targetId: target.id,
      parts: allParts
    });
    const itemSteps = await f.db
      .selectFrom("methodOperationStep")
      .innerJoin(
        "methodOperation",
        "methodOperation.id",
        "methodOperationStep.operationId"
      )
      .innerJoin("makeMethod", "makeMethod.id", "methodOperation.makeMethodId")
      .select("methodOperationStep.photoCaptures")
      .where("makeMethod.itemId", "=", madeItemId)
      .where("methodOperationStep.type", "=", "Inspection")
      .execute();
    expect(itemSteps).toEqual([{ photoCaptures: SIX_VIEWS }]);
  });

  test("a procedure applied to a job operation", async () => {
    const target = await createJob(f, "procedure");
    const procedure = await seedBatch(f, async (trx) => {
      const row = await trx
        .insertInto("procedure")
        .values({
          name: `${f.prefix} inspection`,
          processId,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("procedureStep")
        .values({
          procedureId: row.id,
          name: "Inspection images",
          type: "Inspection",
          photoCaptures: SIX_VIEWS,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      return row;
    });

    await getMethod(context(), {
      type: "procedureToOperation",
      sourceId: procedure.id,
      targetId: target.operationId
    });
    expect(await jobInspectionSteps(target.jobId)).toEqual([
      { photoCaptures: SIX_VIEWS }
    ]);
  });

  test("an assembly instruction synced to a job operation", async () => {
    const target = await createJob(f, "assembly");
    const instruction = await seedBatch(f, async (trx) => {
      const model = await trx
        .insertInto("modelUpload")
        .values({
          modelPath: `${f.companyId}/models/${f.prefix}.glb`,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const row = await trx
        .insertInto("assemblyInstruction")
        .values({
          name: `${f.prefix} build`,
          modelUploadId: model.id,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("assemblyInstructionStep")
        .values({
          assemblyInstructionId: row.id,
          title: "Inspection images",
          type: "Inspection",
          photoCaptures: SIX_VIEWS,
          sortOrder: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      return row;
    });

    await syncAssemblyInstructionToOperation(f.db, {
      assemblyInstructionId: instruction.id,
      operationId: target.operationId,
      companyId: f.companyId,
      userId: USER
    });
    expect(await jobInspectionSteps(target.jobId)).toEqual([
      { photoCaptures: SIX_VIEWS }
    ]);
  });
});
