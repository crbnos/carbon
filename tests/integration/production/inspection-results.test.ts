// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Device results on Inspection steps: a station names the unit by serial and
// the step by its key, each attempt is one result, retries are idempotent,
// and the unit's step record follows its results.

import { registerPostings } from "@carbon/api/postings.server";
import type { InspectionSpec } from "@carbon/utils/inspection-spec";
import { deleteStepRecord } from "@mes/services/operations.service";
import { backflushStepRecord } from "@packages/jobs/src/inngest/functions/tasks/step-record-backflush";
import {
  inspectionUploadPath,
  resolveInspectionTarget
} from "@packages/lib/src/production/inspection-results";
import { type Company, seed, USER, unwrap } from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { mesFloor } from "@tests/helpers/mes-floor";
import { expect, test } from "@tests/helpers/test";
import type { Kysely } from "kysely";
import { postings } from "~/modules/postings.server";
import {
  createInspectionResultUploads,
  getInspectionResults,
  recordInspectionResult
} from "~/modules/production/production.server";

// The backflush job posts its issues in-process, as the ERP registers them.
registerPostings(postings);

const SEATING: InspectionSpec = {
  source: "device",
  metrics: [
    {
      key: "max_torque",
      label: "Max Torque",
      unit: "N·m",
      min: 1.14,
      max: 1.26,
      display: true
    },
    {
      key: "clamp_angle",
      label: "Clamp Angle",
      unit: "°",
      min: null,
      max: null,
      display: true
    }
  ],
  files: [
    {
      id: "raw",
      label: "Raw curve",
      accept: "csv",
      required: true,
      display: false
    },
    {
      id: "curve",
      label: "Torque curve",
      accept: "image",
      required: false,
      display: true
    }
  ],
  positions: [
    { key: "1", label: "Screw 1" },
    { key: "2", label: "Screw 2" }
  ]
};

