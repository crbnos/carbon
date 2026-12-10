// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { toServerFnError } from "./errors";

const toError = (err: unknown) => toServerFnError("test", err);

describe("toServerFnError", () => {
  it("surfaces an authored message at the default status", () => {
    const error = toError(new Error("Tracked entity not found"));
    expect(error.message).toBe("Tracked entity not found");
    expect(error.status).toBe(500);
  });

  it("hides a node-postgres error's text", () => {
    const error = toError(
      Object.assign(
        new Error('duplicate key value violates "receiptLine_pkey"'),
        {
          code: "23505",
          severity: "ERROR"
        }
      )
    );
    expect(error.message).toBe("");
  });

  it("withholds a programming error's message", () => {
    for (const thrown of [
      new TypeError("Cannot read properties of undefined (reading 'id')"),
      new ReferenceError("row is not defined"),
      new RangeError("Invalid array length"),
      new SyntaxError("Unexpected token")
    ]) {
      const error = toError(thrown);
      expect(error.message).toBe("");
      expect(error.status).toBe(500);
    }
  });
});
