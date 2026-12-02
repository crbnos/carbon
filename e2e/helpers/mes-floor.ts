// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, seed, USER } from "./company";
import { serialJob } from "./job-unit-hold";

/**
 * An operation of a serial job as the MES works it: units SN-001…, on their
 * axis in that order. `later` puts an operation of the same make method
 * before it, so units no longer flow through it in order. Units numbered in
 * `done` are complete at it.
 */
export async function mesFloor(
  f: Company,
  {
    quantity = 3,
    later = true,
    done = []
  }: { quantity?: number; later?: boolean; done?: number[] } = {}
) {
  const job = await serialJob(f, quantity);
  const unit = (number: number) => `${f.prefix}-unit-${number}`;
  const operation = await f.db
    .selectFrom("jobOperation")
    .select("processId")
    .where("id", "=", job.operationId)
    .executeTakeFirstOrThrow();
  await seed(f, async (trx) => {
    await trx
      .updateTable("jobOperation")
      .set({ operationQuantity: quantity, targetQuantity: quantity })
      .where("id", "=", job.operationId)
      .execute();
    if (later) {
      const prior = await trx
        .insertInto("jobOperation")
        .values({
          jobId: job.jobId,
          jobMakeMethodId: job.makeMethodId,
          processId: operation.processId,
          description: "Prepare",
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperationDependency")
        .values({
          jobId: job.jobId,
          operationId: job.operationId,
          dependsOnId: prior.id,
          companyId: f.companyId
        })
        .execute();
    }
    for (const number of done) {
      await trx
        .updateTable("trackedEntity")
        .set({
          attributes: {
            Job: job.jobId,
            "Job Make Method": job.makeMethodId,
            [`Operation ${job.operationId}`]: number
          }
        })
        .where("id", "=", unit(number))
        .execute();
    }
  });
  return { ...job, unit };
}

/** An activity that consumed `inputs` and output `outputs`, recorded for an
 *  operation when `operationId` is given. */
export async function addActivity(
  f: Company,
  args: {
    type: string;
    operationId?: string;
    createdAt?: string;
    inputs?: string[];
    outputs: string[];
    /** The company the activity's rows say, when it is not the fixture's. */
    companyId?: { activity?: string; input?: string; output?: string };
  }
) {
  await seed(f, async (trx) => {
    const row = (companyId: string | undefined, trackedEntityId: string) => ({
      trackedActivityId: activity.id,
      trackedEntityId,
      quantity: 1,
      companyId: companyId ?? f.companyId,
      createdBy: USER
    });
    const activity = await trx
      .insertInto("trackedActivity")
      .values({
        type: args.type,
        ...(args.operationId
          ? {
              sourceDocument: "Job Operation",
              sourceDocumentId: args.operationId
            }
          : {}),
        ...(args.createdAt ? { createdAt: args.createdAt } : {}),
        companyId: args.companyId?.activity ?? f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (args.inputs?.length) {
      await trx
        .insertInto("trackedActivityInput")
        .values(args.inputs.map((id) => row(args.companyId?.input, id)))
        .execute();
    }
    await trx
      .insertInto("trackedActivityOutput")
      .values(args.outputs.map((id) => row(args.companyId?.output, id)))
      .execute();
  });
}

/** The consumed component and its output display the same serial on a pack-out job. */
export async function pairFloorUnit(
  f: Company,
  floor: Awaited<ReturnType<typeof mesFloor>>,
  serial: string
) {
  const outputId = floor.unit(1);
  const source = await f.db
    .insertInto("trackedEntity")
    .values({
      readableId: serial,
      quantity: 1,
      status: "Consumed",
      sourceDocument: "Item",
      sourceDocumentId: f.partId,
      itemId: f.partId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const output = await f.db
    .updateTable("trackedEntity")
    .set({ readableId: serial })
    .where("companyId", "=", f.companyId)
    .where("id", "=", outputId)
    .returning("id")
    .executeTakeFirstOrThrow();
  const binding = await f.db
    .insertInto("jobUnitPairing")
    .values({
      companyId: f.companyId,
      jobId: floor.jobId,
      jobMaterialId: floor.materialId,
      serial,
      sourceId: source.id,
      outputId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { binding, source, output };
}
