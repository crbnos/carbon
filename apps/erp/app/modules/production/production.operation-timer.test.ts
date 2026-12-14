// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Shop-floor time belongs to the person who did the work. The API's timer
// Start and End run only for the caller's own sign-in; a key acts as its
// creator, who did not do the work.

import type { Actor } from "@carbon/api/service-fn.server";
import { pageClaims } from "@tests/helpers/page-claims";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  endOperationTimer,
  startOperationTimer
} from "~/modules/production/production.server";

const permissions = pageClaims({
  production: { view: ["c1"], create: ["c1"], update: ["c1"], delete: [] }
});

type Row = Record<string, unknown>;

/** An in-memory client: keeps rows per table, applies the filters a query names, and records every table it touches and every write. */
function rowsClient(tables: Record<string, Row[]>) {
  const touched: string[] = [];
  const writes: { table: string; op: string; values: unknown }[] = [];
  const client = {
    from(table: string) {
      touched.push(table);
      let rows = [...(tables[table] ?? [])];
      let shape: "many" | "maybe" | "one" = "many";
      const query: Record<string, unknown> = {};
      const chain = () => query;
      for (const method of ["select", "order", "limit"]) query[method] = chain;
      query.eq = (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] === value);
        return query;
      };
      query.is = (column: string, value: unknown) => {
        rows = rows.filter((row) => (row[column] ?? null) === value);
        return query;
      };
      query.in = (column: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[column]));
        return query;
      };
      query.neq = (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] !== value);
        return query;
      };
      // Paged reads (`fetchAllByIds`) ask for one page at a time.
      query.range = (from: number, to: number) => {
        rows = rows.slice(from, to + 1);
        return query;
      };
      for (const op of ["insert", "update"]) {
        query[op] = (values: Row) => {
          writes.push({ table, op, values });
          if (op === "insert") rows = [{ id: `${table}_new`, ...values }];
          return query;
        };
      }
      query.maybeSingle = () => {
        shape = "maybe";
        return query;
      };
      query.single = () => {
        shape = "one";
        return query;
      };
      query.then = (resolve: (value: unknown) => void) =>
        resolve({
          data: shape === "many" ? rows : (rows[0] ?? null),
          error: null
        });
      return query;
    }
  };
  /** The Start's insert runs over Kysely in a transaction: the same tables, the same write log. */
  const query = (table: string, op: "select" | "insert") => {
    touched.push(table);
    const where: [string, unknown][] = [];
    let values: unknown;
    let withJob = false;
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "returning", "orderBy", "forNoKeyUpdate"]) {
      builder[method] = () => builder;
    }
    builder.innerJoin = (other: string) => {
      withJob = other === "job";
      return builder;
    };
    builder.where = (column: string, _operator: string, value: unknown) => {
      where.push([column.replace(/^\w+\./, ""), value]);
      return builder;
    };
    builder.values = (row: unknown) => {
      values = row;
      return builder;
    };
    const run = async (): Promise<Row[]> => {
      if (op === "insert") {
        writes.push({ table, op, values });
        return [{ id: `${table}_new` }];
      }
      const rows = (tables[table] ?? []).filter((row) =>
        where.every(([column, value]) =>
          Array.isArray(value)
            ? value.includes(row[column])
            : row[column] === value
        )
      );
      return withJob
        ? rows.map((row) => ({
            jobOperationId: row.id,
            jobOperationBatchId: row.jobOperationBatchId ?? null,
            jobStatus:
              tables.job?.find((job) => job.id === row.jobId)?.status ?? null
          }))
        : rows;
    };
    builder.execute = run;
    builder.executeTakeFirstOrThrow = async () => {
      const [row] = await run();
      if (!row) throw new Error(`No ${table} row`);
      return row;
    };
    return builder;
  };
  const db = {
    transaction: () => ({
      execute: (work: (trx: unknown) => unknown) => work(db)
    }),
    selectFrom: (table: string) => query(table, "select"),
    insertInto: (table: string) => query(table, "insert")
  };
  return { client, db, touched, writes };
}

const contextAs = (actor: Actor, client: unknown, db?: unknown) =>
  testContext({
    actor,
    company: { id: "c1", groupId: "g1" },
    caller: client,
    system: client,
    ...(db ? { pg: db } : {})
  });

const apiKey: Actor = { type: "apiKey", createdBy: "u1", permissions };
const system: Actor = { type: "system", onBehalfOf: "u1" };
const user: Actor = {
  type: "user",
  userId: "u1",
  role: "employee",
  permissions
};

