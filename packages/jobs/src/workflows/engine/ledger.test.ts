// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { redactForLog, redactText } from "./ledger";

describe("redactForLog", () => {
  it("preserves unrelated integration outputs named customFields", () => {
    const output = { fields: { customFields: "Selected" } };
    expect(redactForLog(output)).toEqual(output);
  });

  it("keeps custom fields out of Find snapshots while retaining the resolved value", () => {
    const job = {
      kind: "entity",
      of: "job",
      id: "j1",
      row: { id: "j1", customFields: { daily: 4, private: "note" } }
    };
    expect(redactForLog({ result: [job], resolved: { daily: 4 } })).toEqual({
      result: [{ ...job, row: { id: "j1", customFields: "[REDACTED]" } }],
      resolved: { daily: 4 }
    });
  });

  it("redacts nested objects recursively", () => {
    const result = redactForLog({
      config: { apiKey: "live_abc", retries: 3 }
    }) as Record<string, Record<string, unknown>>;
    expect(result.config?.apiKey).toBe("[REDACTED]");
    expect(result.config?.retries).toBe(3);
  });

  it("redacts inside arrays", () => {
    const result = redactForLog([{ password: "pw", name: "a" }]) as Array<
      Record<string, unknown>
    >;
    expect(result[0]?.password).toBe("[REDACTED]");
    expect(result[0]?.name).toBe("a");
  });

  it("truncates strings over 4096 characters", () => {
    const long = "x".repeat(5000);
    const result = redactForLog(long) as string;
    expect(result.startsWith("x".repeat(4096))).toBe(true);
    expect(result).toContain("904 more characters");
  });

  it("masks every value of a runtime-shaped pairs, keeping the names", () => {
    const result = redactForLog({
      resolved: {
        headers: {
          kind: "pairs",
          entries: [
            {
              name: "X-Company-Key",
              value: { kind: "primitive", of: "string", value: "sk-live-456" }
            },
            {
              name: "Authorization",
              value: {
                kind: "primitive",
                of: "string",
                value: "Bearer sk-live-789"
              }
            }
          ]
        }
      }
    }) as {
      resolved: {
        headers: { kind: string; entries: { name: string; value: unknown }[] };
      };
    };
    expect(result.resolved.headers.entries).toEqual([
      { name: "X-Company-Key", value: "[REDACTED]" },
      { name: "Authorization", value: "[REDACTED]" }
    ]);
    expect(JSON.stringify(result)).not.toContain("sk-live-");
  });
});

describe("redactText", () => {
  it("returns null for null/undefined", () => {
    expect(redactText(null)).toBeNull();
    expect(redactText(undefined)).toBeNull();
  });

  it("truncates long strings", () => {
    const long = "e".repeat(5000);
    const result = redactText(long);
    expect(result?.length).toBeLessThan(5000);
    expect(result).toContain("more characters");
  });
});
