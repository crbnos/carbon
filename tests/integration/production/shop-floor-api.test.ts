// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a shop-floor app does over API v1: issue material, complete a tracked
// operation one unit at a time, and record a step. Each runs the body the MES
// runs, against the operator who signed in; an API key is refused.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import {
  type Company,
  createCompany,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { mesFloor } from "@tests/helpers/mes-floor";
import { pageClaims } from "@tests/helpers/page-claims";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  completeOperation,
  deleteJobOperationStepRecord,
  getOperationOpenUnits,
  issueJobMaterial,
  issueTrackedJobMaterial,
  recordJobOperationStep
} from "~/modules/production/production.server";

const client = getTestServiceRoleClient();

function contextFor(f: Company, as: "operator" | "apiKey") {
  const all = [f.companyId];
  const permissions = pageClaims({
    production: { view: all, create: all, update: all, delete: all }
  });
  const actor: Actor =
    as === "operator"
      ? { type: "user", role: "employee", userId: USER, permissions }
      : { type: "apiKey", createdBy: USER, permissions };
  return createServiceContext({
    actor,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => f.db,
    kv: () => {
      throw new Error("No shop-floor write reads the cache");
    }
  });
}

async function issuedOf(f: Company, materialId: string) {
  const row = await f.db
    .selectFrom("jobMaterial")
    .select("quantityIssued")
    .where("id", "=", materialId)
    .executeTakeFirstOrThrow();
  return Number(row.quantityIssued ?? 0);
}

async function stepOn(f: Company, operationId: string) {
  const id = `${f.prefix}-step`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("jobOperationStep")
      .values({
        id,
        operationId,
        name: "Check the seal",
        type: "Value",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

async function stepRecords(f: Company, jobOperationStepId: string) {
  return f.db
    .selectFrom("jobOperationStepRecord")
    .select(["index", "value", "createdBy"])
    .where("jobOperationStepId", "=", jobOperationStepId)
    .execute();
}

describe("an API key", () => {
  test("is refused every shop-floor write, which writes nothing", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);
    const ctx = contextFor(f, "apiKey");

    expect(
      await issueJobMaterial(ctx, {
        jobOperationId: job.operationId,
        itemId: f.partId,
        materialId: job.materialId,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      })
    ).toBeRefused("OperatorSignInRequired");
    expect(
      await issueTrackedJobMaterial(ctx, {
        jobOperationId: job.operationId,
        materialId: job.materialId,
        children: [{ trackedEntityId: `${f.prefix}-lot`, quantity: 1 }]
      })
    ).toBeRefused("OperatorSignInRequired");
    expect(
      await recordJobOperationStep(ctx, {
        jobOperationStepId: stepId,
        value: "Sealed"
      })
    ).toBeRefused("OperatorSignInRequired");
    expect(
      await deleteJobOperationStepRecord(ctx, { id: `${f.prefix}-record` })
    ).toBeRefused("OperatorSignInRequired");

    expect(await issuedOf(f, job.materialId)).toBe(0);
    expect(await stepRecords(f, stepId)).toEqual([]);
  });
});

describe("issueJobMaterial", () => {
  test("issues an untracked material to the operation for the operator", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);

    const issued = await issueJobMaterial(contextFor(f, "operator"), {
      jobOperationId: job.operationId,
      itemId: f.partId,
      materialId: job.materialId,
      quantity: 2,
      adjustmentType: "Negative Adjmt."
    });

    expect(issued).toBeOk({ jobOperationId: job.operationId });
    expect(await issuedOf(f, job.materialId)).toBe(2);
  });

  test("refuses an operation of another company as not found", async ({
    db
  }) => {
    const f = await createCompany(db);
    const other = await createCompany(db);
    const job = await createJob(other);

    expect(
      await issueJobMaterial(contextFor(f, "operator"), {
        jobOperationId: job.operationId,
        itemId: other.partId,
        materialId: job.materialId,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      })
    ).toBeRefused({ category: "notFound" });
    expect(await issuedOf(other, job.materialId)).toBe(0);
  });
});

