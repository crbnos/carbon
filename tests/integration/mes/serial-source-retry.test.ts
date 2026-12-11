// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A packer's scan and a feeder's delivery fit a component whose serial number
// the finished unit takes. Each carries an attempt id: sent again after a lost
// response it answers with what was done, and nothing is fitted twice. These
// run through the MES routes and the ERP's own postings route.

import { registerPostings } from "@carbon/api/postings.server";
import { getSessionFlash } from "@carbon/auth/session.server";
import { upsertInspectionSample } from "@carbon/database/quality";
import { action as disposition } from "@mes/routes/x+/inspection-lot.$id.disposition";
import { action as resolveDelivery } from "@mes/routes/x+/line-feed.$materialRequestId.resolve";
import { action as travelerScan } from "@mes/routes/x+/traveler.scan";
import { completeOperationQuantity } from "@mes/services/complete.server";
import { getDatabaseClient } from "@mes/services/database.server";
import { erpPosting } from "@mes/services/erp";
import { createCompany, seed, USER, unwrap } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { createBin, createPickingList } from "@tests/helpers/picking";
import {
  buildReceiptConfirmation,
  createPackoutFixture,
  issueSource,
  type PackoutFixture
} from "@tests/helpers/serial-source-packout";
import { employeeSession } from "@tests/helpers/session";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";
import { pickPickingListLineChecked } from "~/modules/inventory/inventory.server";
import {
  issueMaterial,
  postInventoryAdjustment
} from "~/modules/inventory/inventory.service";
import { postings } from "~/modules/postings.server";
import {
  completeJob,
  deleteJobMaterial
} from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";
import { action as erpPostings } from "~/routes/api+/internal.postings.$name";

registerPostings(postings);

