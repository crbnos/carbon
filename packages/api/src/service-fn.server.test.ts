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
import { anyOfRule, rowRule } from "./permissions";
import {
  type Actor,
  CarbonError,
  createServiceContext,
  dataOrThrow,
  defineServiceFn,
  originOf,
  type Result,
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
      if (by === 0) return ctx.error("rule", "Cannot divide by zero");
      if (by < 0) throw new Error("negative");
      return { result: 10 / by };
    }
  });

  it("returns the value as data, with the input's defaults applied", async () => {
    await expect(divide(ctx, {})).resolves.toEqual({
      data: { result: 5 },
      error: null
    });
  });

  it("returns a refusal as the error, with its category and status", async () => {
    const { data, error } = await divide(ctx, { by: 0 });
    expect(data).toBeNull();
    expect(error).toMatchObject({
      category: "rule",
      status: 422,
      message: "Cannot divide by zero"
    });
  });

  it("turns a throw into an internal error and withholds its message", async () => {
    const { error } = await divide(ctx, { by: -1 });
    expect(error).toMatchObject({
      category: "internal",
      message: "Something went wrong"
    });
  });

  it("refuses input the schema rejects without running", async () => {
    const { error } = await divide(ctx, { by: "two" as never });
    expect(error?.category).toBe("validation");
  });

  it("records a key's creator as the audit user", () => {
    expect(ctx.auditUserId).toBe("user-1");
  });
});