async function seatingStep(company: Company, spec: InspectionSpec = SEATING) {
  const floor = await mesFloor(company, { later: false });
  const stepId = `${company.prefix}-seating`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("jobOperationStep")
      .values({
        id: stepId,
        operationId: floor.operationId,
        name: "Seat the screws",
        type: "Inspection",
        key: "seating",
        inspectionSpec: spec,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const folder = `${company.companyId}/job/${floor.operationId}/${stepId}`;

  /** What a signed upload leaves in the company's bucket. */
  const upload = async (name: string, type: string) => {
    const storage = company.db.withSchema("storage") as unknown as Kysely<{
      buckets: { id: string; name: string };
      objects: { bucket_id: string; name: string; metadata: string };
    }>;
    await storage
      .insertInto("buckets")
      .values({ id: company.companyId, name: company.companyId })
      .onConflict((oc) => oc.column("id").doNothing())
      .execute();
    const path = `${folder}/${name}`;
    await storage
      .insertInto("objects")
      .values({
        bucket_id: company.companyId,
        name: path,
        metadata: JSON.stringify({ mimetype: type, size: 1200 })
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    return path;
  };

  const record = async (company_: Company) =>
    company_.db
      .selectFrom("jobOperationStepRecord")
      .select(["id", "index", "booleanValue"])
      .where("jobOperationStepId", "=", stepId)
      .execute();

  const results = () =>
    company.db
      .selectFrom("jobOperationStepResult")
      .select([
        "position",
        "attempt",
        "verdict",
        "verdictSource",
        "metrics",
        "trackedEntityId",
        "stepKey",
        "unitIndex"
      ])
      .where("jobOperationStepId", "=", stepId)
      .orderBy("position")
      .orderBy("attempt")
      .execute();

  return {
    ...floor,
    stepId,
    folder,
    upload,
    records: () => record(company),
    results
  };
}

const fire = (
  serial: string,
  position: string,
  rest: Partial<Parameters<typeof recordInspectionResult>[1]> = {}
) => ({
  idempotencyKey: `${serial}_pos_${position}_num_1_20261201143005`,
  target: { serialNumber: serial, stepKey: "seating" },
  position,
  source: "kolver-seating",
  ...rest
});

test("a station records each screw by serial and step key, and the unit passes once every screw has", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const raw = await step.upload("p1-raw.csv", "text/csv");
  const curve = await step.upload("p1-curve.png", "image/png");

  const first = await recordInspectionResult(
    as.apiKey({ "production.jobs": ["view", "create", "update"] }),
    fire("SN-002", "1", {
      verdict: "Pass",
      metrics: { max_torque: 1.2026, clamp_angle: 12.5 },
      data: { failure_mode: null, algorithm: "seating-v3" },
      files: [
        { captureId: "raw", path: raw },
        { captureId: "curve", path: curve }
      ]
    }) as never
  );
  expect(first).toBeOk();
  expect(unwrap(first)).toMatchObject({
    replayed: false,
    result: {
      position: "1",
      attempt: 1,
      verdict: "Pass",
      verdictSource: "Caller",
      stepKey: "seating"
    },
    files: [
      { captureId: "raw", label: "Raw curve", path: raw },
      { captureId: "curve", label: "Torque curve", path: curve }
    ],
    outcome: {
      passed: null,
      positions: [
        { key: "1", state: "Pass", attempts: 1 },
        { key: "2", state: "Waiting", attempts: 0 }
      ]
    }
  });
  // The unit's step is not done until screw 2 has a result: no step record.
  expect(await step.records()).toEqual([]);

  const raw2 = await step.upload("p2-raw.csv", "text/csv");
  const second = await recordInspectionResult(
    as.apiKey({ "production.jobs": ["view", "create", "update"] }),
    fire("SN-002", "2", {
      verdict: "Pass",
      files: [{ captureId: "raw", path: raw2 }]
    }) as never
  );
  expect(unwrap(second).outcome.passed).toBe(true);
  // SN-002 is the unit at axis index 1.
  expect(await step.records()).toEqual([
    expect.objectContaining({ index: 1, booleanValue: true })
  ]);
  expect(await step.results()).toEqual([
    expect.objectContaining({
      position: "1",
      trackedEntityId: step.unit(2),
      metrics: {
        max_torque: { value: 1.2026, min: 1.14, max: 1.26, unit: "N·m" },
        clamp_angle: { value: 12.5, min: null, max: null, unit: "°" }
      }
    }),
    expect.objectContaining({ position: "2", trackedEntityId: step.unit(2) })
  ]);
});

test("any operator may clear a unit a station decided, and its results go with it", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const station = as.apiKey({
    "production.jobs": ["view", "create", "update"]
  });
  for (const position of ["1", "2"]) {
    const raw = await step.upload(`p${position}-raw.csv`, "text/csv");
    unwrap(
      await recordInspectionResult(
        station,
        fire("SN-002", position, {
          verdict: "Fail",
          failureReason: "cross_thread",
          files: [{ captureId: "raw", path: raw }]
        }) as never
      )
    );
  }
  const [record] = await company.db
    .selectFrom("jobOperationStepRecord")
    .select(["id", "createdBy"])
    .where("jobOperationStepId", "=", step.stepId)
    .execute();

  // The record is the API key's author's, not the operator's at the station.
  const deleted = await deleteStepRecord(company.db, {
    id: record!.id,
    companyId: company.companyId,
    userId: "operator-at-the-station"
  });

  expect(record!.createdBy).not.toBe("operator-at-the-station");
  expect(deleted).toEqual({ deleted: true });
  expect(await step.records()).toEqual([]);
  expect(await step.results()).toEqual([]);
});

test("a retry with the same key answers the first result, and a different request with it is refused", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const raw = await step.upload("raw.csv", "text/csv");
  const request = fire("SN-001", "1", {
    verdict: "Fail",
    files: [{ captureId: "raw", path: raw }]
  });
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });

  const first = await recordInspectionResult(caller, request as never);
  const again = await recordInspectionResult(caller, request as never);
  expect(again).toBeOk();
  expect(unwrap(again)).toMatchObject({
    replayed: true,
    result: { id: unwrap(first).result.id }
  });

  const changed = await recordInspectionResult(caller, {
    ...request,
    verdict: "Pass"
  } as never);
  expect(changed).toBeRefused({
    category: "conflict",
    message: `Idempotency key '${request.idempotencyKey}' was already used for a different result`
  });
  expect(await step.results()).toHaveLength(1);
});

