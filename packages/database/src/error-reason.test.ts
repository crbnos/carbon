// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  describeCause,
  NOT_APPLIED_CODE,
  NOT_APPLIED_TEXT
} from "./error-reason";

describe("describeCause", () => {
  it("has nothing to say without a cause", () => {
    expect(describeCause(null)).toBe(null);
    expect(describeCause(undefined)).toBe(null);
    expect(describeCause("")).toBe(null);
    expect(describeCause(42)).toBe(null);
  });

  it("reads a string as raw text, cut to 300 characters", () => {
    expect(describeCause("Storage is full")).toEqual({
      code: "raw",
      values: { text: "Storage is full" }
    });
    const cut = describeCause("x".repeat(400));
    const text = cut?.code === "raw" ? (cut.values.text ?? "") : "";
    expect(text).toHaveLength(300);
    expect(text.endsWith("…")).toBe(true);
  });

  it("returns the reason a failed result already carries", () => {
    const reason = { code: "duplicate" as const, values: {} };
    expect(describeCause({ success: false, message: "x", reason })).toBe(
      reason
    );
  });

  it("reads a service error's message when it carries no reason", () => {
    expect(
      describeCause({
        category: "rule",
        message: "The order is locked",
        status: 422
      })
    ).toEqual({ code: "raw", values: { text: "The order is locked" } });
  });

  it("reads a write that changed no row", () => {
    expect(
      describeCause({ code: NOT_APPLIED_CODE, message: NOT_APPLIED_TEXT })
    ).toEqual({ code: "notApplied", values: {} });
  });

  it("summarizes a zod error", () => {
    expect(
      describeCause({
        name: "ZodError",
        issues: [{ path: ["quantity"], message: "Required" }]
      })
    ).toEqual({
      code: "raw",
      values: { text: "Invalid input — quantity: Required" }
    });
  });

  it("shows an exception's message, and says a lost connection is temporary", () => {
    expect(describeCause(new Error("boom"))).toEqual({
      code: "raw",
      values: { text: "boom" }
    });
    expect(
      describeCause({ code: "08006", message: "connection refused" })
    ).toEqual({ code: "unavailable", values: {} });
    expect(describeCause(new Error(""))).toBe(null);
  });

  it("never shows Postgres' own text, which names tables and functions", () => {
    expect(
      describeCause({
        code: "42883",
        message: "function public.secret_fn(text) does not exist",
        details: null,
        hint: null
      })
    ).toBe(null);
    expect(
      describeCause({
        message: "Failed to post the receipt",
        cause: {
          code: "42883",
          message: "function public.secret_fn() does not exist"
        }
      })
    ).toEqual({ code: "raw", values: { text: "Failed to post the receipt" } });
  });

  it("shows the message of an error a building block wrote by hand", () => {
    expect(describeCause({ message: "Inspection plan not found" })).toEqual({
      code: "raw",
      values: { text: "Inspection plan not found" }
    });
    // A class instance with a message is a value, not an error.
    class Note {
      message = "remember to reorder";
    }
    expect(describeCause(new Note())).toBe(null);
  });
});