describe("the gate", () => {
  const inner = defineServiceFn({
    input: z.object({}),
    permission: "system",
    async run() {
      return "inner";
    }
  });
  const outer = defineServiceFn({
    input: z.object({}),
    permission: { "production.jobs": "View" },
    async run(ctx) {
      return inner(ctx, {});
    }
  });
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

  it("refuses a caller without the permission, before running", async () => {
    const { error } = await outer(contextWith({}, user()), {});
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
  });

  it("refuses a system-only function to every caller but the system", async () => {
    const asUser = await inner(contextWith({}, user(productionView)), {});
    expect(asUser.error?.category).toBe("forbidden");
    const asSystem = await inner(
      contextWith({}, { type: "system", onBehalfOf: "user-1" }),
      {}
    );
    expect(asSystem.data).toBe("inner");
  });

  it("does not check a call made from inside another service function", async () => {
    const { data } = await outerOfAccounting(
      contextWith({}, user(productionView)),
      {}
    );
    expect(data).toEqual({ data: "deleted", error: null });
  });

  it("still refuses a nested system-only call to every caller but the system", async () => {
    const asUser = await outer(contextWith({}, user(productionView)), {});
    expect(asUser.data?.error?.category).toBe("forbidden");
    const asSystem = await outer(
      contextWith({}, { type: "system", onBehalfOf: "user-1" }),
      {}
    );
    expect(asSystem.data).toEqual({ data: "inner", error: null });
  });

  it("refuses a portal account an employee read, whatever it holds", async () => {
    const open = defineServiceFn({
      input: z.object({}),
      permission: "employee",
      async run() {
        return "ok";
      }
    });
    const customer: Actor = {
      type: "user",
      role: "customer",
      userId: "user-1",
      permissions: productionView
    };
    expect((await open(contextWith({}, customer), {})).error?.category).toBe(
      "forbidden"
    );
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
    expect((await open(contextWith({}, user()), {})).data).toBe("ok");
    expect((await open(contextWith({}, user(productionView)), {})).data).toBe(
      "ok"
    );
    const noRole: Actor = { ...user(productionView), role: null } as Actor;
    expect((await open(contextWith({}, noRole), {})).error?.category).toBe(
      "forbidden"
    );
  });

  it("requires an API key to hold some grant for an employee read", async () => {
    const open = defineServiceFn({
      input: z.object({}),
      permission: "employee",
      async run() {
        return "ok";
      }
    });
    const key = (permissions = {}): Actor => ({
      type: "apiKey",
      createdBy: "user-1",
      permissions
    });
    expect((await open(contextWith({}, key()), {})).error?.category).toBe(
      "forbidden"
    );
    expect((await open(contextWith({}, key(productionView)), {})).data).toBe(
      "ok"
    );
  });

  it("checks a keyed permission against the value sent", async () => {
    const post = defineServiceFn({
      input: z.object({ kind: z.enum(["read", "write"]) }),
      permission: {
        by: "kind",
        rules: {
          read: { "production.jobs": "View" },
          write: { "production.jobs": "Edit" }
        }
      },
      async run({ actor }) {
        return actor.type;
      }
    });
    const ctx = contextWith({}, user(productionView));
    expect((await post(ctx, { kind: "read" })).data).toBe("user");
    expect((await post(ctx, { kind: "write" })).error?.category).toBe(
      "forbidden"
    );
  });

  it("refuses a keyed value with no rule as invalid input, not forbidden", async () => {
    const post = defineServiceFn({
      input: z.object({ kind: z.string() }),
      permission: {
        by: "kind",
        rules: { read: { "production.jobs": "View" } } as Record<
          string,
          { "production.jobs": "View" }
        >
      },
      async run() {
        return "ran";
      }
    });
    const { error } = await post(contextWith({}, user(productionView)), {
      kind: "constructor"
    });
    expect(error).toMatchObject({
      category: "validation",
      message: "Invalid input — kind: expected one of read"
    });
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
  const setCost = defineServiceFn({
    input: z.object({ itemId: z.string() }),
    permission: rowRule("item", "Edit", { id: "itemId" }),
    async run() {
      return "ran";
    }
  });

  it("refuses an empty id list as invalid input, before reading", async () => {
    const setCosts = defineServiceFn({
      input: z.object({ ids: z.array(z.string()) }),
      permission: rowRule("item", "Edit", { id: "ids" }),
      async run() {
        return "ran";
      }
    });
    const { error } = await setCosts(contextWith(noDatabase, user), {
      ids: []
    });
    expect(error?.category).toBe("validation");
  });

  it("reads nothing for the system actor or a nested call", async () => {
    const system = contextWith(noDatabase, {
      type: "system",
      onBehalfOf: "user-1"
    });
    expect((await setCost(system, { itemId: "i1" })).data).toBe("ran");
    const outer = defineServiceFn({
      input: z.object({}),
      permission: { "parts.tools": "View" },
      async run(ctx) {
        return setCost(ctx, { itemId: "i1" });
      }
    });
    expect((await outer(contextWith(noDatabase, user), {})).data).toEqual({
      data: "ran",
      error: null
    });
  });

  it("passes an anyOf rule on any one page", async () => {
    const list = defineServiceFn({
      input: z.object({}),
      permission: anyOfRule("item", "Edit"),
      async run() {
        return "ran";
      }
    });
    expect((await list(contextWith({}, user), {})).data).toBe("ran");
    const viewer: Actor = { ...user, permissions: productionView };
    expect((await list(contextWith({}, viewer), {})).error?.category).toBe(
      "forbidden"
    );
  });
});

describe("ctx.can", () => {
  it("answers for the actor's own permissions, and yes for the system", () => {
    expect(ctx.can({ "production.jobs": "View" })).toBe(true);
    expect(ctx.can({ "production.jobs": "Edit" })).toBe(false);
    expect(ctx.can({ "production.batches": "View" })).toBe(false);
    expect(ctx.can("system")).toBe(false);
    const system = contextWith({}, { type: "system", onBehalfOf: "user-1" });
    expect(system.can({ "accounting.journalEntries": "Full" })).toBe(true);
  });
});

describe("toResult", () => {
  it("types the error by the categories the function returns", () => {
    type Sent = RouteResult<Result<number, CarbonError<"notFound" | "rule">>>;
    expectTypeOf<
      Extract<Sent, { data: null }>["error"]["category"]
    >().toEqualTypeOf<"notFound" | "rule">();
  });

  it("sends an error as its category, message and status only", () => {
    const cause = new Error("duplicate key");
    const error = new CarbonError("conflict", "Job unavailable", cause);
    expect(toResult({ data: null, error })).toEqual({
      data: null,
      error: { category: "conflict", message: "Job unavailable", status: 409 }
    });
  });

  it("passes a value through", () => {
    expect(toResult({ data: 1, error: null })).toEqual({
      data: 1,
      error: null
    });
  });
});

describe("toPublicResult", () => {
  it("sends an internal error as a generic message, without its cause's text", () => {
    const error = new CarbonError("internal", "Failed to update the task", {
      code: "P0001",
      message: 'relation "nonConformanceActionTask" is locked'
    });
    expect(toPublicResult({ data: null, error })).toEqual({
      data: null,
      error: {
        category: "internal",
        message: "Something went wrong",
        status: 500
      }
    });
  });

  it("keeps a refusal's own message", () => {
    const error = new CarbonError(
      "rule",
      "Issue has been closed already. Unable to make changes"
    );
    expect(toPublicResult({ data: null, error })).toEqual({
      data: null,
      error: {
        category: "rule",
        message: "Issue has been closed already. Unable to make changes",
        status: 422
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
        return ctx.error(
          "internal",
          "Failed to update the purchase order",
          cause
        );
      }
    });

  it("splits a database refusal into its title and reason, message unchanged", async () => {
    const update = failing({
      code: "23505",
      details: 'Key ("readableId")=(PO-1) already exists.'
    });
    const { error } = await update(ctx, {});
    expect(toResult({ data: null, error })).toEqual({
      data: null,
      error: {
        category: "conflict",
        status: 409,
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
    const { error } = await update(ctx, {});
    expect(toResult({ data: null, error })).toEqual({
      data: null,
      error: {
        category: "rule",
        status: 422,
        message:
          "Failed to update the purchase order: Accounting period is closed",
        title: "Failed to update the purchase order",
        reason: { code: "raw", values: { text: "Accounting period is closed" } }
      }
    });
  });

  it("carries a thrown exception's message as the reason", async () => {
    const crash = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run() {
        throw new Error("boom");
      }
    });
    const { error } = await crash(ctx, {});
    expect(error).toMatchObject({
      category: "internal",
      message: "Something went wrong",
      reason: { code: "raw", values: { text: "boom" } }
    });
  });
});

describe("ctx.db and ctx.asSystem.db", () => {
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

  it("query as the caller and as the system, each through its own client", async () => {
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
    await ctx.asSystem.db.from("unitOfMeasure").select("id");

    expect(sent).toEqual(["caller", "system"]);
    expect(ctx.asSystem.db).toBe(ctx.asSystem.db);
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
    expectTypeOf<Awaited<ReturnType<typeof read>>["data"]>().toEqualTypeOf<{
      id: string;
    } | null>();
    await expect(read(ctx, {})).resolves.toEqual({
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
      expect(after).toEqual(before);
      expect(after.error).toBeInstanceOf(CarbonError);
    }
  );

  // unwrap cannot tell a request that got no answer from an error a building
  // block wrote by hand; the query's DatabaseError can.
  it("refuses a request that got no answer as unavailable", async () => {
    const failure = { code: "", message: "TypeError: fetch failed" };
    const error = toDatabaseError(failure, { from: "postgrest", status: 0 });
    const { error: refusal } = await returning(QueryResult.err(error))(ctx, {});
    expect(refusal).toMatchObject({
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
    expect(after.error).toBeInstanceOf(CarbonError);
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
        message: "Close the period first",
        title: "Close the period first",
        reason: { code: "raw", values: { text: "Close the period first" } }
      }
    });
    expect(thrown.error?.cause).toBe(raise);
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
    expect(result.error?.status).toBe(409);
    expect(error).toHaveBeenCalledOnce();
    expect(warning).not.toHaveBeenCalled();
    error.mockRestore();
    warning.mockRestore();
  });
});

describe("originOf", () => {
  const headers = (values: Record<string, string>) => ({
    headers: new Headers(values)
  });

  it("reads the proxy's IP, the city and the user agent", () => {
    expect(
      originOf(
        headers({
          // The caller wrote the first entry; our proxy appended the last.
          "x-forwarded-for": "6.6.6.6, 203.0.113.9",
          "x-vercel-ip-city": "Oslo",
          "user-agent": "agent/1.0"
        })
      )
    ).toEqual({ ip: "203.0.113.9", city: "Oslo", userAgent: "agent/1.0" });
  });

  it("leaves out what the request does not say", () => {
    expect(originOf(headers({}))).toEqual({
      ip: undefined,
      city: undefined,
      userAgent: undefined
    });
  });
});

describe("the request's origin", () => {
  const origin = { ip: "203.0.113.9", city: "Oslo", userAgent: "agent/1.0" };
  const echo = defineServiceFn({
    input: z.object({}),
    permission: { "production.jobs": "View" },
    async run(ctx) {
      return ctx.origin;
    }
  });
  const outer = defineServiceFn({
    input: z.object({}),
    permission: { "production.jobs": "View" },
    async run(ctx) {
      return echo(ctx, {});
    }
  });
  const withOrigin = () =>
    createServiceContext({
      actor: {
        type: "apiKey",
        createdBy: "user-1",
        permissions: productionView
      },
      company: { id: "company-1", groupId: "group-1" },
      origin,
      caller: {} as never,
      system: () => ({}) as never,
      pg: () => ({}) as never,
      kv: () => ({}) as never
    });

  it("reaches the body, and a service function the body calls", async () => {
    await expect(echo(withOrigin(), {})).resolves.toEqual({
      data: origin,
      error: null
    });
    const nested = await outer(withOrigin(), {});
    expect(nested.data?.data).toEqual(origin);
  });

  it("is empty for a context no request made", async () => {
    await expect(echo(ctx, {})).resolves.toEqual({ data: {}, error: null });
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
