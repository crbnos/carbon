// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from "kysely";
import { describe, expect, it } from "vitest";
import { getTimesheetApprovalView } from "~/modules/projects/projects.service";

type Read = { table: string; calls: [string, unknown[]][] };

// A supabase-js stand-in: records each read and its filters, answers `rows[table]`.
function fakeClient(rows: Record<string, unknown> = {}) {
  const reads: Read[] = [];
  const client = {
    from(table: string) {
      const read: Read = { table, calls: [] };
      reads.push(read);
      const builder: object = new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === "then") {
              return (resolve: (value: unknown) => void) =>
                resolve({ data: rows[table] ?? null, error: null });
            }
            return (...args: unknown[]) => {
              read.calls.push([String(prop), args]);
              return builder;
            };
          }
        }
      );
      return builder;
    }
  };
  return { client: client as never, reads };
}

// A Kysely handle that records each statement and answers `rows`.
function fakeDb(rows: unknown[]) {
  const queries: CompiledQuery[] = [];
  const connection: DatabaseConnection = {
    async executeQuery(query) {
      queries.push(query);
      return { rows: rows as never[] };
    },
    streamQuery() {
      throw new Error("not streamed");
    }
  };
  const idle = async () => undefined;
  const driver: Driver = {
    init: idle,
    acquireConnection: async () => connection,
    beginTransaction: idle,
    commitTransaction: idle,
    rollbackTransaction: idle,
    releaseConnection: idle,
    destroy: idle
  };
  const db = new Kysely<never>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  });
  return { db: db as never, queries };
}

const filters = (read: Read | undefined) =>
  read?.calls.filter(([method]) => method === "eq").map(([, args]) => args);

describe("getTimesheetApprovalView", () => {
  const args = { companyId: "c1", employeeId: "emp1", weekOffset: 0 };

  it("reads the employee's clock-ins as the system, scoped to the company and employee", async () => {
    const caller = fakeClient();
    const system = fakeClient();
    const { db } = fakeDb([]);

    await getTimesheetApprovalView(caller.client, system.client, db, args);

    expect(caller.reads.map((r) => r.table)).not.toContain("timeCardEntry");
    const clockIns = system.reads.filter((r) => r.table === "timeCardEntry");
    expect(clockIns).toHaveLength(1);
    expect(filters(clockIns[0])).toEqual(
      expect.arrayContaining([
        ["employeeId", "emp1"],
        ["companyId", "c1"]
      ])
    );
    // Nothing else is read as the system.
    expect(system.reads.map((r) => r.table)).toEqual(["timeCardEntry"]);
  });

  it("reads the employee's absences in the week, scoped to the company and employee", async () => {
    const caller = fakeClient();
    const system = fakeClient();
    const { db, queries } = fakeDb([{ date: "2026-03-17" }]);

    const view = await getTimesheetApprovalView(
      caller.client,
      system.client,
      db,
      args
    );

    expect(queries).toHaveLength(1);
    const [query] = queries;
    expect(query!.sql).toContain('from "peopleAbsence"');
    expect(query!.sql).toContain('"companyId" = $1');
    expect(query!.sql).toContain('"employeeId" = $2');
    expect(query!.parameters.slice(0, 4)).toEqual([
      "c1",
      "emp1",
      view.week.weekStart,
      view.week.weekEnd
    ]);
    expect(view.absenceDays).toEqual(["2026-03-17"]);
  });
});