describe("issueTrackedJobMaterial", () => {
  test("refuses a serial part with no unit named while several are open", async ({
    db
  }) => {
    const f = await createCompany(db);
    const floor = await mesFloor(f, { later: false });
    const material = await f.db
      .selectFrom("jobMaterial")
      .select("id")
      .where("jobOperationId", "=", floor.operationId)
      .executeTakeFirstOrThrow();

    expect(
      await issueTrackedJobMaterial(contextFor(f, "operator"), {
        jobOperationId: floor.operationId,
        materialId: material.id,
        children: [{ trackedEntityId: `${f.prefix}-lot`, quantity: 1 }]
      })
    ).toBeRefused("UnitRequired");
    expect(await issuedOf(f, material.id)).toBe(0);
  });
});

describe("a serial operation", () => {
  test("lists its units not yet complete there", async ({ db }) => {
    const f = await createCompany(db);
    const floor = await mesFloor(f, { later: false, done: [1] });

    const open = await getOperationOpenUnits(contextFor(f, "operator"), {
      operationId: floor.operationId
    });

    expect(open).toBeOk();
    const { trackingType, units } = open.unwrap();
    expect(trackingType).toBe("Serial");
    expect(units.map((unit) => unit.id)).toEqual([
      floor.unit(2),
      floor.unit(3)
    ]);
  });

  test("completes one named unit, and refuses none named or one already complete", async ({
    db
  }) => {
    const f = await createCompany(db);
    const floor = await mesFloor(f, { later: false, done: [1] });
    const ctx = contextFor(f, "operator");

    expect(
      await completeOperation(ctx, {
        operationId: floor.operationId,
        quantity: 1
      })
    ).toBeRefused("UnitRequired");
    expect(
      await completeOperation(ctx, {
        operationId: floor.operationId,
        quantity: 1,
        trackedEntityId: floor.unit(1)
      })
    ).toBeRefused("UnitNotOpen");
    expect(
      await completeOperation(ctx, {
        operationId: floor.operationId,
        quantity: 2,
        trackedEntityId: floor.unit(2)
      })
    ).toBeRefused({ category: "validation" });

    const completed = await completeOperation(ctx, {
      operationId: floor.operationId,
      quantity: 1,
      trackedEntityId: floor.unit(2)
    });
    expect(completed).toBeOk();
    expect(completed.unwrap()).toMatchObject({
      done: false,
      trackedEntityId: floor.unit(2)
    });

    const open = await getOperationOpenUnits(ctx, {
      operationId: floor.operationId
    });
    expect(open.unwrap().units.map((unit) => unit.id)).toEqual([floor.unit(3)]);
  });
});

describe("a step record", () => {
  test("is written for the operator, and they can delete it", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);
    const ctx = contextFor(f, "operator");

    const recorded = await recordJobOperationStep(ctx, {
      jobOperationStepId: stepId,
      value: "Sealed"
    });

    expect(recorded).toBeOk();
    const { id, index, correction } = recorded.unwrap();
    expect({ index, correction }).toEqual({ index: 0, correction: null });
    expect(await stepRecords(f, stepId)).toEqual([
      { index: 0, value: "Sealed", createdBy: USER }
    ]);

    expect(await deleteJobOperationStepRecord(ctx, { id })).toBeOk({ id });
    expect(await stepRecords(f, stepId)).toEqual([]);
  });

  test("refuses a step of another company as not found", async ({ db }) => {
    const f = await createCompany(db);
    const other = await createCompany(db);
    const job = await createJob(other);
    const stepId = await stepOn(other, job.operationId);

    expect(
      await recordJobOperationStep(contextFor(f, "operator"), {
        jobOperationStepId: stepId,
        value: "Sealed"
      })
    ).toBeRefused({ category: "notFound" });
    expect(await stepRecords(other, stepId)).toEqual([]);
  });
});
