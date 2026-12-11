// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An inspection lot's disposition and its later completions, through the MES
// routes: which serial units they ask the ERP to complete. `fetch` stands in
// for the ERP's posting endpoint, so a test makes the row a posting would.

import { action as completePassed } from "@mes/routes/x+/inspection-lot.$id.complete-passed";
import { action as disposition } from "@mes/routes/x+/inspection-lot.$id.disposition";
import { getInspectionOutcomeState } from "@mes/services/quality.server";
import { type Company, seed, USER } from "@tests/helpers/company";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { holdUnits, raiseIssue } from "@tests/helpers/job-unit-hold";
import { mesFloor } from "@tests/helpers/mes-floor";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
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

// Whether a scrapped unit goes through the pack-out path is read before the
// lot closes: a closed lot cannot be dispositioned again.
test("a rejected lot whose job's pack-out mode cannot be read stays open, and nothing is posted", async ({
  company
}) => {
  const lot = await inspectedFloor(company, "Pending");
  const scrapReasonId = `${company.prefix}-reject-scrap`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("scrapReason")
      .values({
        id: scrapReasonId,
        name: "Cracked",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const session = await employeeSession(company, [
    { module: "Quality", page: "quality.inspections", level: "Edit" }
  ]);
  const sentBefore = erp.sentFor(company.companyId).length;
  const current = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/rpc/job_requires_serial_pairing")) {
      return Response.json({ message: "unavailable" }, { status: 503 });
    }
    return current(input, init);
  }) satisfies typeof fetch);
  try {
    const body = new FormData();
    body.set("operationId", lot.operationId);
    body.set("decision", "Reject");
    body.set("scrapEntityIds", JSON.stringify([lot.unit(1)]));
    body.set("scrapReasonId", scrapReasonId);
    const url = new URL(
      `/x/inspection-lot/${lot.lotId}/disposition`,
      "http://mes.test"
    );
    const response = await disposition({
      params: { id: lot.lotId },
      url,
      pattern: "/x/inspection-lot/:id/disposition",
      context: {},
      request: new Request(url, {
        method: "POST",
        headers: session.headers,
        body
      })
    } as never).catch((thrown: unknown) => thrown);
    expect((response as Response).status).toBe(302);
  } finally {
    vi.stubGlobal("fetch", current);
  }
  expect((await lotRow(company, lot.lotId)).status).toBe("In Progress");
  // Only the strict-backflush dry run reached the ERP: nothing was posted.
  expect(
    erp
      .sentFor(company.companyId)
      .slice(sentBefore)
      .map(({ input }) => input.type)
  ).toEqual(["jobOperationDryRun"]);
});