// The ERP answers each posting; `loseNextAnswer` drops the answer after the
// posting has run, as a dropped connection does. `answered` lists each
// posting the ERP ran, by name and type.
let loseNextAnswer = false;
const answered: Array<{ name: string; type: unknown }> = [];
// Runs while the ERP answers a posting of this type, before it does: what
// happens on the floor between a route's check and its next step.
let meanwhile: { type: string; run: () => Promise<void> } | null = null;
beforeAll(() => {
  const network = globalThis.fetch;
  const prefix = "/api/internal/postings/";
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.startsWith(prefix)) return network(input, init);
    const name = url.pathname.slice(prefix.length);
    const body = typeof init?.body === "string" ? init.body : "";
    const type = body
      ? (JSON.parse(body) as { type?: unknown }).type
      : undefined;
    answered.push({ name, type });
    if (meanwhile && meanwhile.type === type) {
      const { run } = meanwhile;
      meanwhile = null;
      await run();
    }
    const answer = await erpPostings({
      request: new Request(url, init),
      params: { name: url.pathname.slice(prefix.length) },
      context: {}
    } as never);
    if (loseNextAnswer) {
      loseNextAnswer = false;
      throw new TypeError("fetch failed");
    }
    return answer;
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

async function activePairings(f: PackoutFixture) {
  return f.company.db
    .selectFrom("jobUnitPairing")
    .select(["id", "sourceId", "outputId"])
    .where("companyId", "=", f.company.companyId)
    .where("jobId", "=", f.jobId)
    .where("releasedAt", "is", null)
    .execute();
}

async function undo(f: PackoutFixture, outputId: string) {
  const pairing = (await activePairings(f)).find(
    (active) => active.outputId === outputId
  );
  const undone = await invokePosting(
    handlesOf(f.company.ctx),
    "issue",
    {
      type: "unconsumeTrackedEntities",
      materialId: f.jobMaterialId,
      parentTrackedEntityId: outputId,
      pairingId: pairing!.id,
      children: [{ trackedEntityId: pairing!.sourceId, quantity: 1 }]
    },
    issueMaterial
  );
  expect(undone.error).toBeNull();
}

test("a traveler scan whose answer was lost, between MES and the ERP or on its way back, replays under its attempt id; a changed request or a scan after undo under it is refused, and a new scan refits", async ({
  db
}) => {
  const company = await createCompany(db);
  const f = await createPackoutFixture(company, {
    key: "scan-retry",
    quantity: 2,
    sourceSpecs: [{ serial: "TS-1", cost: 10, bin: "staged" }]
  });
  const session = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "Edit" }
  ]);
  const scan = async (body: Record<string, unknown>) => {
    const answer = (await travelerScan({
      request: new Request("http://mes.test/x/traveler/scan", {
        method: "POST",
        headers: { ...session.headers, "content-type": "application/json" },
        body: JSON.stringify(body)
      }),
      params: {},
      context: {
        get: () => ({
          locationId: company.locationId,
          effectiveUserId: session.userId
        })
      }
    } as never)) as unknown as {
      data: {
        readableId?: string | null;
        pairingId?: string | null;
        trackedEntityId: string | null;
        message: string | null;
      };
      init: { status?: number } | null;
    };
    return { status: answer.init?.status ?? 200, body: answer.data };
  };
  const request = {
    code: f.sources[0]!.readableId,
    operationId: f.operationId,
    trackedEntityId: f.units[0]!.id
  };

  // The ERP's answer is lost: the route sends the attempt again itself, and
  // the ERP answers with the unit it already fitted.
  loseNextAnswer = true;
  const recovered = await scan({ ...request, attemptId: "scan-1" });
  expect(recovered.status).toBe(200);
  const fitted = await activePairings(f);
  expect(fitted).toEqual([
    {
      id: expect.any(String),
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    }
  ]);

  expect(recovered.body.trackedEntityId).toBe(f.units[0]!.id);

  // The route's answer is lost: the scanner sends the same request again.
  const replay = await scan({ ...request, attemptId: "scan-1" });
  expect(replay.status).toBe(200);
  expect(replay.body).toMatchObject({
    readableId: "TS-1",
    pairingId: fitted[0]!.id,
    trackedEntityId: f.units[0]!.id
  });

  const changed = await scan({
    ...request,
    trackedEntityId: f.units[1]!.id,
    attemptId: "scan-1"
  });
  expect(changed.status).toBe(409);
  // The operation page sent with no unit on it is another request too.
  const { trackedEntityId: _unit, ...withoutUnit } = request;
  expect((await scan({ ...withoutUnit, attemptId: "scan-1" })).status).toBe(
    409
  );
  expect(await activePairings(f)).toEqual(fitted);

  await undo(f, f.units[0]!.id);
  expect((await scan({ ...request, attemptId: "scan-1" })).status).toBe(409);
  expect(await activePairings(f)).toEqual([]);

  const refit = await scan({ ...request, attemptId: "scan-2" });
  expect(refit.status).toBe(200);
  const refitted = await activePairings(f);
  expect(refitted).toHaveLength(1);
  expect(refitted[0]!.id).not.toBe(fitted[0]!.id);
});

