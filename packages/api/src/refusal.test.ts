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
      const error = new Class("Nope");
      expect(error.category).toBe(category);
      expect(error.status).toBe(
        ERROR_STATUS[category as keyof typeof ERROR_STATUS]
      );
      expect(error.message).toBe("Nope");
      expect(typeof error._tag).toBe("string");
      expect(error).toBeInstanceOf(Error);
    }
    expect(new RuleRefusal("x")._tag).toBe("Rule");
    expect(new NotFoundRefusal("x")._tag).toBe("NotFound");
  });

  it("captures no stack, while an internal failure does", () => {
    expect(new RuleRefusal("x").stack?.split("\n")).toHaveLength(1);
    expect(new InternalFailure("x").stack?.split("\n").length).toBeGreaterThan(
      1
    );
  });

  it("reads an internal failure's reason from its cause, and titles it with its message", () => {
    const failure = new InternalFailure("Failed to post the invoice", {
      cause: new Error("connection reset")
    });
    expect(failure.reason).toEqual({
      code: "raw",
      values: { text: "connection reset" }
    });
    expect(failure.title).toBe("Failed to post the invoice");
    expect(new RuleRefusal("x", { cause: new Error("y") }).reason).toBe(
      undefined
    );
  });

  it("serializes its fields, never its cause or stack", () => {
    const error = new RuleRefusal("Close the period first", {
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
      yield* new RuleRefusal("Close the period first");
      return Result.ok(1);
    });
    expect(result.isErr() && result.error._tag).toBe("Rule");
  });
});

describe("isServiceError", () => {
  it("is true for a category class and a named refusal, false for anything else", () => {
    class PeriodClosed extends Refusal("PeriodClosed", "rule") {}
    expect(isServiceError(new RuleRefusal("x"))).toBe(true);
    expect(isServiceError(new PeriodClosed("x"))).toBe(true);
    expect(isServiceError(toDatabaseError(new Error("x")))).toBe(false);
    expect(isServiceError(new Error("x"))).toBe(false);
    expect(isServiceError({ category: "rule", message: "x" })).toBe(false);
  });
});

describe("refusal", () => {
  it("makes the class of a category known at run time", () => {
    const error = refusal("conflict", "Taken");
    expect(error._tag).toBe("Conflict");
    expect(error.status).toBe(409);
  });
});
