// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// The save of a location's schedule run: what it replaces, what a person or
// another company keeps, and when an older run saves nothing.

import type { KyselyDatabase } from "@carbon/database/client";
import type { Insertable } from "kysely";
import { afterEach, beforeEach, describe, expect } from "vitest";
import { persistLocationWrites } from "@packages/planning/src/scheduling/persist-location";
import type { JobWrites } from "@packages/planning/src/scheduling/run-overlay";
import {
  alwaysPostFixture,
  type Fixture,
  jobFixture,
  seed,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { databaseTest, hasLocalDatabase } from "./fixtures/local-database";

const RUN = "2289-01-05T10:00:00.000000Z";
const HOUR = 3_600_000;

type Job = Awaited<ReturnType<typeof jobFixture>>;
type Reservation = Insertable<KyselyDatabase["capacityReservation"]>;

let f: Fixture;
let other: Fixture;
let job: Job;
let theirs: Job;
let workCenterId: string;

/** A run's writes for one job: its operation placed and reserved, ready. */
const writes = (
  of: Job,
  overrides: Partial<JobWrites> = {}
): JobWrites => ({
  jobId: of.jobId,
  jobStatus: "Ready",
  materialLinks: [],
  dependencies: null,
  readyOperationIds: [of.operationId],
  placements: [{ id: of.operationId, placement: { priority: 7 } }],
  reservations: [
    {
      resourceKind: "WorkCenter",
      resourceId: workCenterId,
      operationId: of.operationId,
      startAt: 0,
      endAt: HOUR
    }
  ],
  projectedCompletionAt: "2289-01-06T10:00:00.000Z",
  ...overrides
});

const save = (
  jobs: JobWrites[],
  options: { runStartedAt?: string; failedJobIds?: string[] } = {}
) =>
  persistLocationWrites(
    f.db,
    jobs,
    {
      companyId: f.companyId,
      userId: USER,
      locationId: f.locationId,
      runStartedAt: options.runStartedAt ?? RUN
    },
    options.failedJobIds
  );

/** A reservation stored by an earlier run, named by its note. */
const reserve = (note: string, of: Job, row: Partial<Reservation> = {}) =>
  f.db
    .insertInto("capacityReservation")
    .values({
      resourceKind: "WorkCenter",
      resourceId: workCenterId,
      operationId: of.operationId,
      jobId: of.jobId,
      startAt: "2289-01-01T00:00:00Z",
      endAt: "2289-01-01T01:00:00Z",
      scheduleNote: note,
      companyId: f.companyId,
      createdBy: USER,
      ...row
    })
    .execute();

async function reservationNotes() {
  const rows = await f.db
    .selectFrom("capacityReservation")
    .select("scheduleNote")
    .where("companyId", "in", [f.companyId, other.companyId])
    .execute();
  return rows.map((row) => row.scheduleNote ?? "this run").sort();
}

/** What the run may write of a job: its forecast and stale mark, its
 *  operation, and the operation its material is linked to. */
async function stored(of: Job) {
  const { projectedCompletionAt, ...mark } = await f.db
    .selectFrom("job")
    .select([
      "projectedCompletionAt",
      "scheduleOutdatedReason",
      "scheduleOutdatedAt"
    ])
    .where("id", "=", of.jobId)
    .executeTakeFirstOrThrow();
  const operation = await f.db
    .selectFrom("jobOperation")
    .select(["status", "priority"])
    .where("id", "=", of.operationId)
    .executeTakeFirstOrThrow();
  const material = await f.db
    .selectFrom("jobMaterial")
    .select("jobOperationId")
    .where("id", "=", of.materialId)
    .executeTakeFirstOrThrow();
  const dependencies = await f.db
    .selectFrom("jobOperationDependency")
    .select(["operationId", "dependsOnId"])
    .where("jobId", "=", of.jobId)
    .orderBy("operationId")
    .execute();
  return {
    planned: projectedCompletionAt !== null,
    staleReason: mark.scheduleOutdatedReason,
    stale: mark.scheduleOutdatedAt !== null,
    ...operation,
    materialLink: material.jobOperationId,
    dependencies
  };
}

const markStale = (of: Job, at: string | null) =>
  f.db
    .updateTable("job")
    .set({
      scheduleOutdatedReason: "Quantity changed",
      scheduleOutdatedAt: at
    })
    .where("id", "=", of.jobId)
    .execute();

describe.skipIf(!hasLocalDatabase)("persistLocationWrites", () => {
  beforeEach(async () => {
    f = await alwaysPostFixture();
    other = await alwaysPostFixture();
    job = await jobFixture(f);
    theirs = await jobFixture(other);
    workCenterId = await workCenterFixture(f);
  });

  afterEach(async () => {
    await other.cleanup();
    await f.cleanup();
  });

  databaseTest(
    "writes the jobs' plan and replaces their reservations, a failed job's too",
    async () => {
      const failed = await jobFixture(f, "failed");
      const untouched = await jobFixture(f, "untouched");
      await reserve("replaced", job);
      await reserve("failed job's", failed);
      await reserve("another job's", untouched);
      await reserve("scenario's", job, { scenarioId: "what-if" });

      const result = await save(
        [
          writes(job, {
            materialLinks: [
              { materialId: job.materialId, jobOperationId: failed.operationId }
            ]
          })
        ],
        { failedJobIds: [failed.jobId] }
      );

      expect(result).toEqual({ skipped: false });
      expect(await reservationNotes()).toEqual([
        "another job's",
        "scenario's",
        "this run"
      ]);
      expect(await stored(job)).toMatchObject({
        planned: true,
        status: "Ready",
        priority: 7,
        materialLink: failed.operationId
      });
    }
  );

  // A member job's run must never destroy the batch's own reservation.
  databaseTest("keeps a batch's reservation", async () => {
    const { processId } = await f.db
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", job.operationId)
      .executeTakeFirstOrThrow();
    const batch = await f.db
      .insertInto("jobOperationBatch")
      .values({
        readableId: "BATCH-1",
        processId,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await reserve("batch's", job, { jobOperationBatchId: batch.id });

    await save([writes(job)]);

    expect(await reservationNotes()).toEqual(["batch's", "this run"]);
  });

  databaseTest("never writes another company's rows", async () => {
    await markStale(theirs, "2289-01-05T09:00:00Z");
    // theirs on their own job, and theirs on the run's job
    await reserve("theirs", theirs, { companyId: other.companyId });
    await reserve("theirs, on this job", job, { companyId: other.companyId });
    const before = await stored(theirs);

    await save(
      [
        writes(theirs, {
          reservations: [],
          materialLinks: [
            { materialId: theirs.materialId, jobOperationId: job.operationId }
          ]
        }),
        writes(job)
      ],
      { failedJobIds: [theirs.jobId] }
    );

    expect(await stored(theirs)).toEqual(before);
    expect(await reservationNotes()).toEqual([
      "theirs",
      "theirs, on this job",
      "this run"
    ]);
  });

  databaseTest(
    "rebuilds a job's dependencies and keeps its rework's and another company's",
    async () => {
      const operation = async (description: string) => {
        const row = await f.db
          .insertInto("jobOperation")
          .columns([
            "jobId",
            "jobMakeMethodId",
            "processId",
            "description",
            "companyId",
            "createdBy"
          ])
          .expression((eb) =>
            eb
              .selectFrom("jobOperation")
              .select([
                "jobId",
                "jobMakeMethodId",
                "processId",
                eb.val(description).as("description"),
                "companyId",
                "createdBy"
              ])
              .where("id", "=", job.operationId)
          )
          .returning("id")
          .executeTakeFirstOrThrow();
        return row.id;
      };
      const [a, b, rework] = [
        job.operationId,
        await operation("second"),
        await operation("rework")
      ];
      const edge = (operationId: string, dependsOnId: string) => ({
        operationId,
        dependsOnId
      });
      await f.db
        .insertInto("jobOperationDependency")
        .values(
          [
            { ...edge(a, b), companyId: f.companyId },
            { ...edge(rework, a), companyId: f.companyId },
            { ...edge(a, rework), companyId: f.companyId },
            { ...edge(b, rework), companyId: other.companyId }
          ].map((row) => ({ ...row, jobId: job.jobId }))
        )
        .execute();

      const plan = { reworkOpIds: [rework], edges: [edge(b, a)] };
      await save([writes(job, { dependencies: plan })]);
      const { dependencies } = await stored(job);
      expect(dependencies).toHaveLength(4);
      expect(dependencies).toEqual(
        expect.arrayContaining([
          edge(b, a),
          edge(rework, a),
          edge(a, rework),
          edge(b, rework)
        ])
      );

      // with no rework, every edge is the run's to replace
      await save([
        writes(job, { dependencies: { reworkOpIds: [], edges: [] } })
      ]);
      expect((await stored(job)).dependencies).toEqual([edge(b, rework)]);
    }
  );

  for (const status of [
    "Done",
    "Canceled",
    "In Progress",
    "Paused"
  ] as const) {
    databaseTest(`never re-opens a ${status} operation`, async () => {
      await seed(f, (trx) =>
        trx
          .updateTable("jobOperation")
          .set({ status })
          .where("id", "=", job.operationId)
          .execute()
      );
      await save([writes(job)]);
      expect(await stored(job)).toMatchObject({ status, priority: 7 });
    });
  }

  for (const [name, markedAt, stale] of [
    ["clears a stale mark stamped before the run started", "09:59:59", false],
    ["keeps one stamped after the run started", "10:00:01", true]
  ] as const) {
    databaseTest(name, async () => {
      await markStale(job, `2289-01-05T${markedAt}Z`);
      await save([writes(job)]);
      expect(await stored(job)).toMatchObject({
        planned: true,
        stale,
        staleReason: stale ? "Quantity changed" : null
      });
    });
  }

  databaseTest(
    "a run that started earlier than the last one saved writes nothing",
    async () => {
      // a run with no jobs still records its start
      expect(await save([])).toEqual({ skipped: false });
      await reserve("newer run's", job);
      const before = await stored(job);

      const older = "2289-01-05T09:59:59.999999Z";
      expect(await save([writes(job)], { runStartedAt: older })).toEqual({
        skipped: true
      });
      expect(await stored(job)).toEqual(before);
      expect(await reservationNotes()).toEqual(["newer run's"]);

      const newer = "2289-01-05T10:00:00.000001Z";
      expect(await save([writes(job)], { runStartedAt: newer })).toEqual({
        skipped: false
      });
      expect(await reservationNotes()).toEqual(["this run"]);
    }
  );

  databaseTest(
    "another location's or company's newer run does not stop this one",
    async () => {
      const newer = "2289-01-05T11:00:00Z";
      await f.db
        .insertInto("locationScheduleRun")
        .values([
          {
            locationId: f.otherLocationId,
            companyId: f.companyId,
            lastRunStartedAt: newer
          },
          {
            locationId: f.locationId,
            companyId: other.companyId,
            lastRunStartedAt: newer
          }
        ])
        .execute();
      expect(await save([writes(job)])).toEqual({ skipped: false });
    }
  );
});
