// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Recording what an inspector measured: each reading is judged against its
// feature, and the readings of a unit decide its sample.

import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { inspectionLot, readLot } from "@tests/helpers/inspection-lot";
import { backendPid } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import { recordInspectionMeasurement } from "~/modules/quality/quality.server";

type Lot = Awaited<ReturnType<typeof inspectionLot>>;
type Caller = Parameters<typeof recordInspectionMeasurement>[0];

/** The bore of a unit read as `value`; `sampleId` is the unit's sample once it
 *  has one. */
const bore = (
  { lotId, boreId }: Lot,
  value: string,
  sample: { sampleId?: string; position?: number } = {}
) => ({
  inspectionId: lotId,
  inspectionFeatureId: boreId,
  value,
  ...sample
});

/** The burrs of a unit checked. */
const burrs = (
  { lotId, burrId }: Lot,
  passed: "true" | "false",
  sampleId: string
) => ({
  inspectionId: lotId,
  inspectionFeatureId: burrId,
  passed,
  sampleId
});

const record = async (
  caller: Caller,
  reading: Parameters<typeof recordInspectionMeasurement>[1]
) => unwrap(await recordInspectionMeasurement(caller, reading));

const UNTOUCHED = { status: "Pending", samples: [] };

test("a unit's first reading makes its sample, at the unit's place in the lot", async ({
  as,
  company
}) => {
  const lot = await inspectionLot(company);

  const saved = await record(as.system(), bore(lot, "10.02", { position: 1 }));

  expect(saved).toEqual({
    sampleId: expect.any(String),
    measurementId: expect.any(String),
    measurementStatus: "Passed",
    sampleStatus: "Pending",
    // A feature without a material-condition modifier earns no bonus.
    allowable: null,
    bonus: null,
    dependents: []
  });
  expect(await readLot(company, lot.lotId)).toEqual({
    status: "Pending",
    samples: [
      {
        position: 1,
        status: "Pending",
        inspectedBy: null,
        readings: [
          {
            feature: lot.boreId,
            value: 10.02,
            status: "Passed",
            inspectedBy: USER
          }
        ]
      }
    ]
  });
});

test("a sample passes once every feature of the plan has passed on it", async ({
  as,
  company
}) => {
  const lot = await inspectionLot(company);
  const { sampleId } = await record(
    as.system(),
    bore(lot, "10.05", { position: 0 })
  );

  const saved = await record(as.system(), burrs(lot, "true", sampleId));

  expect(saved.sampleStatus).toBe("Passed");
  expect(await readLot(company, lot.lotId)).toMatchObject({
    status: "In Progress",
    samples: [{ status: "Passed", inspectedBy: USER }]
  });
});

test("one reading out of tolerance fails the sample, and a good reading in its place takes that back", async ({
  as,
  company
}) => {
  const lot = await inspectionLot(company);
  const { sampleId } = await record(
    as.system(),
    bore(lot, "10.06", { position: 0 })
  );
  await record(as.system(), burrs(lot, "true", sampleId));
  expect(await readLot(company, lot.lotId)).toMatchObject({
    status: "In Progress",
    samples: [{ status: "Failed" }]
  });

  const saved = await record(as.system(), bore(lot, "10.03", { sampleId }));

  expect(saved).toMatchObject({
    sampleId,
    measurementStatus: "Passed",
    sampleStatus: "Passed"
  });
  // The second reading of the bore is in the place of the first.
  expect(await readLot(company, lot.lotId)).toEqual({
    status: "In Progress",
    samples: [
      {
        position: 0,
        status: "Passed",
        inspectedBy: USER,
        readings: [
          {
            feature: lot.boreId,
            value: 10.03,
            status: "Passed",
            inspectedBy: USER
          },
          {
            feature: lot.burrId,
            value: null,
            status: "Passed",
            inspectedBy: USER
          }
        ]
      }
    ]
  });
});

test("a reading taken away leaves its sample, and the lot, to be inspected again", async ({
  as,
  company
}) => {
  const lot = await inspectionLot(company);
  const { sampleId } = await record(
    as.system(),
    bore(lot, "10", { position: 0 })
  );
  await record(as.system(), burrs(lot, "true", sampleId));

  await record(as.system(), bore(lot, "", { sampleId }));

  expect(await readLot(company, lot.lotId)).toMatchObject({
    status: "Pending",
    samples: [
      {
        status: "Pending",
        inspectedBy: null,
        readings: [
          {
            feature: lot.boreId,
            value: null,
            status: "Pending",
            inspectedBy: null
          },
          { feature: lot.burrId, status: "Passed" }
        ]
      }
    ]
  });
});

test("a value that is not a number is refused, and makes no sample", async ({
  as,
  company
}) => {
  const lot = await inspectionLot(company);

  const result = await recordInspectionMeasurement(
    as.system(),
    bore(lot, "10.0.2", { position: 0 })
  );

  expect(result).toBeRefused({ category: "rule" });
  expect(await readLot(company, lot.lotId)).toEqual(UNTOUCHED);
});

