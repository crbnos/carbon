// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  CarbonError,
  createServiceContext
} from "@carbon/api/service-fn.server";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  buildProductionRecord,
  type ProductionRecordData
} from "@carbon/database/production-record";
import {
  hashProductionRecord,
  hashProductionRecordFacts
} from "@carbon/database/production-record-reads";
import { pageClaims } from "@tests/helpers/page-claims";
import {
  type CompiledQuery,
  type DatabaseConnection,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult
} from "kysely";
import { describe, expect, it, vi } from "vitest";
import { confirmProductionRecord } from "~/modules/production/production.server";
import {
  confirmProductionRecordVersion,
  reviewProductionRecordVersion
} from "~/modules/production/production.service";

// The Postgres wire is the boundary: each statement is recorded, and the
// driver answers it with the next scripted result.
class ScriptedDriver extends DummyDriver {
  readonly sent: CompiledQuery[] = [];
  constructor(private readonly results: unknown[][]) {
    super();
  }
  override async acquireConnection(): Promise<DatabaseConnection> {
    return {
      executeQuery: async <R>(
        query: CompiledQuery
      ): Promise<QueryResult<R>> => {
        this.sent.push(query);
        return { rows: (this.results.shift() ?? []) as R[] };
      },
      // oxlint-disable-next-line require-yield -- never streamed
      streamQuery: async function* () {
        throw new Error("not streamed");
      }
    };
  }
}

// A system context over the scripted database: company c1, audit user u1.
function context(db: Kysely<KyselyDatabase>) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: "u1" },
    company: { id: "c1", groupId: "g1" },
    caller: {} as never,
    system: () => ({}) as never,
    pg: () => db,
    kv: () => ({}) as never
  });
}

function database(results: unknown[][]) {
  const driver = new ScriptedDriver(results);
  const db = new Kysely<KyselyDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  });
  return { db, driver };
}

const fixture: ProductionRecordData = {
  company: {
    name: "Demo Works",
    addressLine1: null,
    addressLine2: null,
    city: null,
    stateProvince: null,
    postalCode: null,
    countryCode: null,
    taxId: null,
    vatNumber: null
  },
  job: {
    id: "j1",
    jobId: "J000001",
    status: "Completed",
    quantity: 10,
    quantityComplete: 10,
    unitOfMeasureCode: "EA",
    releasedDate: "2026-03-01T08:00:00.000Z",
    completedDate: "2026-03-02T08:00:00.000Z",
    itemId: "i1",
    itemReadableId: "FG-100",
    itemName: "Widget",
    locationId: "l1",
    locationName: "Main",
    customFieldValues: null
  },
  customFields: [],
  makeMethods: [],
  operations: [],
  events: [],
  materials: [],
  consumed: [],
  mergedReceipts: [],
  returned: [],
  untrackedConsumption: [],
  operationScrap: [],
  materialScrap: [],
  outputs: []
};

const record = buildProductionRecord(fixture, { timeZone: "UTC" });
const live = {
  record,
  hash: hashProductionRecord(record),
  factsHash: hashProductionRecordFacts(fixture)
};
const load = async () => live;

const reviewArgs = {
  jobId: "j1",
  correctionReason: null,
  timeZone: "UTC",
  now: "2026-03-03T08:00:00.000Z"
};

const confirmArgs = {
  jobId: "j1",
  recordId: "r2",
  timeZone: "UTC",
  now: "2026-03-03T08:00:00.000Z"
};

const startsWith = (query: CompiledQuery, verb: string) =>
  query.sql.trimStart().toLowerCase().startsWith(verb);

describe("reviewProductionRecordVersion", () => {
  it("1. refuses a Job still In Progress", async () => {
    const { db, driver } = database([[{ id: "j1", status: "In Progress" }]]);
    const result = await reviewProductionRecordVersion(
      context(db),
      reviewArgs,
      load
    );
    expect(result).toBeInstanceOf(CarbonError);
    expect(result).toMatchObject({ category: "rule" });
    expect(driver.sent.length).toBe(1);
    expect(driver.sent[0]!.sql).toContain("for update");
    expect(driver.sent[0]!.parameters).toEqual(
      expect.arrayContaining(["j1", "c1"])
    );
  });

  it("9. reviews a Closed Job, which can no longer be reopened", async () => {
    const { db, driver } = database([
      [{ id: "j1", status: "Closed" }],
      [],
      [{ id: "r1" }]
    ]);
    const result = await reviewProductionRecordVersion(
      context(db),
      reviewArgs,
      load
    );
    expect(result).toEqual({ recordId: "r1", version: 1 });
    expect(driver.sent.some((query) => startsWith(query, "insert"))).toBe(true);
  });

  it("2. refuses a correction with no reason", async () => {
    const { db, driver } = database([
      [{ id: "j1", status: "Completed" }],
      [{ id: "r1", version: 1, status: "Confirmed", correctionReason: null }]
    ]);
    const result = await reviewProductionRecordVersion(
      context(db),
      reviewArgs,
      load
    );
    expect(result).toMatchObject({ category: "validation" });
    expect(driver.sent.some((query) => startsWith(query, "insert"))).toBe(
      false
    );
  });
});

