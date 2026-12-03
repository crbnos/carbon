// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { recordedLogs, recordLogs } from "../../logger/src/log-test-fixture";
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
  type ServiceContext,
  toPublicResult,
  toResult
} from "./service-fn.server";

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

describe("the needsAccess reason", () => {
  const getJournalEntry = defineServiceFn({
    input: z.object({}),
    permission: { "accounting.journalEntries": "View" },
    async run() {
      return "entry";
    }
  });
  const user: Actor = {
    type: "user",
    role: "employee",
    userId: "user-1",
    permissions: productionView
  };
  const needs = (page: string, level: string) => ({
    code: "needsAccess",
    values: { pages: [{ page, level }], match: "all" }
  });

  it("names the page the author wrote, not the pages its read widens to", async () => {
    const getPart = defineServiceFn({
      input: z.object({}),
      permission: { "parts.parts": "View" },
      async run() {
        return "part";
      }
    });
    const { error } = await getPart(contextWith({}, user), {});
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
    expect(error?.reason).toEqual(needs("parts.parts", "View"));
    expect(toResult({ data: null, error: error! }).error?.reason).toEqual(
      error?.reason
    );
  });

  it("says the reason's sentence as its message, under the plain title", async () => {
    const { error } = await getJournalEntry(contextWith({}, user), {});
    expect(error?.reason).toEqual(needs("accounting.journalEntries", "View"));
    expect(error?.message).toBe("You need Accounting › Journal Entries: View");
    expect(error?.title).toBe("You do not have permission to do this");
  });

  it("refuses from ctx.requireAccess a gate the actor lacks, and runs nothing after it", async () => {
    let after = false;
    const addPart = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        // A bare call: no result to forget to return.
        ctx.requireAccess({ "parts.parts": "Create" });
        after = true;
        return "added";
      }
    });
    const { data, error } = await addPart(contextWith({}, user), {});
    expect(data).toBeNull();
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
    expect(error?.reason).toEqual(needs("parts.parts", "Create"));
    expect(after).toBe(false);
  });

  // A catch around a posting turns every throw into its own error; the
  // caller must still hear which page they lack, not a 500.
  it.each([
    [
      "returned as the cause of its own error",
      (ctx: ServiceContext, err: unknown) =>
        ctx.error("internal", "Failed to post", err)
    ],
    [
      "thrown as the cause of another error",
      (_ctx: ServiceContext, err: unknown) => {
        throw new Error("Failed to post", { cause: err });
      }
    ]
  ])("returns a refusal a catch %s, with its pages", async (_, wrap) => {
    recordLogs();
    const post = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        try {
          ctx.requireAccess({ "accounting.journalEntries": "Edit" });
          return "posted";
        } catch (err) {
          return wrap(ctx, err);
        }
      }
    });
    const { data, error } = await post(contextWith({}, user), {});
    expect(data).toBeNull();
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
    expect(error?.reason).toEqual(needs("accounting.journalEntries", "Edit"));
    expect(recordedLogs().map((record) => record.level)).toEqual(["warning"]);
  });

  it("logs a thrown refusal once, as a warning naming the pages", async () => {
    recordLogs();
    const addPart = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        ctx.requireAccess({ "parts.parts": "Create" });
        return "added";
      }
    });
    await addPart(contextWith({}, user), {});
    const logged = recordedLogs().map((record) => ({
      level: record.level,
      reason: record.properties.reason
    }));
    expect(logged).toEqual([
      { level: "warning", reason: needs("parts.parts", "Create") }
    ]);
  });

  // Kysely rolls back on a throw and rethrows it: this fake does the same.
  it("rolls back the transaction a thrown refusal leaves, and returns it with its pages", async () => {
    const committed: string[] = [];
    const pg = {
      isTransaction: false,
      transaction: () => ({
        async execute(fn: (trx: unknown) => Promise<unknown>) {
          const pending: string[] = [];
          const out = await fn({ isTransaction: true, pending });
          committed.push(...pending);
          return out;
        }
      })
    };
    const postJournal = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        return ctx.transaction(async (tx) => {
          (tx.asSystem.pg as unknown as { pending: string[] }).pending.push(
            "journal"
          );
          tx.requireAccess({ "accounting.journalEntries": "Edit" });
          return "posted";
        });
      }
    });
    const { data, error } = await postJournal(contextWith(pg, user), {});
    expect(data).toBeNull();
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
    expect(error?.reason).toEqual(needs("accounting.journalEntries", "Edit"));
    expect(committed).toEqual([]);
  });

  it("passes ctx.requireAccess for a gate the actor holds", () => {
    expect(() =>
      ctx.requireAccess({ "production.jobs": "View" })
    ).not.toThrow();
  });

  it("keeps the plain sentence for a system-only function", async () => {
    const inner = defineServiceFn({
      input: z.object({}),
      permission: "system",
      async run() {
        return "inner";
      }
    });
    const { error } = await inner(contextWith({}, user), {});
    expect(error?.category).toBe("forbidden");
    expect(error?.message).toBe("You do not have permission to do this");
    expect(error?.reason).toBeUndefined();
  });

  // Postgres words an INSERT's and an UPDATE's RLS refusal alike, so no level can be named.
  it("keeps an RLS refusal the plain forbidden on its table, whatever the actor holds", async () => {
    const write = defineServiceFn({
      input: z.object({}),
      permission: {},
      async run(ctx) {
        return ctx.error("internal", "Failed", {
          code: "42501",
          message: 'new row violates row-level security policy for table "job"'
        });
      }
    });
    const editor = contextWith(
      {},
      {
        type: "apiKey",
        createdBy: "user-1",
        permissions: {
          "production.jobs": {
            view: ["company-1"],
            create: ["company-1"],
            update: ["company-1"],
            delete: []
          }
        }
      }
    );
    for (const caller of [ctx, editor]) {
      const { error } = await write(caller, {});
      expect(error).toMatchObject({
        category: "forbidden",
        status: 403,
        message: "Failed: You do not have permission to do this"
      });
      expect(error?.reason).toEqual({
        code: "forbidden",
        values: { table: "job" }
      });
    }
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

  it("carries a trigger's RAISE text as the reason", async () => {
    const update = failing({
      code: "P0001",
      message: "Accounting period is closed"
    });
    const { error } = await update(ctx, {});
    expect(toResult({ data: null, error })).toEqual({
      data: null,
      error: {
        category: "internal",
        status: 500,
        message: "Failed to update the purchase order",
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