/** One untracked operation of job j1, whose status is `jobStatus`. */
const released = (jobStatus = "Ready") => ({
  jobOperation: [
    {
      id: "op1",
      companyId: "c1",
      jobId: "j1",
      operationType: "Operation",
      jobOperationBatchId: null,
      workCenterId: null,
      processId: null,
      status: "Ready",
      priors: []
    }
  ],
  job: [{ id: "j1", companyId: "c1", status: jobStatus }]
});

describe("the API's shop-floor timer", () => {
  it.each([
    ["an API key", apiKey],
    ["the system", system]
  ])("refuses a Start from %s before reading anything", async (_, actor) => {
    const { client, touched } = rowsClient({});
    const result = await startOperationTimer(contextAs(actor, client), {
      jobOperationId: "op1",
      type: "Labor"
    });
    expect(result).toBeRefused({ category: "forbidden" });
    expect(touched).toEqual([]);
  });

  it.each([
    ["an API key", apiKey],
    ["the system", system]
  ])("refuses an End from %s before reading anything", async (_, actor) => {
    const { client, touched } = rowsClient({});
    const result = await endOperationTimer(contextAs(actor, client), {
      productionEventId: "ev1"
    });
    expect(result).toBeRefused({ category: "forbidden" });
    expect(touched).toEqual([]);
  });

  it("runs a signed-in user's Start through the floor rule", async () => {
    const { client, touched } = rowsClient(released("Planned"));
    const result = await startOperationTimer(contextAs(user, client), {
      jobOperationId: "op1",
      type: "Labor"
    });
    expect(result).toBeRefused({ category: "rule" });
    expect(touched).toContain("job");
    expect(touched).not.toContain("productionEvent");
  });

  it("records a signed-in user's time against that user", async () => {
    const { client, db, writes } = rowsClient(released());
    const result = await startOperationTimer(contextAs(user, client, db), {
      jobOperationId: "op1",
      type: "Labor"
    });
    expect(result).toBeOk();
    expect(
      writes.filter((w) => w.table === "productionEvent" && w.op === "insert")
    ).toEqual([
      {
        table: "productionEvent",
        op: "insert",
        values: expect.objectContaining({
          jobOperationId: "op1",
          type: "Labor",
          employeeId: "u1",
          createdBy: "u1",
          companyId: "c1"
        })
      }
    ]);
  });

  // Batch completion closes and costs only the events tagged with its batch.
  it.each([
    ["Active", "bat1"],
    ["Completing", "bat1"],
    ["Completed", undefined]
  ])("tags a Start on a member of a %s batch with %s", async (status, tag) => {
    const tables = released("Planned");
    tables.jobOperation[0]!.jobOperationBatchId = "bat1" as never;
    const { client, db, writes } = rowsClient({
      ...tables,
      jobOperationBatch: [{ id: "bat1", companyId: "c1", status }]
    });
    const result = await startOperationTimer(contextAs(user, client, db), {
      jobOperationId: "op1",
      type: "Labor"
    });
    expect(result).toBeOk();
    const insert = writes.find(
      (w) => w.table === "productionEvent" && w.op === "insert"
    );
    expect((insert?.values as Row).jobOperationBatchId).toBe(tag);
  });

  it("starts an out-of-order operation under Warn and returns the warning", async () => {
    const tables = released();
    tables.jobOperation.push({
      id: "op0",
      companyId: "c1",
      description: "Deburr",
      order: 1,
      status: "Ready"
    } as never);
    const { client, db } = rowsClient({
      ...tables,
      companySettings: [{ id: "c1", stepOrderPolicy: "Warn" }],
      jobOperationDependency: [
        { operationId: "op1", dependsOnId: "op0", companyId: "c1" }
      ]
    });
    const result = await startOperationTimer(contextAs(user, client, db), {
      jobOperationId: "op1",
      type: "Labor"
    });
    expect(result).toBeOk(
      expect.objectContaining({
        warning: 'Started before "Deburr" was finished'
      })
    );
  });

  it("leaves a Start on an unbatched operation untagged", async () => {
    const { client, db, writes } = rowsClient(released());
    await startOperationTimer(contextAs(user, client, db), {
      jobOperationId: "op1",
      type: "Labor"
    });
    const insert = writes.find(
      (w) => w.table === "productionEvent" && w.op === "insert"
    );
    expect((insert?.values as Row).jobOperationBatchId).toBeUndefined();
  });
});
