// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from "kysely";
import { describe, expect, it } from "vitest";
import {
  endOpenProductionEventsForJob,
  pauseJobAndStopTimers
} from "./production.service";

/** A database that answers every statement with one In Progress row, and
 *  keeps their SQL. */
function recordingDb() {
  const statements: string[] = [];
  const row = {
    status: "In Progress",
    id: "row_1",
    workCenterId: null,
    at: "2026-12-14 10:00:00.123456+00"
  };
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => ({
      executeQuery: async () => ({ rows: [row] as never[] }),
      async *streamQuery() {
        yield* [];
      }
    }),
    beginTransaction: async () => undefined,
    commitTransaction: async () => undefined,
    rollbackTransaction: async () => undefined,
    releaseConnection: async () => undefined,
    destroy: async () => undefined
  };
  const db = new Kysely<KyselyDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler()
    },
    log: (event) => {
      if (event.level === "query") statements.push(event.query.sql);
    }
  });
  return { db, statements };
}

const job = { jobId: "job_1", companyId: "company_1", userId: "user_1" };

describe("ending a job's timers", () => {
  // Deploys are not ordered: the app can run before the pause history's
  // migration, so neither a pause nor a cancel reads it to end a timer.
  it.each([
    {
      sweep: "a pause",
      run: (db: Kysely<KyselyDatabase>) =>
        pauseJobAndStopTimers(db, {
          ...job,
          from: ["Ready", "In Progress"],
          confirmed: true
        })
    },
    {
      sweep: "a cancel",
      run: (db: Kysely<KyselyDatabase>) =>
        endOpenProductionEventsForJob(db, job)
    }
  ])("$sweep ends them without reading the pause history", async ({ run }) => {
    const { db, statements } = recordingDb();

    await run(db);

    expect(
      statements.some((sql) => sql.startsWith('update "productionEvent"'))
    ).toBe(true);
    expect(statements.filter((sql) => sql.includes('"jobPause"'))).toEqual([]);
  });
});
