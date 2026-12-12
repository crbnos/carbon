// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Result as QueryResult,
  toDatabaseError
} from "@carbon/database/postgrest";
import { getLogger } from "@carbon/logger";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { rowRule } from "./permissions";
import { InternalFailure, isServiceError, RuleRefusal } from "./refusal";
import {
  type Actor,
  createServiceContext,
  dataOrThrow,
  defineServiceFn,
  type RouteResult,
  toPublicResult,
  toResult
} from "./service-fn.server";
import { unwrap } from "./service-tools.server";

const productionView = {
  "production.jobs": { view: ["company-1"], create: [], update: [], delete: [] }
};

const contextWith = (
  pg: unknown,
  actor: Actor = {
    type: "apiKey",
    createdBy: "user-1",
    permissions: productionView
  }
) =>
  createServiceContext({
    actor,
    company: { id: "company-1", groupId: "group-1" },
    caller: {} as never,
    system: () => ({}) as never,
    pg: () => pg as never,
    kv: () => ({}) as never
  });

const ctx = contextWith({});

describe("defineServiceFn", () => {
  const divide = defineServiceFn({
    input: z.object({ by: z.number().default(2) }),
    permission: { "production.jobs": "View" },
    async run(ctx, { by }) {
      if (by === 0)
        return new RuleRefusal({ message: "Cannot divide by zero" });
      if (by < 0) throw new Error("negative");
      return { result: 10 / by };
    }
  });

  it("turns a throw into an internal error and withholds its message", async () => {
    const { error } = toResult(await divide(ctx, { by: -1 }));
    expect(error).toMatchObject({
      category: "internal",
      message: "Something went wrong"
    });
  });

  it("refuses input the schema rejects without running", async () => {
    const { error } = toResult(await divide(ctx, { by: "two" as never }));
    expect(error?.category).toBe("validation");
  });
});

describe("the gate", () => {
  const accountingDelete = defineServiceFn({
    input: z.object({}),
    permission: { "accounting.journalEntries": "Full" },
    async run() {
      return "deleted";
    }
  });
  const outerOfAccounting = defineServiceFn({
    input: z.object({}),
    permission: { "production.jobs": "View" },
    async run(ctx) {
      return accountingDelete(ctx, {});
    }
  });
  const user = (permissions = {}): Actor => ({
    type: "user",
    role: "employee",
    userId: "user-1",
    permissions
  });

  it("does not check a call made from inside another service function", async () => {
    const { data } = toResult(
      await outerOfAccounting(contextWith({}, user(productionView)), {})
    );
    expect(data).toBe("deleted");
  });

  it("admits any employee of the company to an employee read, grants or none", async () => {
    const open = defineServiceFn({
      input: z.object({}),
      permission: "employee",
      async run() {
        return "ok";
      }
    });
    // The role is the user's role in this company: membership is proven.
    expect(toResult(await open(contextWith({}, user()), {})).data).toBe("ok");
    expect(
      toResult(await open(contextWith({}, user(productionView)), {})).data
    ).toBe("ok");
    const noRole: Actor = { ...user(productionView), role: null } as Actor;
    expect(
      toResult(await open(contextWith({}, noRole), {})).error?.category
    ).toBe("forbidden");
  });
});

// What the rows say, and whose company they are in, is in the ERP's database
// tests (service-fn-row-rule.test.ts). Here a read of the database fails.
const noDatabase = {
  selectFrom: () => {
    throw new Error("read the database");
  }
};

describe("the gate on a row rule", () => {
  const user: Actor = {
    type: "user",
    role: "employee",
    userId: "user-1",
    permissions: {
      "parts.tools": {
        view: ["company-1"],
        create: ["company-1"],
        update: ["company-1"],
        delete: []
      }
    }
  };
  it("refuses an empty id list as invalid input, before reading", async () => {
    const setCosts = defineServiceFn({
      input: z.object({ ids: z.array(z.string()) }),
      permission: rowRule("item", "Edit", { id: "ids" }),
      async run() {
        return "ran";
      }
    });
    const { error } = toResult(
      await setCosts(contextWith(noDatabase, user), {
        ids: []
      })
    );
    expect(error?.category).toBe("validation");
  });
});

describe("toResult", () => {
  it("passes a value through", () => {
    expect(toResult(QueryResult.ok(1))).toEqual({
      data: 1,
      error: null
    });
  });
});