describe("confirmProductionRecordVersion", () => {
  const reviewedRow = (snapshotHash: string, factsHash: string) => [
    [{ id: "j1", status: "Completed" }],
    [{ id: "r2", version: 2, status: "Reviewed", snapshotHash, factsHash }]
  ];
  const liveHash = () => live.hash;

  it("refuses a Job reopened since the review", async () => {
    // Status is not one of the facts, so only the locked read can catch it.
    const loadSpy = vi.fn(load);
    const { db, driver } = database([[{ id: "j1", status: "In Progress" }]]);
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: liveHash() },
      loadSpy
    );
    expect(result).toBeInstanceOf(CarbonError);
    expect(result).toMatchObject({ category: "rule" });
    expect(driver.sent.length).toBe(1);
    expect(driver.sent[0]!.sql).toMatch(/from "job".*for update/);
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it("3. refuses when the Job changed since the review", async () => {
    const { db, driver } = database(
      reviewedRow("not-the-hash", "facts-before-the-change")
    );
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: "not-the-hash" },
      load
    );
    expect(result).toMatchObject({
      category: "conflict",
      message: "The Job changed since the review. Review it again."
    });
    expect(driver.sent.some((query) => startsWith(query, "update"))).toBe(
      false
    );
  });

  it("confirms when only names changed since the review", async () => {
    // A rename moves the snapshot's hash, not the facts the Job owns.
    const { db } = database([
      ...reviewedRow("hash-before-a-rename", live.factsHash),
      [],
      [{ id: "r2" }]
    ]);
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: "hash-before-a-rename" },
      load
    );
    expect(result).toEqual({ recordId: "r2", version: 2 });
  });

  it("4. names the from-state of every status write", async () => {
    const hash = liveHash();
    const { db, driver } = database([
      ...reviewedRow(hash, live.factsHash),
      [],
      [{ id: "r2" }]
    ]);
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: hash },
      load
    );
    expect(result).toEqual({ recordId: "r2", version: 2 });

    // Job first, then the record: the order Review locks in.
    expect(driver.sent[0]!.sql).toMatch(/from "job".*for update/);
    expect(driver.sent[1]!.sql).toMatch(/from "productionRecord".*for update/);

    // The hash the confirmer saw is in the write itself, so a Review that
    // commits after the check makes the write match no row.
    const confirm = driver.sent.at(-1)!;
    expect(confirm.sql).toContain('"status" in ($8)');
    expect(confirm.sql).toContain('"snapshotHash" = $9');
    expect(confirm.parameters).toEqual([
      "Confirmed",
      "u1",
      confirmArgs.now,
      "u1",
      confirmArgs.now,
      "r2",
      "c1",
      "Reviewed",
      hash
    ]);
    // Scoped to this job's Confirmed version: without the jobId predicate it
    // would supersede every Confirmed record of the company.
    const supersede = driver.sent.at(-2)!;
    expect(supersede.sql).toContain('"companyId" = $4');
    expect(supersede.sql).toContain('"jobId" = $5');
    expect(supersede.sql).toContain('"status" in ($6)');
    expect(supersede.parameters).toEqual([
      "Superseded",
      "u1",
      confirmArgs.now,
      "c1",
      "j1",
      "Confirmed"
    ]);
  });

  it("6. refuses when the version was reviewed again since the page loaded", async () => {
    // The newer snapshot matches the live data, so only the expected-hash check
    // stops a confirm of content the confirmer never saw.
    const loadSpy = vi.fn(load);
    const { db, driver } = database(reviewedRow(liveHash(), live.factsHash));
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: "hash-on-screen" },
      loadSpy
    );
    expect(result).toMatchObject({
      category: "conflict",
      message:
        "The production record changed since you opened it. Reload the page."
    });
    expect(loadSpy).not.toHaveBeenCalled();
    expect(driver.sent.some((query) => startsWith(query, "update"))).toBe(
      false
    );
  });

  it("8. refuses when the final write matches no row", async () => {
    const hash = liveHash();
    const { db } = database([...reviewedRow(hash, live.factsHash), [], []]);
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: hash },
      load
    );
    expect(result).toMatchObject({
      category: "conflict",
      message: "The production record changed. Reload the page."
    });
  });

  it("7. refuses a record of another job", async () => {
    // The record exists but belongs to another job: the locked read, scoped by
    // the URL's job, finds nothing.
    const { db, driver } = database([[{ id: "j1", status: "Completed" }], []]);
    const result = await confirmProductionRecordVersion(
      context(db),
      { ...confirmArgs, expectedHash: liveHash() },
      load
    );
    expect(result).toMatchObject({
      category: "notFound",
      message: "The production record could not be found."
    });
    expect(driver.sent.length).toBe(2);
    expect(driver.sent[1]!.sql).toContain('"jobId" = $2');
    expect(driver.sent[1]!.sql).toContain("for update");
    expect(driver.sent[1]!.parameters).toEqual(["r2", "j1", "c1"]);
  });
});

describe("confirmProductionRecord", () => {
  it("5. refuses a caller without Full on Jobs", async () => {
    const context = createServiceContext({
      actor: {
        type: "user",
        role: "employee",
        userId: "u1",
        permissions: pageClaims({
          production: {
            view: ["c1"],
            create: ["c1"],
            update: ["c1"],
            delete: []
          }
        })
      },
      company: { id: "c1", groupId: "g1" },
      caller: {} as never,
      system: () => ({}) as never,
      pg: () => {
        throw new Error("a refused confirm never opens a transaction");
      },
      kv: () => ({}) as never
    });
    const result = await confirmProductionRecord(context, {
      jobId: "j1",
      recordId: "r1",
      snapshotHash: "h"
    });
    expect(result.error?.category).toBe("forbidden");
  });
});
