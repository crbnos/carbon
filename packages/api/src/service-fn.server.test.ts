// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { rowRule } from "./permissions";
import {
  type Actor,
  CarbonError,
  createServiceContext,
  dataOrThrow,
  defineServiceFn,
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
    const { data } = await outerOfAccounting(
      contextWith({}, user(productionView)),
      {}
    );
    expect(data).toEqual({ data: "deleted", error: null });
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
    const { error } = await setCosts(contextWith(noDatabase, user), {
      ids: []
    });
    expect(error?.category).toBe("validation");
  });
});

describe("toResult", () => {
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