describe("toPublicResult", () => {
  it("sends an internal error as a generic message, without its cause's text", () => {
    const error = new InternalFailure({
      message: "Failed to update the task",
      cause: {
        code: "P0001",
        message: 'relation "nonConformanceActionTask" is locked'
      }
    });
    expect(toPublicResult(QueryResult.err(error))).toEqual({
      data: null,
      error: {
        category: "internal",
        message: "Something went wrong",
        status: 500,
        code: "Internal"
      }
    });
  });

  it("keeps a refusal's own message", () => {
    const error = new RuleRefusal({
      message: "Issue has been closed already. Unable to make changes"
    });
    expect(toPublicResult(QueryResult.err(error))).toEqual({
      data: null,
      error: {
        category: "rule",
        message: "Issue has been closed already. Unable to make changes",
        status: 422,
        code: "Rule"
      }
    });
  });
});

describe("an internal failure's reason", () => {
  const failing = (cause: unknown) =>
    defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        return new InternalFailure({
          message: "Failed to update the purchase order",
          cause: cause
        });
      }
    });

  it("splits a database refusal into its title and reason, message unchanged", async () => {
    const update = failing({
      code: "23505",
      details: 'Key ("readableId")=(PO-1) already exists.'
    });
    const { error } = toResult(await update(ctx, {}));
    expect({ data: null, error }).toEqual({
      data: null,
      error: {
        category: "conflict",
        status: 409,
        code: "Conflict",
        message:
          'Failed to update the purchase order: A record with this "readableId" already exists.',
        title: "Failed to update the purchase order",
        reason: { code: "duplicate", values: { columns: '"readableId"' } }
      }
    });
  });

  it("refuses a trigger's RAISE as a rule, its text the reason", async () => {
    const update = failing({
      code: "P0001",
      message: "Accounting period is closed"
    });
    const { error } = toResult(await update(ctx, {}));
    expect({ data: null, error }).toEqual({
      data: null,
      error: {
        category: "rule",
        status: 422,
        code: "Rule",
        message:
          "Failed to update the purchase order: Accounting period is closed",
        title: "Failed to update the purchase order",
        reason: { code: "raw", values: { text: "Accounting period is closed" } }
      }
    });
  });
});

describe("ctx.db", () => {
  // A Supabase client whose requests carry `key`, so a test can tell them apart.
  const clientWith = (key: string, sent: string[]) =>
    createClient("http://postgrest.test", key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (_input, init) => {
          sent.push(new Headers(init?.headers).get("apikey") ?? "");
          return new Response("[]", {
            headers: { "content-type": "application/json" }
          });
        }
      }
    });

  it("queries as the caller, through the caller's client", async () => {
    const sent: string[] = [];
    const ctx = createServiceContext({
      actor: { type: "apiKey", createdBy: "user-1", permissions: {} },
      company: { id: "company-1", groupId: "group-1" },
      caller: clientWith("caller", sent) as never,
      system: () => clientWith("system", sent) as never,
      pg: () => ({}) as never,
      kv: () => ({}) as never
    });

    await ctx.db.from("unitOfMeasure").select("id");

    expect(sent).toEqual(["caller"]);
    expect(ctx.db).toBe(ctx.db);
  });
});