test("a retried screw is a new attempt, and the latest attempt decides the position", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const send = async (
    position: string,
    num: number,
    verdict: "Pass" | "Fail",
    attempt?: number
  ) =>
    recordInspectionResult(caller, {
      ...fire("SN-001", position),
      idempotencyKey: `SN-001_pos_${position}_num_${num}`,
      verdict,
      ...(attempt ? { attempt } : {}),
      files: [
        {
          captureId: "raw",
          path: await step.upload(`${position}-${num}.csv`, "text/csv")
        }
      ]
    } as never);

  await send("1", 1, "Fail");
  await send("2", 1, "Pass");
  expect(await step.records()).toEqual([
    expect.objectContaining({ booleanValue: false })
  ]);
  const last = await send("1", 2, "Pass");
  expect(await step.records()).toEqual([
    expect.objectContaining({ booleanValue: true })
  ]);
  expect(unwrap(last).outcome).toMatchObject({
    passed: true,
    positions: [
      { key: "1", state: "Pass", attempts: 2 },
      { key: "2", state: "Pass" }
    ]
  });
  expect(
    (await step.results()).map((r) => [r.position, r.attempt, r.verdict])
  ).toEqual([
    ["1", 1, "Fail"],
    ["1", 2, "Pass"],
    ["2", 1, "Pass"]
  ]);

  const taken = await send("2", 9, "Fail", 1);
  expect(taken).toBeRefused({
    category: "conflict",
    message: "Attempt 1 at position 2 is already recorded"
  });
});

test("without a verdict the limits decide, and a later limit change leaves the stored result alone", async ({
  as,
  company
}) => {
  const spec: InspectionSpec = { ...SEATING, files: [], positions: [] };
  const step = await seatingStep(company, spec);
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const out = await recordInspectionResult(caller, {
    ...fire("SN-001", "1"),
    position: null,
    metrics: { max_torque: 1.3, clamp_angle: 10 }
  } as never);
  expect(unwrap(out).result).toMatchObject({
    verdict: "Fail",
    verdictSource: "Limits",
    // The operator reads which metric failed the result.
    failureReason: "Max Torque 1.3 N·m is above 1.26"
  });

  await seed(company, (trx) =>
    trx
      .updateTable("jobOperationStep")
      .set({
        inspectionSpec: { ...spec, metrics: [{ ...spec.metrics[0]!, max: 2 }] }
      })
      .where("id", "=", step.stepId)
      .execute()
  );
  expect((await step.results())[0]!.metrics).toMatchObject({
    max_torque: { value: 1.3, max: 1.26 }
  });
  expect(await step.records()).toEqual([
    expect.objectContaining({ booleanValue: false })
  ]);
});

test("a failed result keeps the station's reason, and a pass refuses one", async ({
  as,
  company
}) => {
  const spec: InspectionSpec = { ...SEATING, files: [], positions: [] };
  await seatingStep(company, spec);
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const reason = "cross_thread: once-per-rev oscillation 7.11% > 2%";

  const failed = await recordInspectionResult(caller, {
    ...fire("SN-001", "1"),
    position: null,
    verdict: "Fail",
    failureReason: reason
  } as never);
  expect(unwrap(failed).result.failureReason).toBe(reason);

  const passed = await recordInspectionResult(caller, {
    ...fire("SN-001", "1"),
    idempotencyKey: "SN-001_pass",
    position: null,
    verdict: "Pass",
    failureReason: "nothing failed"
  } as never);
  expect(passed).toBeRefused({
    category: "validation",
    message: "Only a failed result takes a failureReason"
  });

  const read = await getInspectionResults(caller, { stepKey: "seating" });
  expect(unwrap(read).data.map((r) => [r.verdict, r.failureReason])).toEqual([
    ["Fail", reason]
  ]);
});

