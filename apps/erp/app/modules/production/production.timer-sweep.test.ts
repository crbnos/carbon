// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from "kysely";
import { describe, expect, it } from "vitest";
import { endOpenProductionEventsForJob } from "./production.service";

/** A database that answers every statement with no rows, and keeps their SQL. */
function recordingDb() {
  const statements: string[] = [];
  const db = new Kysely<KyselyDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler()
    },
    log: (event) => {
      if (event.level === "query") statements.push(event.query.sql);
    }
  });
  return { db, statements };
}

describe("endOpenProductionEventsForJob", () => {
  // Deploys are not ordered: the app can run before the pause history's
  // migration. A cancel ends its timers as before, so it reads no pause.
  it("reads no pause history when it ends a cancelled job's timers", async () => {
    const { db, statements } = recordingDb();

    await endOpenProductionEventsForJob(db, {
      jobId: "job_1",
      companyId: "company_1",
      userId: "user_1",
      atPause: false
    });

    expect(statements.some((sql) => sql.includes('"productionEvent"'))).toBe(
      true
    );
    expect(statements.filter((sql) => sql.includes('"jobPause"'))).toEqual([]);
  });
});