describe("a body that returns a query's Result", () => {
  const returning = <R>(result: R) =>
    defineServiceFn({
      input: z.object({}),
      permission: {},
      async run() {
        return result;
      }
    });

  const unwrapping = (error: unknown) =>
    defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        return unwrap(ctx, { data: null, error });
      }
    });

  it("gives an Ok's value as the data", async () => {
    const read = returning(QueryResult.ok({ id: "u1" }));
    expectTypeOf<
      RouteResult<Awaited<ReturnType<typeof read>>>["data"]
    >().toEqualTypeOf<{ id: string } | null>();
    expect(toResult(await read(ctx, {}))).toEqual({
      data: { id: "u1" },
      error: null
    });
  });

  // The refusal a caller sees does not change when a building block moves
  // from `{ data, error }` to a Result.
  it.each([
    [
      "a duplicate",
      {
        code: "23505",
        details: "Key (code)=(EA) already exists.",
        message:
          'duplicate key value violates unique constraint "unitOfMeasure_code_key"'
      },
      true
    ],
    [
      "a read with no row",
      {
        code: "PGRST116",
        details: "The result contains 0 rows",
        message: "JSON object requested, multiple (or no) rows returned"
      },
      false
    ],
    [
      "a write that changed no row",
      {
        code: "PGRST116",
        details: "The result contains 0 rows",
        message: "JSON object requested, multiple (or no) rows returned"
      },
      true
    ],
    [
      "a RAISE in our SQL",
      { code: "P0001", message: "Accounting period is closed" },
      true
    ]
  ])(
    "refuses %s as unwrap does for the same response",
    async (_, failure, write) => {
      const error = toDatabaseError(failure, {
        write,
        from: "postgrest",
        status: 400
      });
      const before = await unwrapping(error.cause)(ctx, {});
      const after = await returning(QueryResult.err(error))(ctx, {});
      expect(toResult(after)).toEqual(toResult(before));
      expect(after.isErr() && after.error.cause).toBe(
        before.isErr() && before.error.cause
      );
      expect(after.isErr() && isServiceError(after.error)).toBe(true);
    }
  );

  // unwrap cannot tell a request that got no answer from an error a building
  // block wrote by hand; the query's DatabaseError can.
  it("refuses a request that got no answer as unavailable", async () => {
    const failure = { code: "", message: "TypeError: fetch failed" };
    const error = toDatabaseError(failure, { from: "postgrest", status: 0 });
    const result = await returning(QueryResult.err(error))(ctx, {});
    expect(result.isErr() && result.error).toMatchObject({
      category: "unavailable",
      status: 503,
      message:
        "The database is not available right now. Try again in a moment.",
      cause: failure
    });
  });
});

// Kysely's queries now throw a DatabaseError around node-postgres's error;
// the refusal a caller sees is the one the driver's own error gave.
describe("a body whose Kysely query throws", () => {
  const throwing = (error: unknown) =>
    defineServiceFn({
      input: z.object({}),
      permission: {},
      async run() {
        throw error;
      }
    });
  const pgError = (message: string, fields: Record<string, string>) =>
    Object.assign(new Error(message), { severity: "ERROR", ...fields });

  it.each([
    [
      "a duplicate",
      pgError('duplicate key value violates unique constraint "item_key"', {
        code: "23505",
        detail: 'Key ("readableId")=(P-1) already exists.'
      })
    ],
    ["a trigger's RAISE", pgError("Close the period first", { code: "P0001" })],
    ["a lost connection", new Error("Connection terminated unexpectedly")]
  ])("refuses %s as the driver's error did", async (_, driverError) => {
    const before = await throwing(driverError)(ctx, {});
    const after = await throwing(toDatabaseError(driverError))(ctx, {});
    expect(toResult(after)).toEqual(toResult(before));
    expect(after.isErr() && isServiceError(after.error)).toBe(true);
  });

  it("refuses a thrown RAISE in its words, as the same error returned", async () => {
    const raise = pgError("Close the period first", { code: "P0001" });
    const thrown = await throwing(toDatabaseError(raise, { from: "pg" }))(
      ctx,
      {}
    );
    expect(toResult(thrown)).toEqual({
      data: null,
      error: {
        category: "rule",
        status: 422,
        code: "Rule",
        message: "Close the period first",
        title: "Close the period first",
        reason: { code: "raw", values: { text: "Close the period first" } }
      }
    });
    expect(thrown.isErr() && thrown.error.cause).toBe(raise);
  });

  it("answers a deadlock 409 and logs it as an error, not a warning", async () => {
    const logger = getLogger("api", "service-fn");
    const error = vi.spyOn(logger, "error");
    const warning = vi.spyOn(logger, "warning");
    const deadlock = pgError("deadlock detected", { code: "40P01" });
    const result = await throwing(toDatabaseError(deadlock, { from: "pg" }))(
      ctx,
      {}
    );
    expect(result.isErr() && result.error.status).toBe(409);
    expect(error).toHaveBeenCalledOnce();
    expect(warning).not.toHaveBeenCalled();
    error.mockRestore();
    warning.mockRestore();
  });
});

describe("dataOrThrow", () => {
  it("returns the data of a result with no error", () => {
    expect(dataOrThrow({ data: { id: "a" }, error: null })).toEqual({
      id: "a"
    });
    expect(dataOrThrow({ data: null, error: null })).toBeNull();
  });

  it("throws the refusal's message", () => {
    expect(() =>
      dataOrThrow({
        data: null,
        error: { category: "internal", message: "Something went wrong" }
      })
    ).toThrow("Something went wrong");
  });
});