test("a result the spec does not allow is refused and writes nothing", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const csv = await step.upload("raw.csv", "text/csv");
  const png = await step.upload("curve.png", "image/png");

  const cases: [Record<string, unknown>, string][] = [
    [{ verdict: "Pass" }, "Missing file: Raw curve"],
    [
      { verdict: "Pass", files: [{ captureId: "raw", path: png }] },
      "File 'Raw curve' is not a csv file"
    ],
    [
      {
        verdict: "Pass",
        files: [{ captureId: "raw", path: `${step.folder}/never.csv` }]
      },
      "File 'Raw curve' was not uploaded"
    ],
    [
      {
        verdict: "Pass",
        metrics: { torque: 1 },
        files: [{ captureId: "raw", path: csv }]
      },
      "Metric 'torque' is not part of this step"
    ],
    [
      {
        position: "7",
        verdict: "Pass",
        files: [{ captureId: "raw", path: csv }]
      },
      "Position '7' is not part of this step"
    ]
  ];
  for (const [rest, message] of cases) {
    const out = await recordInspectionResult(caller, {
      ...fire("SN-001", "1"),
      ...rest
    } as never);
    expect(out, message).toBeRefused({
      category: "validation",
      message
    });
  }

  const unknown = await recordInspectionResult(caller, {
    ...fire("SN-404", "1"),
    verdict: "Pass"
  } as never);
  expect(unknown).toBeRefused({
    category: "notFound",
    message: "Serial number 'SN-404' not found"
  });
  const wrongKey = await recordInspectionResult(caller, {
    ...fire("SN-001", "1"),
    target: { serialNumber: "SN-001", stepKey: "torque" },
    verdict: "Pass"
  } as never);
  expect(wrongKey).toBeRefused({ category: "notFound" });

  expect(await step.results()).toEqual([]);
  expect(await step.records()).toEqual([]);
});

test("an operator-only step refuses the API, and a viewer cannot record", async ({
  as,
  company
}) => {
  await seatingStep(company, { ...SEATING, source: "operator", files: [] });
  const out = await recordInspectionResult(
    as.apiKey({ "production.jobs": ["view", "create", "update"] }),
    { ...fire("SN-001", "1"), verdict: "Pass" } as never
  );
  expect(out).toBeRefused({
    category: "rule",
    message: "This step takes results from the operator only"
  });

  const viewer = await recordInspectionResult(
    as.apiKey({ "production.jobs": ["view"] }),
    { ...fire("SN-001", "1"), verdict: "Pass" } as never
  );
  expect(viewer).toBeRefused({ category: "forbidden" });
});

test("results for every screw of one unit fired at once are all kept, and the outcome counts each", async ({
  as,
  company,
  connect
}) => {
  const positions = ["1", "2", "3", "4", "5", "6"];
  const step = await seatingStep(company, {
    ...SEATING,
    files: [],
    positions: positions.map((key) => ({ key, label: `Screw ${key}` }))
  });
  const pool = await connect({ maxConnections: positions.length });
  const caller = as.apiKey(
    { "production.jobs": ["view", "create", "update"] },
    { pg: pool }
  );
  const outs = await Promise.all(
    positions.map((position) =>
      recordInspectionResult(caller, {
        ...fire("SN-003", position),
        verdict: "Pass"
      } as never)
    )
  );
  for (const out of outs) expect(out).toBeOk();
  expect(await step.results()).toHaveLength(6);
  expect(await step.records()).toEqual([
    expect.objectContaining({ index: 2, booleanValue: true })
  ]);
});

test("a concurrent retry of one request stores one result and answers both", async ({
  as,
  company,
  connect
}) => {
  await seatingStep(company, { ...SEATING, files: [] });
  const pool = await connect({ maxConnections: 2 });
  const caller = as.apiKey(
    { "production.jobs": ["view", "create", "update"] },
    { pg: pool }
  );
  const input = { ...fire("SN-001", "1"), verdict: "Pass" as const };
  const outs = await Promise.all(
    [1, 2].map(() => recordInspectionResult(caller, input as never))
  );
  for (const out of outs) expect(out).toBeOk();
  expect(new Set(outs.map((o) => unwrap(o).result.id)).size).toBe(1);
  expect(outs.map((o) => unwrap(o).replayed).sort()).toEqual([false, true]);
});

