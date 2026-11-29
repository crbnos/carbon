// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An inspection lot's disposition and its later completions, through the MES
// routes: which serial units they ask the ERP to complete. `fetch` stands in
// for the ERP's posting endpoint, so a test makes the row a posting would.

import { afterAll, beforeAll, expect, vi } from "vitest";
import { action as completePassed } from "@mes/routes/x+/inspection-lot.$id.complete-passed";
import { action as disposition } from "@mes/routes/x+/inspection-lot.$id.disposition";
import { getInspectionOutcomeState } from "@mes/services/quality.server";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "../fixtures/always-post";
import { interceptErpPostings } from "../fixtures/erp-postings";
import { holdUnits, raiseIssue } from "../fixtures/job-unit-hold";
import { postgrestTest } from "../fixtures/local-supabase";
import { mesFloor } from "../fixtures/mes-floor";
import { employeeSession } from "../fixtures/session";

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
  f: Fixture,
  second: "unsampled" | "Pending"
) {
  const floor = await mesFloor(f, { quantity: 2 });
  const lotId = `${f.prefix}-lot`;
  const sample = (number: number) => `${f.prefix}-sample-${number}`;
  await holdUnits(f, true);
  const issueId = await raiseIssue(f, 2);
  await seed(f, async (trx) => {
    await trx
      .insertInto("inspection")
      .values({
        id: lotId,
        inspectionId: "INS-1",
        sourceDocument: "Job Operation",
        sourceDocumentId: floor.jobId,
        sourceDocumentLineId: floor.operationId,
        itemId: f.assemblyId,
        lotSize: 2,
        sampleSize: 1,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "All",
        acceptanceNumber: 0,
        rejectionNumber: 1,
        status: "In Progress",
        companyId: f.companyId,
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
          companyId: f.companyId,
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
  f: Fixture,
  lot: Awaited<ReturnType<typeof inspectedFloor>>
) {
  const session = await employeeSession(f, [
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
      .sentFor(f.companyId)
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

const lotRow = (f: Fixture, lotId: string) =>
  f.db
    .selectFrom("inspection")
    .select(["status", "acceptedUnitIds"])
    .where("id", "=", lotId)
    .executeTakeFirstOrThrow();

for (const second of ["unsampled", "Pending"] as const) {
  postgrestTest(
    `an accepted lot completes its held serial (${second}) only after Quality releases it, and each serial once`,
    async () => {
      const f = await alwaysPostFixture();
      try {
        const lot = await inspectedFloor(f, second);
        const { unit, sample, lotId, operationId, issueId } = lot;
        const { accept, completePassed } = await inspector(f, lot);
        /** The row the ERP's posting of a unit makes. */
        const produced = (number: number, sampleId: string | null) =>
          f.db
            .insertInto("productionQuantity")
            .values({
              jobOperationId: operationId,
              quantity: 1,
              type: "Production",
              inspectionId: lotId,
              inspectionSampleId: sampleId,
              companyId: f.companyId,
              createdBy: USER
            })
            .execute();

        // The decision covers the held unit; completing does not.
        expect(await accept()).toEqual([[unit(1), sample(1)]]);
        const closed = await lotRow(f, lotId);
        expect(closed.status).toBe("Passed");
        expect([...(closed.acceptedUnitIds ?? [])].sort()).toEqual([
          unit(1),
          unit(2)
        ]);
        await produced(1, sample(1));
        expect(await completePassed()).toEqual([]);

        await seed(f, async (trx) => {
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
              itemId: f.assemblyId,
              attributes: {
                Job: lot.jobId,
                "Job Make Method": lot.makeMethodId
              },
              companyId: f.companyId,
              createdBy: USER
            })
            .execute();
        });
        expect(await completePassed()).toEqual([
          [unit(2), second === "unsampled" ? null : sample(2)]
        ]);
      } finally {
        await f.cleanup();
      }
    }
  );
}

postgrestTest(
  "a disposition of a lot that is already closed completes nothing",
  async () => {
    const f = await alwaysPostFixture();
    try {
      const lot = await inspectedFloor(f, "Pending");
      await seed(f, async (trx) => {
        await trx
          .updateTable("inspection")
          .set({ status: "Failed" })
          .where("id", "=", lot.lotId)
          .execute();
      });
      const { accept, completePassed } = await inspector(f, lot);
      expect(await accept()).toEqual([]);
      expect(await completePassed()).toEqual([]);
      expect((await lotRow(f, lot.lotId)).status).toBe("Failed");
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "another company's lot and operation are not found",
  async (client) => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const lot = await inspectedFloor(f, "Pending");
      const read = () =>
        getInspectionOutcomeState(client as never, {
          inspectionId: lot.lotId,
          companyId: other.companyId
        });
      expect(await read()).toEqual({
        data: null,
        error: null,
        message: "Failed to load inspection"
      });
      // A lot of the caller's company on another company's operation.
      await seed(f, async (trx) => {
        await trx
          .updateTable("inspection")
          .set({ companyId: other.companyId })
          .where("id", "=", lot.lotId)
          .execute();
      });
      expect(await read()).toEqual({
        data: null,
        error: null,
        message: "Job operation is not in this company"
      });
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
