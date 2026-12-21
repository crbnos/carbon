// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What an operator sees recorded for one serial unit. A record names its unit
// only by position, so each is written by the function the MES records with.

import { getUnitStepRecords } from "@mes/services/operations.service";
import { recordStep } from "@mes/services/step-record.server";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { mesFloor } from "@tests/helpers/mes-floor";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";

type Client = Parameters<typeof getUnitStepRecords>[0];

// Recording a step issues its materials through the ERP.
beforeAll(() => {
  interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** A serial job whose "Prepare" comes before its "Assemble", a step on each. */
async function twoOperations(client: Client, company: Company) {
  const { companyId } = company;
  const floor = await mesFloor(company);
  const prepare = await company.db
    .selectFrom("jobOperation")
    .select("id")
    .where("jobMakeMethodId", "=", floor.makeMethodId)
    .where("id", "!=", floor.operationId)
    .executeTakeFirstOrThrow();
  const torque = `${company.prefix}-torque`;
  const seal = `${company.prefix}-seal`;
  await seedBatch(company, async (trx) => {
    for (const [id, order] of [
      [prepare.id, 1],
      [floor.operationId, 2]
    ] as const) {
      await trx
        .updateTable("jobOperation")
        .set({ order })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .execute();
    }
    const step = { companyId, createdBy: USER };
    await trx
      .insertInto("jobOperationStep")
      .values([
        {
          ...step,
          id: torque,
          operationId: prepare.id,
          name: "Torque",
          type: "Measurement"
        },
        {
          ...step,
          id: seal,
          operationId: floor.operationId,
          name: "Check the seal",
          type: "Value"
        }
      ])
      .execute();
  });

  const record = (
    jobOperationStepId: string,
    unit: number,
    value: Record<string, string>
  ) => {
    const body = new FormData();
    for (const [key, field] of Object.entries({
      jobOperationStepId,
      index: "0",
      trackedEntityId: floor.unit(unit),
      ...value
    })) {
      body.set(key, field);
    }
    return recordStep(
      { client, db: () => company.db },
      {
        companyId,
        userId: USER,
        request: new Request("http://mes.test/x", { method: "POST", body })
      }
    );
  };
  await record(torque, 1, { numericValue: "9.9" });
  await record(torque, 2, { numericValue: "4.2" });
  await record(seal, 2, { value: "Dry" });

  /** Each operation's name, with its steps and what they hold. */
  const recordedFor = async (
    args: Partial<Parameters<typeof getUnitStepRecords>[1]>
  ) => {
    const read = await getUnitStepRecords(client, {
      companyId,
      operationId: floor.operationId,
      trackedEntityId: floor.unit(2),
      ...args
    });
    expect(read.error).toBeNull();
    return (
      read.data?.map((operation) => [
        operation.description,
        operation.jobOperationStep.map((step) => [
          step.name,
          step.jobOperationStepRecord.map((r) => r.value ?? r.numericValue)
        ])
      ]) ?? null
    );
  };
  return { ...floor, recordedFor };
}

test("a unit's records come from every operation in routing order, and from no other unit", async ({
  client,
  company
}) => {
  const { recordedFor, unit } = await twoOperations(client, company);

  expect(await recordedFor({ trackedEntityId: unit(2) })).toEqual([
    ["Prepare", [["Torque", [4.2]]]],
    ["Assemble", [["Check the seal", ["Dry"]]]]
  ]);
  expect(await recordedFor({ trackedEntityId: unit(1) })).toEqual([
    ["Prepare", [["Torque", [9.9]]]]
  ]);
  expect(await recordedFor({ trackedEntityId: unit(3) })).toEqual([]);
});

test("a unit of another part or another company is not found", async ({
  client,
  company,
  otherCompany
}) => {
  const { recordedFor } = await twoOperations(client, company);

  expect(await recordedFor({ trackedEntityId: "another-unit" })).toBeNull();
  expect(await recordedFor({ companyId: otherCompany.companyId })).toBeNull();
});

test("a part without serial tracking has no unit records: its index counts record sets", async ({
  client,
  company
}) => {
  const { recordedFor, makeMethodId } = await twoOperations(client, company);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: false })
      .where("id", "=", makeMethodId)
      .where("companyId", "=", company.companyId)
      .execute();
  });

  expect(await recordedFor({})).toBeNull();
});