test("results read back across jobs by step key and serial, a page at a time", async ({
  as,
  company
}) => {
  await seatingStep(company, { ...SEATING, files: [] });
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  for (const [serial, position, at] of [
    ["SN-001", "1", "2026-12-01T10:00:00Z"],
    ["SN-001", "2", "2026-12-01T10:01:00Z"],
    ["SN-002", "1", "2026-12-01T10:02:00Z"]
  ] as const) {
    await recordInspectionResult(caller, {
      ...fire(serial, position),
      verdict: "Pass",
      occurredAt: at
    } as never);
  }
  const reader = as.apiKey({ "production.jobs": ["view"] });
  const page1 = await getInspectionResults(reader, {
    stepKey: "seating",
    limit: 2
  } as never);
  expect(unwrap(page1).data.map((r) => [r.serialNumber, r.position])).toEqual([
    ["SN-001", "1"],
    ["SN-001", "2"]
  ]);
  expect(unwrap(page1).data[0]).toMatchObject({
    stepName: "Seat the screws",
    occurredAt: "2026-12-01T10:00:00.000Z"
  });
  const page2 = await getInspectionResults(reader, {
    stepKey: "seating",
    limit: 2,
    cursor: unwrap(page1).nextCursor!
  } as never);
  expect(unwrap(page2)).toMatchObject({
    data: [{ serialNumber: "SN-002" }],
    nextCursor: null
  });

  const bySerial = await getInspectionResults(reader, {
    serialNumber: "SN-002"
  } as never);
  expect(unwrap(bySerial).data).toHaveLength(1);
});

test("results stamped to the microsecond page one at a time without repeating", async ({
  as,
  company
}) => {
  await seatingStep(company, { ...SEATING, files: [] });
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  // What a Python station's datetime.isoformat() sends.
  for (const [position, at] of [
    ["1", "2026-12-01T10:00:00.123456+00:00"],
    ["2", "2026-12-01T10:00:00.456789+00:00"]
  ] as const) {
    await recordInspectionResult(caller, {
      ...fire("SN-001", position),
      verdict: "Pass",
      occurredAt: at
    } as never);
  }
  const reader = as.apiKey({ "production.jobs": ["view"] });
  const seen: (string | null)[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 4; page++) {
    const read = await getInspectionResults(reader, {
      stepKey: "seating",
      limit: 1,
      cursor
    } as never);
    const { data, nextCursor } = unwrap(read);
    seen.push(...data.map((r) => r.position));
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  expect(seen).toEqual(["1", "2"]);
});

test("uploads land in the step's folder, and a file the spec does not name is refused", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const caller = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const refused = await createInspectionResultUploads(caller, {
    target: { serialNumber: "SN-001", stepKey: "seating" },
    files: [{ captureId: "video", fileName: "a.mp4" }]
  } as never);
  expect(refused).toBeRefused({
    category: "validation",
    message: "File 'video' is not part of this step"
  });

  // The signed link itself comes from the storage server, which these
  // databases have none of: check where it would point.
  const resolved = await resolveInspectionTarget(
    company.db,
    company.companyId,
    {
      serialNumber: "SN-001",
      stepKey: "seating"
    }
  );
  expect(resolved.data?.folder).toBe(step.folder);
  expect(
    inspectionUploadPath(step.folder, "SN-001_pos_1_num_1 2026.csv", "abc")
  ).toBe(`${step.folder}/abc-SN-001_pos_1_num_1_2026.csv`);
});

