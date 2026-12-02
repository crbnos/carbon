// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An inspection lot's disposition and its later completions, through the MES
// routes: which serial units they ask the ERP to complete. `fetch` stands in
// for the ERP's posting endpoint, so a test makes the row a posting would.

import { upsertInspectionSample } from "@carbon/database/quality";
import { type Company, seed, USER } from "@e2e/helpers/company";
import { interceptErpPostings } from "@e2e/helpers/erp-postings";
import { holdUnits, raiseIssue } from "@e2e/helpers/job-unit-hold";
import { mesFloor, pairFloorUnit } from "@e2e/helpers/mes-floor";
import { employeeSession } from "@e2e/helpers/session";
import { expect, test } from "@e2e/helpers/test";
import { action as completePassed } from "@mes/routes/x+/inspection-lot.$id.complete-passed";
import { action as disposition } from "@mes/routes/x+/inspection-lot.$id.disposition";
import { getInspectionOutcomeState } from "@mes/services/quality.server";
import { afterAll, beforeAll, vi } from "vitest";

let erp: ReturnType<typeof interceptErpPostings>;
beforeAll(() => {
  erp = interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** A lot of two serial units: unit 1 passed its sample and unit 2, on hold
 *  for an open issue, has the sample given or none. */
async function inspectedFloor(
  company: Company,
  second: "unsampled" | "Pending"
) {
  const floor = await mesFloor(company, { quantity: 2 });
  const lotId = `${company.prefix}-lot`;
  const sample = (number: number) => `${company.prefix}-sample-${number}`;
  await holdUnits(company, true);
  const issueId = await raiseIssue(company, 2);
  await seed(company, async (trx) => {
    await trx
      .insertInto("inspection")
      .values({
        id: lotId,
        inspectionId: "INS-1",
        sourceDocument: "Job Operation",
        sourceDocumentId: floor.jobId,
        sourceDocumentLineId: floor.operationId,
        itemId: company.assemblyId,
        lotSize: 2,
        sampleSize: 1,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "All",
        acceptanceNumber: 0,
        rejectionNumber: 1,
        status: "In Progress",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const statuses = [
      "Passed" as const,
      ...(second === "unsampled" ? [] : [second])
    ];
    await trx
      .insertInto("inspectionSample")
      .values(
        statuses.map((status, index) => ({
          id: sample(index + 1),
          inspectionId: lotId,
          trackedEntityId: floor.unit(index + 1),
          status,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return { ...floor, lotId, issueId, sample };
}

/** Submits the lot's forms as an inspector, and says what the ERP was asked
 *  to complete since the last submit. Neither form names a serial: MES reads
 *  the lot and its current holds. */
async function inspector(
  company: Company,
  lot: Awaited<ReturnType<typeof inspectedFloor>>
) {
  const session = await employeeSession(company, [
    { module: "Quality", page: "quality.inspections", level: "Edit" }
  ]);
  let seen = 0;
  const submit = async (
    route: "disposition" | "complete-passed",
    fields: Record<string, string> = {}
  ) => {
    const body = new FormData();
    body.set("operationId", lot.operationId);
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    const url = new URL(
      `/x/inspection-lot/${lot.lotId}/${route}`,
      "http://mes.test"
    );
    const action = route === "disposition" ? disposition : completePassed;
    const response = await action({
      params: { id: lot.lotId },
      url,
      pattern: `/x/inspection-lot/:id/${route}`,
      context: {},
      request: new Request(url, {
        method: "POST",
        headers: session.headers,
        body
      })
    } as never).catch((thrown: unknown) => thrown);
    expect((response as Response).status).toBe(302);
    const completed = erp
      .sentFor(company.companyId)
      .filter(({ input }) => input.type === "jobOperationSerialComplete");
    const since = completed.slice(seen);
    seen = completed.length;
    return since.map(({ input }) => [
      input.trackedEntityId,
      input.inspectionSampleId ?? null
    ]);
  };
  return {
    submit,
    accept: () => submit("disposition", { decision: "Accept" }),
    completePassed: () => submit("complete-passed")
  };
}

const lotRow = (company: Company, lotId: string) =>
  company.db
    .selectFrom("inspection")
    .select(["status", "acceptedUnitIds"])
    .where("id", "=", lotId)
    .executeTakeFirstOrThrow();

for (const second of ["unsampled", "Pending"] as const) {
  test(`an accepted lot completes its held serial (${second}) only after Quality releases it, and each serial once`, async ({
    client,
    company,
    db
  }) => {
    const lot = await inspectedFloor(company, second);
    const { unit, sample, lotId, operationId, issueId } = lot;
    const { accept, completePassed } = await inspector(company, lot);
    /** The row the ERP's posting of a unit makes. */
    const produced = (number: number, sampleId: string | null) =>
      db
        .insertInto("productionQuantity")
        .values({
          jobOperationId: operationId,
          quantity: 1,
          type: "Production",
          inspectionId: lotId,
          inspectionSampleId: sampleId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();

    // The decision covers the held unit; completing does not.
    expect(await accept()).toEqual([[unit(1), sample(1)]]);
    const closed = await lotRow(company, lotId);
    expect(closed.status).toBe("Passed");
    expect([...(closed.acceptedUnitIds ?? [])].sort()).toEqual([
      unit(1),
      unit(2)
    ]);
    await produced(1, sample(1));
    expect(await completePassed()).toEqual([]);

    await seed(company, async (trx) => {
      await trx
        .updateTable("nonConformance")
        .set({ status: "Closed" })
        .where("id", "=", issueId)
        .execute();
      // Made after the decision, so it is not in it.
      await trx
        .insertInto("trackedEntity")
        .values({
          id: unit(3),
          readableId: "SN-003",
          quantity: 1,
          status: "Available",
          sourceDocument: "Job",
          sourceDocumentId: lot.jobId,
          itemId: company.assemblyId,
          attributes: {
            Job: lot.jobId,
            "Job Make Method": lot.makeMethodId
          },
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    expect(await completePassed()).toEqual([
      [unit(2), second === "unsampled" ? null : sample(2)]
    ]);
  });
}

test("Accept leaves a one-sample lot open until its second, held output is packed", async ({
  company,
  db
}) => {
  const lot = await inspectedFloor(company, "unsampled");
  await db
    .updateTable("jobMaterial")
    .set({ requiresSerialTracking: true, quantity: 1 })
    .where("companyId", "=", company.companyId)
    .where("id", "=", lot.materialId)
    .execute();
  const first = await pairFloorUnit(company, lot, "SN-001");
  expect(
    (
      await upsertInspectionSample(db, {
        inspectionId: lot.lotId,
        trackedEntityId: lot.unit(1),
        status: "Passed",
        expectedPairingId: first.binding.id,
        expectedSerial: "SN-001",
        inspectedBy: USER,
        companyId: company.companyId
      })
    ).error
  ).toBeNull();
  const { submit } = await inspector(company, lot);
  const accept = (pairings: Record<string, string>) =>
    submit("disposition", {
      decision: "Accept",
      pairings: JSON.stringify(pairings)
    });
  const selected = { [lot.unit(1)]: first.binding.id };
  expect(await accept(selected)).toEqual([]);
  expect(await lotRow(company, lot.lotId)).toEqual({
    status: "In Progress",
    acceptedUnitIds: null
  });
  const second = await pairFloorUnit(
    company,
    { ...lot, unit: () => lot.unit(2) },
    "SN-002"
  );
  // A dialog opened before packing still cannot commit the stale selection.
  expect(await accept(selected)).toEqual([]);
  expect(
    await accept({ ...selected, [lot.unit(2)]: second.binding.id })
  ).toEqual([[lot.unit(1), lot.sample(1)]]);
  expect(await lotRow(company, lot.lotId)).toEqual({
    status: "Passed",
    acceptedUnitIds: [lot.unit(1), lot.unit(2)]
  });
});

test("a disposition of a lot that is already closed completes nothing", async ({
  client,
  company
}) => {
  const lot = await inspectedFloor(company, "Pending");
  await seed(company, async (trx) => {
    await trx
      .updateTable("inspection")
      .set({ status: "Failed" })
      .where("id", "=", lot.lotId)
      .execute();
  });
  const { accept, completePassed } = await inspector(company, lot);
  expect(await accept()).toEqual([]);
  expect(await completePassed()).toEqual([]);
  expect((await lotRow(company, lot.lotId)).status).toBe("Failed");
});

test("another company's lot and operation are not found", async ({
  client,
  company,
  otherCompany
}) => {
  const lot = await inspectedFloor(company, "Pending");
  const read = () =>
    getInspectionOutcomeState(client as never, {
      inspectionId: lot.lotId,
      companyId: otherCompany.companyId
    });
  expect(await read()).toEqual({
    data: null,
    error: null,
    message: "Failed to load inspection"
  });
  // A lot of the caller's company on another company's operation.
  await seed(company, async (trx) => {
    await trx
      .updateTable("inspection")
      .set({ companyId: otherCompany.companyId })
      .where("id", "=", lot.lotId)
      .execute();
  });
  expect(await read()).toEqual({
    data: null,
    error: null,
    message: "Job operation is not in this company"
  });
});

test("posts the rejected pack-out unit and its displayed pairing as inspection scrap", async ({
  company,
  db
}) => {
  const lot = await inspectedFloor(company, "unsampled");
  const { output, binding } = await pairFloorUnit(company, lot, "SN-001");
  await db
    .updateTable("inspectionSample")
    .set({ status: "Failed" })
    .where("id", "=", lot.sample(1))
    .where("companyId", "=", company.companyId)
    .execute();
  const { submit } = await inspector(company, lot);
  await submit("disposition", {
    decision: "Reject",
    scrapEntityIds: JSON.stringify([output.id]),
    scrapReasonId: "damaged",
    pairings: JSON.stringify({ [output.id]: binding.id })
  });
  expect(
    erp
      .sentFor(company.companyId)
      .filter(({ input }) => input.type !== "jobOperationDryRun")
  ).toMatchObject([
    {
      name: "issue",
      input: {
        type: "jobOperationScrap",
        jobOperationId: lot.operationId,
        trackedEntityId: output.id,
        pairingId: binding.id,
        inspectionId: lot.lotId,
        quantity: 1,
        scrapReasonId: "damaged"
      }
    }
  ]);
  expect(
    await db
      .selectFrom("productionQuantity")
      .select("id")
      .where("jobOperationId", "=", lot.operationId)
      .execute()
  ).toEqual([]);
});
