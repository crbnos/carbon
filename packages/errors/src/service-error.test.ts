// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Result, toDatabaseError } from "@carbon/database/postgrest";
import { describe, expect, it } from "vitest";
import { ERROR_STATUS, isErrorCategory } from "./error-status";
import {
  InternalError,
  isServiceError,
  NotFoundError,
  SERVICE_ERRORS,
  defineServiceError,
  RuleError,
  refusal,
  withFailureMessage
} from "./service-error";

describe("a refusal", () => {
  it("is tagged and refuses as its category, with that category's status", () => {
    for (const [category, Class] of Object.entries(SERVICE_ERRORS)) {
      const error = new Class({ message: "Nope" });
      expect(error.category).toBe(category);
      expect(error.status).toBe(
        ERROR_STATUS[category as keyof typeof ERROR_STATUS]
      );
      expect(error.message).toBe("Nope");
      expect(typeof error._tag).toBe("string");
      expect(error).toBeInstanceOf(Error);
    }
    expect(new RuleError({ message: "x" })._tag).toBe("Rule");
    expect(new NotFoundError({ message: "x" })._tag).toBe("NotFound");
  });

  it("captures no stack, while an internal failure does", () => {
    expect(new RuleError({ message: "x" }).stack?.split("\n")).toHaveLength(1);
    expect(
      new InternalError({ message: "x" }).stack?.split("\n").length
    ).toBeGreaterThan(1);
  });

  it("reads an internal failure's reason from its cause, and titles it with its message", () => {
    const failure = new InternalError({
      message: "Failed to post the invoice",
      cause: new Error("connection reset")
    });
    expect(failure.reason).toEqual({
      code: "raw",
      values: { text: "connection reset" }
    });
    expect(failure.title).toBe("Failed to post the invoice");
    expect(new RuleError({ message: "x", cause: new Error("y") }).reason).toBe(
      undefined
    );
  });

  it("serializes its fields, never its cause or stack", () => {
    const error = new RuleError({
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
      yield* new RuleError({ message: "Close the period first" });
      return Result.ok(1);
    });
    expect(result.isErr() && result.error._tag).toBe("Rule");
  });
});

describe("isServiceError", () => {
  it("is true for a category class and a named refusal, false for anything else", () => {
    class PeriodClosed extends defineServiceError("PeriodClosed", "rule") {}
    expect(isServiceError(new RuleError({ message: "x" }))).toBe(true);
    expect(isServiceError(new PeriodClosed({ message: "x" }))).toBe(true);
    expect(isServiceError(toDatabaseError(new Error("x")))).toBe(false);
    expect(isServiceError(new Error("x"))).toBe(false);
    expect(isServiceError({ category: "rule", message: "x" })).toBe(false);
  });
});

describe("isErrorCategory", () => {
  it("names a category by the table's own keys, not an object's", () => {
    expect(isErrorCategory("notFound")).toBe(true);
    expect(isErrorCategory("toString")).toBe(false);
    expect(isErrorCategory(404)).toBe(false);
  });
});

describe("a named refusal", () => {
  class PeriodClosed extends defineServiceError("PeriodClosed", "rule")<{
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

  it("gives its class's own fields, none every refusal has", () => {
    const error = new PeriodClosed({
      periodId: "p-1",
      message: "Close the period first",
      title: "Failed to post",
      cause: new Error("secret schema text")
    });
    expect(error.fields()).toEqual({ periodId: "p-1" });
    expect(new RuleError({ message: "x" }).fields()).toEqual({});
  });

  it("is matched by its tag", () => {
    const error = new PeriodClosed({ periodId: "p-1", message: "x" }) as
      | PeriodClosed
      | InstanceType<typeof RuleError>;
    expect(
      error.match({ PeriodClosed: (e) => e.periodId, Rule: () => "rule" })
    ).toBe("p-1");
  });
});

describe("refusal", () => {
  it("reads a rule a service wrote as a rule", () => {
    expect(
      refusal({ code: "CARBON_RULE", message: "Close the period first" })
    ).toMatchObject({ _tag: "Rule", message: "Close the period first" });
  });
});

describe("withFailureMessage", () => {
  it("passes a refusal written for the person through as it is", () => {
    const refused = new RuleError({ message: "Charge is already voided" });
    expect(withFailureMessage(refused, "Failed to void charge")).toBe(refused);
  });
});