test("results that decide a unit queue the issue of the parts its step owns, and the job issues them once", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  const issued = async () =>
    Number(
      (
        await company.db
          .selectFrom("jobMaterial")
          .select("quantityIssued")
          .where("id", "=", step.materialId)
          .executeTakeFirstOrThrow()
      ).quantityIssued
    );
  const queued = () =>
    receivedEvents({
      companyId: company.companyId,
      jobOperationStepId: step.stepId
    }).filter((e) => e.name === "carbon/step-record-backflush");
  const api = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const raw = await step.upload("b1-raw.csv", "text/csv");
  await recordInspectionResult(
    api,
    fire("SN-002", "1", {
      verdict: "Pass",
      files: [{ captureId: "raw", path: raw }]
    }) as never
  );
  // Undecided: no step record, nothing queued.
  expect(queued()).toEqual([]);

  const raw2 = await step.upload("b2-raw.csv", "text/csv");
  const decided = await recordInspectionResult(
    api,
    fire("SN-002", "2", {
      verdict: "Pass",
      files: [{ captureId: "raw", path: raw2 }]
    }) as never
  );
  expect(unwrap(decided).outcome.passed).toBe(true);
  // The request queues the issue; it issues nothing itself.
  expect(queued()).toHaveLength(1);
  expect(await issued()).toBe(0);

  // The step is the operation's first, so it owns the loose part: one unit's
  // worth (2) is issued, and a retried run issues nothing more.
  const run = <T>(_id: string, fn: () => Promise<T>) => fn();
  const data = queued()[0]!.data as Parameters<typeof backflushStepRecord>[1];
  expect(await backflushStepRecord(company.db, data, run)).toEqual({
    issued: 1,
    failed: []
  });
  expect(await issued()).toBe(2);
  expect(await backflushStepRecord(company.db, data, run)).toEqual({
    issued: 0,
    failed: []
  });
  expect(await issued()).toBe(2);
});

test("a unit that gains a position is undecided again, and its step record is cleared", async ({
  as,
  company
}) => {
  const step = await seatingStep(company, {
    ...SEATING,
    positions: [{ key: "1", label: "Screw 1" }]
  });
  const api = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const raw = await step.upload("g1-raw.csv", "text/csv");
  await recordInspectionResult(
    api,
    fire("SN-002", "1", {
      verdict: "Pass",
      files: [{ captureId: "raw", path: raw }]
    }) as never
  );
  expect(await step.records()).toEqual([
    expect.objectContaining({ index: 1, booleanValue: true })
  ]);

  // The engineer adds screw 2 to the job's step; screw 1 is fired again.
  await company.db
    .updateTable("jobOperationStep")
    .set({ inspectionSpec: SEATING })
    .where("id", "=", step.stepId)
    .execute();
  const raw2 = await step.upload("g2-raw.csv", "text/csv");
  const again = await recordInspectionResult(
    api,
    fire("SN-002", "1", {
      idempotencyKey: "SN-002_pos_1_num_2",
      verdict: "Fail",
      files: [{ captureId: "raw", path: raw2 }]
    }) as never
  );
  expect(unwrap(again).outcome.passed).toBeNull();
  expect(await step.records()).toEqual([]);
});

test("a job without serials names its unit from 1, and a unit outside the operation is refused", async ({
  as,
  company
}) => {
  const step = await seatingStep(company);
  await company.db
    .updateTable("jobMakeMethod")
    .set({ requiresSerialTracking: false })
    .where("id", "=", step.makeMethodId)
    .execute();
  const api = as.apiKey({ "production.jobs": ["view", "create", "update"] });
  const raw = await step.upload("u-raw.csv", "text/csv");
  const send = (key: string, unit?: number) =>
    recordInspectionResult(api, {
      idempotencyKey: key,
      target: { jobId: step.jobId, stepKey: "seating", unit },
      position: "1",
      verdict: "Pass",
      files: [{ captureId: "raw", path: raw }],
      source: "kolver-seating"
    } as never);

  // The operation makes 3: a station must say which.
  expect(await send("u-none")).toBeRefused({
    category: "validation",
    message: "This operation makes 3 units: name the unit, from 1"
  });
  expect(await send("u-4", 4)).toBeRefused({
    category: "validation",
    message: "Unit 4 is not on this operation: it makes 3"
  });
  expect(await send("u-2", 2)).toBeOk();
  expect(await step.results()).toEqual([
    expect.objectContaining({
      position: "1",
      unitIndex: 1,
      trackedEntityId: null
    })
  ]);
});

test("only an Inspection step keeps result settings", async ({ company }) => {
  const step = await seatingStep(company);
  await expect(
    company.db
      .updateTable("jobOperationStep")
      .set({ type: "Task" })
      .where("id", "=", step.stepId)
      .execute()
  ).rejects.toThrow(/jobOperationStep_inspectionSpec_type_check/);
});