test("a reading of one lot is not recorded on another lot's sample", async ({
  as,
  company
}) => {
  const lot = await inspectionLot(company, "1");
  const other = await inspectionLot(company, "2");
  const { sampleId } = await record(
    as.system(),
    bore(other, "10", { position: 0 })
  );
  const before = await readLot(company, other.lotId);

  const result = await recordInspectionMeasurement(
    as.system(),
    bore(lot, "99", { sampleId })
  );

  expect(result).toBeRefused({ category: "rule" });
  expect(await readLot(company, lot.lotId)).toEqual(UNTOUCHED);
  expect(await readLot(company, other.lotId)).toEqual(before);
});

test.for(["Passed", "Failed", "Partial", "Cancelled"] as const)(
  "a lot that is %s takes no more readings",
  async (status, { as, company }) => {
    const lot = await inspectionLot(company);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("inspection")
        .set({ status })
        .where("id", "=", lot.lotId)
        .execute()
    );

    const result = await recordInspectionMeasurement(
      as.system(),
      bore(lot, "10", { position: 0 })
    );

    expect(result).toBeRefused({ category: "rule" });
    expect(await readLot(company, lot.lotId)).toEqual({ status, samples: [] });
  }
);

test("a sample whose unit was completed from its verdict keeps its readings", async ({
  as,
  company,
  db
}) => {
  const lot = await inspectionLot(company);
  const { sampleId } = await record(
    as.system(),
    bore(lot, "10", { position: 0 })
  );
  await db
    .insertInto("productionQuantity")
    .values({
      jobOperationId: lot.operationId,
      inspectionSampleId: sampleId,
      type: "Production",
      quantity: 1,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const before = await readLot(company, lot.lotId);

  const result = await recordInspectionMeasurement(
    as.system(),
    bore(lot, "99", { sampleId })
  );

  expect(result).toBeRefused({ category: "rule" });
  expect(await readLot(company, lot.lotId)).toEqual(before);
});

test("another company's lot and feature are refused", async ({
  as,
  company,
  otherCompany
}) => {
  const lot = await inspectionLot(company);
  const theirs = await inspectionLot(otherCompany);

  const onTheirLot = await recordInspectionMeasurement(
    as.system(),
    bore(theirs, "10", { position: 0 })
  );
  const ofTheirFeature = await recordInspectionMeasurement(
    as.system(),
    bore({ ...lot, boreId: theirs.boreId }, "10", { position: 0 })
  );

  expect(onTheirLot).toBeRefused({ category: "rule" });
  expect(ofTheirFeature).toBeRefused({ category: "rule" });
  expect(await readLot(company, lot.lotId)).toEqual(UNTOUCHED);
  expect(await readLot(otherCompany, theirs.lotId)).toEqual(UNTOUCHED);
});

test("a feature of another lot's plan is refused", async ({ as, company }) => {
  const lot = await inspectionLot(company);
  const other = await inspectionLot(company, "2");

  const result = await recordInspectionMeasurement(
    as.system(),
    bore({ ...lot, boreId: other.boreId }, "10", { position: 0 })
  );

  expect(result).toBeRefused({ category: "rule" });
  expect(await readLot(company, lot.lotId)).toEqual(UNTOUCHED);
});

/** Records the readings at once, each on a connection of its own, while
 *  another connection holds the lot: all of them have begun before any of them
 *  may write. */
async function recordTogether(
  company: Company,
  {
    connect,
    callers,
    lot
  }: {
    connect: () => Promise<Company["db"]>;
    callers: ((pg: Company["db"]) => ReturnType<typeof record>)[];
    lot: Lot;
  }
) {
  const holder = await connect();
  const connections = await Promise.all(callers.map(() => connect()));
  const pids = await Promise.all(connections.map(backendPid));
  let started: ReturnType<typeof record>[] = [];
  await holder.transaction().execute(async (trx) => {
    await trx
      .selectFrom("inspection")
      .select("id")
      .where("id", "=", lot.lotId)
      .forUpdate()
      .execute();
    started = callers.map((call, index) => call(connections[index]!));
    await vi.waitUntil(
      async () => {
        const { rows } = await sql<{ count: number }>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'`.execute(
          company.db
        );
        return rows[0]!.count === callers.length;
      },
      { timeout: 15_000, interval: 25 }
    );
  });
  return Promise.all(started);
}

test("two first readings of one feature sent together are both saved, as one reading", async ({
  as,
  company,
  connect
}) => {
  const lot = await inspectionLot(company);
  const { sampleId } = await record(
    as.system(),
    bore(lot, "10", { position: 0 })
  );

  const saved = await recordTogether(company, {
    connect,
    lot,
    callers: [1, 2].map(
      () => (pg) => record(as.system({ pg }), burrs(lot, "true", sampleId))
    )
  });

  expect(saved[0]!.measurementId).toBe(saved[1]!.measurementId);
  expect(await readLot(company, lot.lotId)).toMatchObject({
    samples: [
      {
        status: "Passed",
        readings: [{ feature: lot.boreId }, { feature: lot.burrId }]
      }
    ]
  });
});
