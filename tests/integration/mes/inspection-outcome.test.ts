// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An inspection lot's disposition and its later completions, through the MES
// routes: which serial units they ask the ERP to complete. `fetch` stands in
// for the ERP's posting endpoint, so a test makes the row a posting would.

import { getSessionFlash } from "@carbon/auth/session.server";
import { action as completePassed } from "@mes/routes/x+/inspection-lot.$id.complete-passed";
import { action as disposition } from "@mes/routes/x+/inspection-lot.$id.disposition";
import { getInspectionOutcomeState } from "@mes/services/quality.server";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { holdUnits, raiseIssue } from "@tests/helpers/job-unit-hold";
import { mesFloor } from "@tests/helpers/mes-floor";
import { callRoute } from "@tests/helpers/route";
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

type Grants = Parameters<typeof employeeSession>[1];

/** An inspector who may also post the lot's completions to the job. */
const INSPECTOR: Grants = [
  { module: "Quality", page: "quality.inspections", level: "Edit" },
  { module: "Production", page: "production.jobs", level: "Edit" }
];

/** Submits the lot's forms as an inspector, and says what the ERP was asked
 *  to complete since the last submit. Neither form names a serial: MES reads
 *  the lot and its current holds. */
async function inspector(
  company: Company,
  lot: Awaited<ReturnType<typeof inspectedFloor>>,
  grants: Grants = INSPECTOR
) {
  const session = await employeeSession(company, grants);
  let seen = 0;
  let last: Response | undefined;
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
    const request = new Request(url, {
      method: "POST",
      headers: session.headers,
      body
    });
    const options = { params: { id: lot.lotId } };
    const answered: Promise<unknown> =
      route === "disposition"
        ? callRoute(disposition, request, options)
        : callRoute(completePassed, request, options);
    const response = await answered.catch((thrown: unknown) => thrown);
    last = response as Response;
    expect(last.status).toBe(302);
    // Each posting runs as the operator.
    const sent = erp.sentFor(company.companyId);
    expect(
      sent.filter(
        ({ caller }) =>
          caller?.mode !== "caller" || caller.userId !== session.userId
      )
    ).toEqual([]);
    const completed = sent.filter(
      ({ input }) => input.type === "jobOperationSerialComplete"
    );
    const since = completed.slice(seen);
    seen = completed.length;
    return since.map(({ input }) => [
      input.trackedEntityId,
      input.inspectionSampleId ?? null
    ]);
  };
  return {
    accept: () => submit("disposition", { decision: "Accept" }),
    reject: () => submit("disposition", { decision: "Reject" }),
    completePassed: () => submit("complete-passed"),
    /** The toast the last submit's flash cookie carries. */
    toast: async () => {
      const cookie = last?.headers.get("Set-Cookie")?.split(";")[0] ?? "";
      const flash = await getSessionFlash(
        new Request("http://mes.test", { headers: { Cookie: cookie } })
      );
      return flash?.result.message;
    }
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
  await seedBatch(company, async (trx) => {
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

// A close can be refused after an approver signed for the scrap: the
// inspector and the approver read which rule refused it.
test("a close the lot's rules refuse says why and closes nothing", async ({
  company
}) => {
  const lot = await inspectedFloor(company, "Pending");
  const { reject, toast } = await inspector(company, lot);
  expect(await reject()).toEqual([]);
  expect(await toast()).toBe(
    "Cannot reject: the lot has not failed inspection. Give a reason to reject it anyway."
  );
  expect((await lotRow(company, lot.lotId)).status).toBe("In Progress");
});

test("an operator who cannot edit jobs is refused an accept before the lot closes", async ({
  company
}) => {
  const lot = await inspectedFloor(company, "Pending");
  const { accept } = await inspector(company, lot, [INSPECTOR[0]!]);
  expect(await accept()).toEqual([]);
  expect((await lotRow(company, lot.lotId)).status).toBe("In Progress");
  expect(erp.sentFor(company.companyId)).toEqual([]);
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
  await seedBatch(company, async (trx) => {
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