test("a line-feed delivery whose answer was lost replays under its attempt id; another lot, another quantity, or a resend after undo is refused, even once the component is fitted to another unit or the material line is deleted", async ({
  db
}) => {
  const company = await createCompany(db);
  const f = await createPackoutFixture(company, {
    key: "feed-retry",
    quantity: 2,
    // No picking list, so the planner may delete the line below.
    stagePicks: false,
    sourceSpecs: [
      { serial: "LF-1", cost: 10, bin: "staged" },
      { serial: "LF-2", cost: 10, bin: "staged" }
    ]
  });
  const requestId = `${company.prefix}-feed`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("materialRequest")
      .values({
        id: requestId,
        itemId: f.compItemId,
        jobOperationId: f.operationId,
        jobMaterialId: f.jobMaterialId,
        parentTrackedEntityId: f.units[0]!.id,
        locationId: company.locationId,
        quantity: 1,
        status: "Open",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const session = await employeeSession(company, [
    { module: "Inventory", page: "inventory.pickingLists", level: "Edit" }
  ]);
  const deliver = async (fields: {
    lot: string;
    quantity?: number;
    attemptId?: string;
    serial?: string;
  }) => {
    const body = new FormData();
    body.append("lots", `${fields.lot}:${fields.quantity ?? 1}`);
    if (fields.attemptId) body.set("attemptId", fields.attemptId);
    if (fields.serial) {
      body.set("lotSerials", JSON.stringify({ [fields.lot]: fields.serial }));
    }
    const url = new URL(`/x/line-feed/${requestId}/resolve`, "http://mes.test");
    return (await resolveDelivery({
      request: new Request(url, {
        method: "POST",
        headers: session.headers,
        body
      }),
      params: { materialRequestId: requestId },
      context: {}
    } as never)) as { success: boolean; message: string };
  };
  const first = {
    lot: f.sources[0]!.id,
    attemptId: "feed-1",
    serial: "LF-1"
  };

  loseNextAnswer = true;
  expect((await deliver(first)).success).toBe(false);
  const fitted = await activePairings(f);
  expect(fitted).toEqual([
    {
      id: expect.any(String),
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    }
  ]);

  expect((await deliver(first)).success).toBe(true);
  expect(await activePairings(f)).toEqual(fitted);

  expect(
    (await deliver({ ...first, lot: f.sources[1]!.id, serial: "LF-2" })).success
  ).toBe(false);
  expect((await deliver({ ...first, quantity: 2 })).success).toBe(false);
  expect((await deliver({ ...first, serial: "LF-9" })).success).toBe(false);
  expect(await activePairings(f)).toEqual(fitted);

  await undo(f, f.units[0]!.id);
  expect((await deliver(first)).success).toBe(false);
  // An older client sends no attempt id: the undone delivery is not success.
  expect((await deliver({ lot: f.sources[0]!.id })).success).toBe(false);
  expect(await activePairings(f)).toEqual([]);

  // The same component fitted to the second unit since is not this delivery.
  const refit = await issueSource(f, {
    sourceId: f.sources[0]!.id,
    outputId: f.units[1]!.id
  });
  expect(refit.error).toBeNull();
  const refitted = await activePairings(f);
  const undoneAgain = {
    success: false,
    message:
      "This delivery was undone after it was made. Raise a new request to deliver again."
  };
  expect(await deliver({ lot: f.sources[0]!.id })).toEqual(undoneAgain);
  expect(await activePairings(f)).toEqual(refitted);

  // The planner removes the line once nothing is fitted from it: the request
  // still remembers what it delivered.
  await undo(f, f.units[1]!.id);
  const removed = await deleteJobMaterial(
    operationContext(company, getTestServiceRoleClient(), USER),
    { jobId: f.jobId, id: f.jobMaterialId }
  );
  expect(removed.error).toBeNull();
  expect(await deliver({ lot: f.sources[0]!.id })).toEqual(undoneAgain);
  expect(await activePairings(f)).toEqual([]);
});

test("the last unit logged in MES after its sibling was received in the ERP finishes the operation and returns the surplus pick once", async ({
  db
}) => {
  const company = await createCompany(db);
  const f = await createPackoutFixture(company, {
    key: "mes-close",
    quantity: 2,
    withCarton: true,
    sourceSpecs: [
      { serial: "MC-1", cost: 30, bin: "staged" },
      { serial: "MC-2", cost: 20, bin: "staged" }
    ]
  });
  for (const [i, source] of f.sources.entries()) {
    const issued = await issueSource(f, {
      sourceId: source.id,
      outputId: f.units[i]!.id
    });
    expect(issued.error).toBeNull();
  }
  // Three cartons picked from a shelf of five to the line for two units.
  const shelf = await createBin(company, "carton-shelf");
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Positive Adjmt.",
        itemId: f.cartonItemId,
        locationId: company.locationId,
        storageUnitId: shelf,
        quantity: 5
      },
      postInventoryAdjustment
    )
  );
  const list = await createPickingList(
    company,
    {
      jobId: f.jobId,
      operationId: f.operationId,
      materialId: f.cartonMaterialId!
    },
    { itemId: f.cartonItemId, quantities: [3], from: shelf, to: f.stagedBinId }
  );
  const pick = {
    pickingListId: list.pickingListId,
    pickingListLineId: list.lineIds[0]!
  };
  const client = getTestServiceRoleClient();
  unwrap(
    await pickPickingListLineChecked(operationContext(company, client, USER), {
      ...pick,
      quantity: 3
    })
  );

  // The clerk receives the first unit, never logged, in the ERP.
  const first = await buildReceiptConfirmation(company, f.jobId, [
    f.units[0]!.id
  ]);
  const received = await completeJob(
    operationContext(company, client, USER),
    first.payload
  );
  expect(received.error).toBeNull();

  // The packer logs the second in MES: the operation's target is reached
  // only with the unit the ERP received.
  const session = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "Edit" }
  ]);
  // The screen sends the pairing it showed for the unit.
  const shown = (await activePairings(f)).find(
    (pairing) => pairing.outputId === f.units[1]!.id
  );
  const body = new FormData();
  for (const [key, value] of Object.entries({
    jobOperationId: f.operationId,
    trackedEntityId: f.units[1]!.id,
    pairingId: shown!.id,
    trackingType: "Serial",
    quantity: "1"
  }))
    body.set(key, value);
  answered.length = 0;
  const response = (await completeOperationQuantity(
    {
      client,
      serviceRole: client,
      db: getDatabaseClient,
      post: erpPosting
    },
    {
      request: new Request("http://mes.test/x/complete", {
        method: "POST",
        body
      }),
      companyId: company.companyId,
      userId: session.userId,
      permissions: {}
    }
  )) as Response;

  expect(response.status).toBe(302);
  const [job, operation, line, shelfStock, carton] = await Promise.all([
    db
      .selectFrom("job")
      .select(["status", "quantityReceivedToInventory"])
      .where("id", "=", f.jobId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("jobOperation")
      .select("status")
      .where("id", "=", f.operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("pickingListLine")
      .select(["quantityPicked", "quantityReturned"])
      .where("id", "=", pick.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("itemLedger")
      .select((eb) => eb.fn.sum<string>("quantity").as("quantity"))
      .where("itemId", "=", f.cartonItemId)
      .where("storageUnitId", "=", shelf)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", f.cartonMaterialId!)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ]);
  expect({
    job: {
      ...job,
      quantityReceivedToInventory: Number(job.quantityReceivedToInventory)
    },
    operation: operation.status,
    picked: Number(line.quantityPicked),
    returned: Number(line.quantityReturned),
    shelf: Number(shelfStock.quantity),
    cartonsIssued: Number(carton.quantityIssued)
  }).toEqual({
    job: { status: "Completed", quantityReceivedToInventory: 2 },
    operation: "Done",
    // Two units take a carton each: of the three picked, one goes back to
    // the shelf, which held 5 - 3.
    picked: 3,
    returned: 1,
    shelf: 3,
    cartonsIssued: 2
  });
  expect(
    answered.filter((posting) => posting.type === "returnOperationRemainders")
  ).toHaveLength(1);
});

/** A two-unit inspection lot on the fixture's operation, every unit sampled. */
async function createInspectionLot(f: PackoutFixture) {
  const { company } = f;
  const lotId = `${company.prefix}-lot`;
  const documentId = `${company.prefix}-lot-doc`;
  const featureId = `${company.prefix}-lot-feat`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("inspectionDocument")
      .values({
        id: documentId,
        partId: f.salesItemId,
        name: "Pack-out check",
        status: "Active",
        version: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionFeature")
      .values({
        id: featureId,
        inspectionDocumentId: documentId,
        label: "Label check",
        pageNumber: 1,
        type: "Checkbox",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspection")
      .values({
        id: lotId,
        inspectionId: `${company.prefix}-INSP`,
        inspectionDocumentId: documentId,
        sourceDocument: "Job Operation",
        sourceDocumentId: f.jobId,
        sourceDocumentLineId: f.operationId,
        itemId: f.salesItemId,
        lotSize: 2,
        sampleSize: 2,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        samplingPlanType: "All",
        samplingStandard: "ANSI_Z1_4",
        status: "Pending",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionSamplingPlan")
      .values({
        inspectionId: lotId,
        inspectionFeatureId: featureId,
        sampleSize: 2,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return lotId;
}

async function failSample(
  f: PackoutFixture,
  lotId: string,
  trackedEntityId: string,
  expectedPairingId?: string
) {
  return upsertInspectionSample(f.company.db, {
    inspectionId: lotId,
    trackedEntityId,
    expectedPairingId,
    status: "Failed",
    companyId: f.company.companyId,
    inspectedBy: USER
  });
}

async function lotState(f: PackoutFixture, lotId: string) {
  return f.company.db
    .selectFrom("inspection")
    .select(["status", "dispositionedAt"])
    .where("id", "=", lotId)
    .where("companyId", "=", f.company.companyId)
    .executeTakeFirstOrThrow();
}

/** Rejects the lot through the MES disposition route, as the inspector does,
 *  with the pairings the screen showed. Returns the toast it answered. */
async function rejectLot(
  f: PackoutFixture,
  lotId: string,
  decision: {
    scrap: string[];
    rework: string[];
    pairings: Record<string, string>;
  }
) {
  const session = await employeeSession(f.company, [
    { module: "Quality", page: "quality.inspections", level: "Edit" },
    { module: "Production", page: "production.jobs", level: "Edit" }
  ]);
  const body = new FormData();
  body.set("operationId", f.operationId);
  body.set("decision", "Reject");
  body.set("reworkEntityIds", JSON.stringify(decision.rework));
  body.set("targetOperationId", f.operationId);
  body.set("reworkReason", "Loose fitting");
  body.set("scrapEntityIds", JSON.stringify(decision.scrap));
  body.set("scrapReasonId", f.scrapReasonId);
  body.set("pairings", JSON.stringify(decision.pairings));
  const url = new URL(
    `/x/inspection-lot/${lotId}/disposition`,
    "http://mes.test"
  );
  answered.length = 0;
  const response = (await disposition({
    params: { id: lotId },
    url,
    pattern: "/x/inspection-lot/:id/disposition",
    context: {},
    request: new Request(url, {
      method: "POST",
      headers: session.headers,
      body
    })
  } as never).catch((thrown: unknown) => thrown)) as Response;
  expect(response.status).toBe(302);
  const flash = await getSessionFlash(
    new Request("http://mes.test", {
      headers: {
        Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? ""
      }
    })
  );
  return flash?.result.message;
}

test("a rework decision whose unit was refitted after the route checked it leaves the lot open for a retry", async ({
  db
}) => {
  const company = await createCompany(db);
  const f = await createPackoutFixture(company, {
    key: "lot-refit",
    quantity: 2,
    sourceSpecs: [
      { serial: "LR-1", cost: 10, bin: "staged" },
      { serial: "LR-2", cost: 10, bin: "staged" },
      { serial: "LR-3", cost: 10, bin: "staged" }
    ]
  });
  // Both units fail: the first goes to rework, the second to scrap, whose
  // dry run reaches the ERP between the route's check and the lot's close.
  const [unit, scrapped] = [f.units[0]!.id, f.units[1]!.id];
  const seen = await issueSource(f, {
    sourceId: f.sources[0]!.id,
    outputId: unit
  });
  expect(seen.error).toBeNull();
  const seenPairing = seen.data!.pairingId as string;
  const other = await issueSource(f, {
    sourceId: f.sources[1]!.id,
    outputId: scrapped
  });
  expect(other.error).toBeNull();
  const otherPairing = other.data!.pairingId as string;
  const lotId = await createInspectionLot(f);
  for (const [trackedEntityId, expectedPairingId] of [
    [unit, seenPairing],
    [scrapped, otherPairing]
  ] as const) {
    expect(
      (await failSample(f, lotId, trackedEntityId, expectedPairingId)).error
    ).toBeNull();
  }
  const lotBefore = await lotState(f, lotId);

  let probe: Record<string, string | null> | null = null;
  // The packer swaps the component while the route is past its own check.
  meanwhile = {
    type: "jobOperationDryRun",
    run: async () => {
      const cleared = await upsertInspectionSample(db, {
        inspectionId: lotId,
        trackedEntityId: unit,
        expectedPairingId: seenPairing,
        status: "Pending",
        companyId: company.companyId,
        inspectedBy: USER
      });
      const pairing = (await activePairings(f)).find(
        (a) => a.outputId === unit
      );
      const undone = await invokePosting(
        handlesOf(f.company.ctx),
        "issue",
        {
          type: "unconsumeTrackedEntities",
          materialId: f.jobMaterialId,
          parentTrackedEntityId: unit,
          pairingId: pairing!.id,
          children: [{ trackedEntityId: pairing!.sourceId, quantity: 1 }]
        },
        issueMaterial
      );
      const refit = await issueSource(f, {
        sourceId: f.sources[2]!.id,
        outputId: unit
      });
      const failedAgain = refit.data
        ? await failSample(f, lotId, unit, refit.data.pairingId as string)
        : null;
      probe = {
        cleared: cleared.error?.message ?? null,
        undo: undone.error?.message ?? null,
        refit: refit.error?.message ?? null,
        failedAgain: failedAgain?.error?.message ?? null
      };
    }
  };
  const flash = await rejectLot(f, lotId, {
    scrap: [scrapped],
    rework: [unit],
    pairings: { [unit]: seenPairing, [scrapped]: otherPairing }
  });

  // Each step of the swap went through.
  expect({ flash, probe }).toEqual({
    flash: "Failed to disposition lot",
    probe: { cleared: null, undo: null, refit: null, failedAgain: null }
  });
  expect(meanwhile).toBeNull();
  expect(await lotState(f, lotId)).toEqual(lotBefore);
  // Only the dry run reached the ERP: no rework was sent.
  expect(answered.map((posting) => posting.type)).toEqual([
    "jobOperationDryRun"
  ]);
});

test("a rejected lot scraps its fitted unit and sends its unfitted sibling to rework when neither changed since the screen showed them", async ({
  db
}) => {
  const company = await createCompany(db);
  const f = await createPackoutFixture(company, {
    key: "lot-unfitted",
    quantity: 2,
    sourceSpecs: [{ serial: "LU-1", cost: 10, bin: "staged" }]
  });
  const [fitted, bare] = [f.units[0]!.id, f.units[1]!.id];
  const issued = await issueSource(f, {
    sourceId: f.sources[0]!.id,
    outputId: fitted
  });
  expect(issued.error).toBeNull();
  const pairingId = issued.data!.pairingId as string;
  const lotId = await createInspectionLot(f);
  // Only the fitted unit can be inspected; its unfitted sibling is reworked
  // to have its component fitted.
  expect((await failSample(f, lotId, fitted, pairingId)).error).toBeNull();

  const flash = await rejectLot(f, lotId, {
    scrap: [fitted],
    rework: [bare],
    pairings: { [fitted]: pairingId }
  });

  const [lot, units] = await Promise.all([
    lotState(f, lotId),
    db
      .selectFrom("trackedEntity")
      .select(["id", "status"])
      .where("id", "in", [fitted, bare])
      .where("companyId", "=", company.companyId)
      .execute()
  ]);
  expect({
    flash,
    status: lot.status,
    dispositioned: lot.dispositionedAt !== null,
    fitted: units.find((u) => u.id === fitted)?.status,
    postings: answered.map((posting) => posting.type ?? posting.name)
  }).toEqual({
    flash: "Lot rejected — 1 scrapped, 1 sent to rework",
    status: "Failed",
    dispositioned: true,
    fitted: "Scrapped",
    postings: [
      "jobOperationDryRun",
      "jobOperationScrap",
      "trigger-rework",
      "jobRequirements",
      "returnOperationRemainders"
    ]
  });
});
