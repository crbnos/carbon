// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Result, toDatabaseError } from "@carbon/database/postgrest";
import { describe, expect, it } from "vitest";
import { ERROR_STATUS } from "./error-status";
import {
  InternalFailure,
  isServiceError,
  NotFoundRefusal,
  REFUSALS,
  Refusal,
  RuleRefusal,
  refusal
} from "./refusal";

describe("a refusal", () => {
  it("is tagged and refuses as its category, with that category's status", () => {
    for (const [category, Class] of Object.entries(REFUSALS)) {
      const error = new Class({ message: "Nope" });
      expect(error.category).toBe(category);
      expect(error.status).toBe(
        ERROR_STATUS[category as keyof typeof ERROR_STATUS]
      );
      expect(error.message).toBe("Nope");
      expect(typeof error._tag).toBe("string");
      expect(error).toBeInstanceOf(Error);
    }
    expect(new RuleRefusal({ message: "x" })._tag).toBe("Rule");
    expect(new NotFoundRefusal({ message: "x" })._tag).toBe("NotFound");
  });

  it("captures no stack, while an internal failure does", () => {
    expect(new RuleRefusal({ message: "x" }).stack?.split("\n")).toHaveLength(
      1
    );
    expect(
      new InternalFailure({ message: "x" }).stack?.split("\n").length
    ).toBeGreaterThan(1);
  });

  it("reads an internal failure's reason from its cause, and titles it with its message", () => {
    const failure = new InternalFailure({
      message: "Failed to post the invoice",
      cause: new Error("connection reset")
    });
    expect(failure.reason).toEqual({
      code: "raw",
      values: { text: "connection reset" }
    });
    expect(failure.title).toBe("Failed to post the invoice");
    expect(
      new RuleRefusal({ message: "x", cause: new Error("y") }).reason
    ).toBe(undefined);
  });

  it("serializes its fields, never its cause or stack", () => {
    const error = new RuleRefusal({
      message: "Close the period first",
      cause: new Error("secret schema text")
    });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      _tag: "Rule",
      category: "rule",
      message: "Close the period first"
    });
  });

  it("is an Err in Result.gen when yielded", () => {
    const result = Result.gen(function* () {
      yield* new RuleRefusal({ message: "Close the period first" });
      return Result.ok(1);
    });
    expect(result.isErr() && result.error._tag).toBe("Rule");
  });
});

describe("isServiceError", () => {
  it("is true for a category class and a named refusal, false for anything else", () => {
    class PeriodClosed extends Refusal("PeriodClosed", "rule") {}
    expect(isServiceError(new RuleRefusal({ message: "x" }))).toBe(true);
    expect(isServiceError(new PeriodClosed({ message: "x" }))).toBe(true);
    expect(isServiceError(toDatabaseError(new Error("x")))).toBe(false);
    expect(isServiceError(new Error("x"))).toBe(false);
    expect(isServiceError({ category: "rule", message: "x" })).toBe(false);
  });
});

describe("a named refusal", () => {
  class PeriodClosed extends Refusal("PeriodClosed", "rule")<{
    periodId: string;
  }> {}

  it("carries its own fields, typed, beside the category's", () => {
    const error = new PeriodClosed({
      periodId: "p-1",
      message: "Close the period first"
    });
    expect(error).toMatchObject({
      _tag: "PeriodClosed",
      category: "rule",
      status: 422,
      periodId: "p-1",
      message: "Close the period first"
    });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      _tag: "PeriodClosed",
      category: "rule",
      periodId: "p-1",
      message: "Close the period first"
    });
  });

  it("is matched by its tag", () => {
    const error = new PeriodClosed({ periodId: "p-1", message: "x" }) as
      | PeriodClosed
      | InstanceType<typeof RuleRefusal>;
    expect(
      error.match({ PeriodClosed: (e) => e.periodId, Rule: () => "rule" })
    ).toBe("p-1");
  });
});

describe("refusal", () => {
  it("makes the class of a category known at run time", () => {
    const error = refusal("conflict", { message: "Taken" });
    expect(error._tag).toBe("Conflict");
    expect(error.status).toBe(409);
  });

  it("passes a refusal through as it is", () => {
    const error = new RuleRefusal({ message: "x" });
    expect(refusal(error)).toBe(error);
  });

  it("reads a database failure by its kind, keeping the driver's error as the cause", () => {
    const driver = Object.assign(
      new Error(
        'duplicate key value violates unique constraint "uom_code_key"'
      ),
      {
        code: "23505",
        detail: 'Key ("code")=(EA) already exists.'
      }
    );
    const error = refusal(toDatabaseError(driver, { from: "pg" }));
    expect(error).toMatchObject({
      _tag: "Conflict",
      category: "conflict",
      reason: { code: "duplicate" }
    });
    expect(error.cause).toBe(driver);
  });

  it("reads a rule a service wrote as a rule", () => {
    expect(
      refusal({ code: "CARBON_RULE", message: "Close the period first" })
    ).toMatchObject({ _tag: "Rule", message: "Close the period first" });
  });

  it("makes anything else an internal failure with the generic message", () => {
    const thrown = new TypeError("x is undefined");
    const error = refusal(thrown);
    expect(error).toMatchObject({
      _tag: "Internal",
      message: "Something went wrong"
    });
    expect(error.cause).toBe(thrown);
  });
});
