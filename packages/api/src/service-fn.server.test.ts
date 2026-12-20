// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Result as QueryResult,
  toDatabaseError
} from "@carbon/database/postgrest";
import {
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError
} from "@carbon/errors";
import { getLogger } from "@carbon/logger";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  type Actor,
  createServiceContext,
  dataOrThrow,
  defineServiceFn,
  type RouteResult,
  toPublicResult,
  toResult,
  transactionFailure
} from "./service-fn.server";
import { unwrap } from "./service-tools.server";

const productionView = {
  "production.jobs": { view: ["company-1"], create: [], update: [], delete: [] }
};

// These bodies reach no database, so the context has none to give.
const unreachable = (): never => {
  throw new Error("A unit test reaches no database");
};

const contextWith = (
  actor: Actor = {
    type: "apiKey",
    createdBy: "user-1",
    permissions: productionView
  }
) =>
  createServiceContext({
    actor,
    company: { id: "company-1", groupId: "group-1" },
    caller: null as never,
    system: unreachable,
    pg: unreachable,
    kv: unreachable
  });

const ctx = contextWith();

describe("defineServiceFn", () => {
  const divide = defineServiceFn({
    input: z.object({ by: z.number().default(2) }),
    permission: Permissions.Production.Jobs.View,
    async run(ctx, { by }) {
      if (by === 0) return new RuleError({ message: "Cannot divide by zero" });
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

  it("gives a posting's failure of ours, which has no message, the generic one", async () => {
    const failing = defineServiceFn({
      input: z.object({}),
      permission: Permissions.Production.Jobs.View,
      async run() {
        return new InternalError({ message: "" });
      }
    });
    const { error } = toResult(await failing(ctx, {}));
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
    permission: Permissions.Accounting.JournalEntries.Full,
    async run() {
      return "deleted";
    }
  });
  const outerOfAccounting = defineServiceFn({
    input: z.object({}),
    permission: Permissions.Production.Jobs.View,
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
      await outerOfAccounting(contextWith(user(productionView)), {})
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
    expect(toResult(await open(contextWith(user()), {})).data).toBe("ok");
    expect(
      toResult(await open(contextWith(user(productionView)), {})).data
    ).toBe("ok");
    const noRole: Actor = { ...user(productionView), role: null } as Actor;
    expect(toResult(await open(contextWith(noRole), {})).error?.category).toBe(
      "forbidden"
    );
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
    const error = new InternalError({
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
    const error = new RuleError({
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
        return new InternalError({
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

describe("transactionFailure", () => {
  it("gives back a refusal its body throws, not an internal failure", () => {
    const thrown = new NotFoundError({ message: "Saved view not found" });
    expect(transactionFailure(thrown)).toBe(thrown);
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

describe("the needsAccess reason", () => {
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
      permission: Permissions.Parts.Parts.View,
      async run() {
        return "part";
      }
    });
    const { error } = toResult(await getPart(contextWith(user), {}));
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
    expect(error?.reason).toEqual(needs("parts.parts", "View"));
  });

  it("says the reason's sentence as its message, under the plain title", async () => {
    const getJournalEntry = defineServiceFn({
      input: z.object({}),
      permission: Permissions.Accounting.JournalEntries.View,
      async run() {
        return "entry";
      }
    });
    const { error } = toResult(await getJournalEntry(contextWith(user), {}));
    expect(error?.message).toBe("You need Accounting › Journal Entries: View");
    expect(error?.title).toBe("You do not have permission to do this");
  });

  it("keeps the plain sentence for a system-only function", async () => {
    const inner = defineServiceFn({
      input: z.object({}),
      permission: "system",
      async run() {
        return "inner";
      }
    });
    const { error } = toResult(await inner(contextWith(user), {}));
    expect(error?.message).toBe("You do not have permission to do this");
    expect(error?.reason).toBeUndefined();
  });
});

describe("ctx.lacks", () => {
  it("gives null for a gate the actor holds", () => {
    expect(ctx.lacks(Permissions.Production.Jobs.View)).toBeNull();
  });
});
