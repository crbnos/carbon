// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// // A lot's verdicts move only the units it holds, and a closed lot stays closed.

import {
  cancelManualInspection,
  createManualInspection,
  dispositionInspection,
  upsertInspectionSample
} from "@carbon/database/quality";
import {
  createCompany,
  type Company,
  seed,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { countUnits } from "@tests/helpers/count-units";
import { type Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";

async function setup(db: Db) {
  const f = await createCompany(db);
  const units = await countUnits(f);
  await seedBatch(f, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "inspection",
        name: "Inspection",
        prefix: "INS-",
        companyId: f.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
  return { f, units };
}

/** A closed receipt lot over SN-1 and SN-2 (their receipt line); SN-3 is not on it. */
async function receiptLot(
  company: Company,
  units: Awaited<ReturnType<typeof countUnits>>
) {
  const receiptLineId = `${company.prefix}-rl`;
  const lotId = `${company.prefix}-lot`;
  await seed(company, async (trx) => {
    await trx
      .updateTable("trackedEntity")
      .set({
        status: "On Hold",
        attributes: JSON.stringify({ "Receipt Line": receiptLineId })
      })
      .where("id", "in", [units.entity("SN-1"), units.entity("SN-2")])
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("inspection")
      .values({
        id: lotId,
        inspectionId: `${company.prefix}-INS`,
        sourceDocument: "Receipt",
        sourceDocumentId: `${company.prefix}-receipt`,
        sourceDocumentLineId: receiptLineId,
        itemId: units.serialItemId,
        lotSize: 2,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "All",
        sampleSize: 2,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        status: "Pending",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return lotId;
}

async function statuses(company: Company, ids: string[]) {
  const rows = await company.db
    .selectFrom("trackedEntity")
    .select(["id", "status"])
    .where("id", "in", ids)
    .execute();
  return Object.fromEntries(rows.map((row) => [row.id, row.status]));
}

async function lotStatus(company: Company, id: string) {
  return (
    await company.db
      .selectFrom("inspection")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).status;
}

function disposition(
  company: Company,
  id: string,
  decision: "Accept" | "Reject",
  reason?: string
) {
  return dispositionInspection(company.db, {
    id,
    decision,
    reason,
    companyId: company.companyId,
    dispositionedBy: USER,
    requireSource: ["Receipt", "Manual"]
  });
}

test("a sample saved while a cancel holds the lot is refused and the lot stays Cancelled", async ({
  connect,
  db
}) => {
  const { f, units } = await setup(db);
  const serial = units.entity("SN-1");
  const id = (
    await createManualInspection(f.db, {
      trackedEntityIds: [serial],
      companyId: f.companyId,
      userId: USER
    })
  ).data!.id;

  const canceller = await connect();
  const watcher = await connect();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holderPid!: () => void;
  let pid = 0;
  const holding = new Promise<void>((resolve) => {
    holderPid = resolve;
  });
  const cancel = canceller.transaction().execute(async (trx) => {
    pid = (
      await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)
    ).rows[0]!.pid;
    const cancelled = await cancelManualInspection(trx, {
      inspectionId: id,
      companyId: f.companyId,
      userId: USER
    });
    expect(cancelled.error).toBeNull();
    holderPid();
    await released;
  });
  await holding;

  const saving = upsertInspectionSample(f.db, {
    inspectionId: id,
    trackedEntityId: serial,
    status: "Passed",
    companyId: f.companyId,
    inspectedBy: USER
  });
  // Commit the cancel only once the save waits behind it.
  await vi.waitUntil(
    async () => {
      const { rows } = await sql<{ waiting: number }>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE ${pid} = ANY(pg_blocking_pids(pid))
        `.execute(watcher);
      return rows[0]!.waiting > 0;
    },
    { timeout: 15_000, interval: 20 }
  );
  release();
  await cancel;

  expect((await saving).error).toMatchObject({
    message: "Inspection is closed"
  });
  expect(await lotStatus(f, id)).toBe("Cancelled");
  expect(await statuses(f, [serial])).toEqual({ [serial]: "Available" });
});

test("a dispositioned manual lot cannot be dispositioned again", async ({
  db
}) => {
  const { f, units } = await setup(db);
  const serial = units.entity("SN-1");
  const id = (
    await createManualInspection(f.db, {
      trackedEntityIds: [serial],
      companyId: f.companyId,
      userId: USER
    })
  ).data!.id;

  expect(
    (await disposition(f, id, "Reject", "Customer complaint")).error
  ).toBeNull();
  expect((await disposition(f, id, "Accept")).error).toMatchObject({
    message: "Inspection is already dispositioned"
  });
  expect(await lotStatus(f, id)).toBe("Failed");
  expect(await statuses(f, [serial])).toEqual({ [serial]: "Rejected" });
});

test("a decided receipt lot leaves a unit another open lot holds", async ({
  db
}) => {
  const { f, units } = await setup(db);
  const lotId = await receiptLot(f, units);
  const [held, other] = [units.entity("SN-1"), units.entity("SN-2")];

  expect((await disposition(f, lotId, "Accept")).error).toBeNull();
  // SN-1 is inspected again, by hand, after the receipt lot closed.
  expect(
    (
      await createManualInspection(f.db, {
        trackedEntityIds: [held],
        companyId: f.companyId,
        userId: USER
      })
    ).error
  ).toBeNull();

  // An accepted receipt lot is decided: a later Reject is refused and moves
  // nothing, so the unit the manual lot holds stays On Hold.
  expect(
    (await disposition(f, lotId, "Reject", "Counterfeit")).error
  ).toMatchObject({ message: "This lot is already decided." });
  expect(await statuses(f, [held, other])).toEqual({
    [held]: "On Hold",
    [other]: "Available"
  });
});

test("a receipt lot refuses a serial that is not on its receipt line", async ({
  db
}) => {
  const { f, units } = await setup(db);
  const lotId = await receiptLot(f, units);
  const foreign = units.entity("SN-3");

  const sample = await upsertInspectionSample(f.db, {
    inspectionId: lotId,
    trackedEntityId: foreign,
    status: "Failed",
    companyId: f.companyId,
    inspectedBy: USER
  });
  expect(sample.error).toMatchObject({
    message: "This tracked entity is not part of the inspection"
  });
  expect(await statuses(f, [foreign])).toEqual({ [foreign]: "Available" });

  const own = await upsertInspectionSample(f.db, {
    inspectionId: lotId,
    trackedEntityId: units.entity("SN-1"),
    status: "Passed",
    companyId: f.companyId,
    inspectedBy: USER
  });
  expect(own.error).toBeNull();
});

test("a manual inspection takes only an Active plan of the inspected item", async ({
  db
}) => {
  const { f, units } = await setup(db);
  const plan = (key: string, partId: string, status: "Draft" | "Active") =>
    ({
      id: `${f.prefix}-plan-${key}`,
      name: key,
      partId,
      status,
      companyId: f.companyId,
      createdBy: USER
    }) as const;
  const plans = [
    plan("other-item", units.batchItemId, "Active"),
    plan("draft", units.serialItemId, "Draft"),
    plan("active", units.serialItemId, "Active")
  ];
  await seedBatch(f, (trx) =>
    trx.insertInto("inspectionDocument").values(plans).execute()
  );

  const create = (inspectionDocumentId: string) =>
    createManualInspection(f.db, {
      trackedEntityIds: [units.entity("SN-1")],
      inspectionDocumentId,
      companyId: f.companyId,
      userId: USER
    });

  expect((await create(plans[0].id)).error).toMatchObject({
    message: "This inspection plan is not for this item"
  });
  expect((await create(plans[1].id)).error).toMatchObject({
    message: "Only an active inspection plan can be used"
  });
  // Refused as a whole: the unit was not held.
  expect(await statuses(f, [units.entity("SN-1")])).toEqual({
    [units.entity("SN-1")]: "Available"
  });
  expect((await create(plans[2].id)).error).toBeNull();
});

test("an anonymous sample keeps the grid position it was created at", async ({
  db
}) => {
  const { f, units } = await setup(db);
  const lotId = await receiptLot(f, units);
  const { lotSize } = await f.db
    .selectFrom("inspection")
    .select("lotSize")
    .where("id", "=", lotId)
    .executeTakeFirstOrThrow();
  const last = Number(lotSize) - 1;
  const save = (sampleId?: string, position?: number) =>
    upsertInspectionSample(f.db, {
      inspectionId: lotId,
      sampleId,
      position,
      status: "Passed",
      companyId: f.companyId,
      inspectedBy: USER
    });
  const position = async (id: string) =>
    (
      await f.db
        .selectFrom("inspectionSample")
        .select("position")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).position;

  const created = await save(undefined, last);
  expect(created.error).toBeNull();
  expect(await position(created.data!.id)).toBe(last);

  // Another page re-saving the sample from another slot never moves it.
  expect((await save(created.data!.id, 0)).error).toBeNull();
  expect(await position(created.data!.id)).toBe(last);

  // A serial sample keeps its scan order: no stored position.
  const serial = await upsertInspectionSample(f.db, {
    inspectionId: lotId,
    trackedEntityId: units.entity("SN-1"),
    position: 0,
    status: "Pending",
    companyId: f.companyId,
    inspectedBy: USER
  });
  expect(serial.error).toBeNull();
  expect(await position(serial.data!.id)).toBeNull();

  // A position past the lot's last column is not stored: the grid never draws it.
  const outside = await save(undefined, Number(lotSize));
  expect(outside.error).toBeNull();
  expect(await position(outside.data!.id)).toBeNull();
});

test("a job lot refuses stale failures in either direction and saves the reviewed serials at close", async ({
  db
}) => {
  const { f, units } = await setup(db);
  const lotId = `${f.prefix}-wip-lot`;
  const passed = units.entity("SN-1");
  const unsampled = units.entity("SN-2");
  const failed = units.entity("SN-3");
  await seedBatch(f, (trx) =>
    trx
      .insertInto("inspection")
      .values({
        id: lotId,
        inspectionId: lotId,
        sourceDocument: "Job Operation",
        sourceDocumentId: `${f.prefix}-job`,
        sourceDocumentLineId: `${f.prefix}-op`,
        itemId: units.serialItemId,
        lotSize: 3,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "All",
        sampleSize: 2,
        acceptanceNumber: 1,
        rejectionNumber: 2,
        status: "In Progress",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  const save = (trackedEntityId: string, status: "Passed" | "Failed") =>
    upsertInspectionSample(f.db, {
      inspectionId: lotId,
      trackedEntityId,
      status,
      companyId: f.companyId,
      inspectedBy: USER
    });
  expect((await save(passed, "Passed")).error).toBeNull();
  expect((await save(failed, "Failed")).error).toBeNull();
  const accept = (acceptedUnitIds: string[], failedUnitIds: string[]) =>
    dispositionInspection(f.db, {
      id: lotId,
      decision: "Accept",
      serialAcceptance: { acceptedUnitIds, failedUnitIds },
      requireOpen: true,
      requireSource: "Job Operation",
      companyId: f.companyId,
      dispositionedBy: USER
    });
  const decision = () =>
    f.db
      .selectFrom("inspection")
      .select(["status", "acceptedUnitIds"])
      .where("id", "=", lotId)
      .executeTakeFirstOrThrow();
  const history = () =>
    f.db
      .selectFrom("inspectionHistory")
      .select(["outcome", "defectsFound"])
      .where("inspectionId", "=", lotId)
      .execute();
  expect(
    (await accept([passed, unsampled, failed], [])).error?.message
  ).toMatch(/verdicts changed/);
  // A previously excluded serial now passes, then a different unit fails.
  // Neither stale selection may decide the lot or affect its history.
  expect((await save(failed, "Passed")).error).toBeNull();
  expect((await accept([passed, unsampled], [failed])).error?.message).toMatch(
    /verdicts changed/
  );
  expect((await save(passed, "Failed")).error).toBeNull();
  expect(
    (await accept([passed, unsampled, failed], [])).error?.message
  ).toMatch(/verdicts changed/);
  expect(await decision()).toEqual({
    status: "In Progress",
    acceptedUnitIds: null
  });
  expect(await history()).toEqual([]);
  expect((await accept([unsampled, failed], [passed])).error).toBeNull();
  expect((await save(passed, "Passed")).error).not.toBeNull();
  expect((await accept([passed], [])).error).toMatchObject({
    message: "Inspection is already dispositioned"
  });
  expect(await decision()).toEqual({
    status: "Passed",
    acceptedUnitIds: [unsampled, failed]
  });
  expect(await history()).toEqual([{ outcome: "Accepted", defectsFound: 1 }]);
});
