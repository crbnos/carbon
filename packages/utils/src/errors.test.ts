// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { getDatabaseErrorMessage } from "./errors";

describe("getDatabaseErrorMessage", () => {
  const messages = { duplicate: "Already exists", referenced: "Still in use" };

  it("picks the caller's message for the refused constraint", () => {
    expect(getDatabaseErrorMessage({ code: "23505" }, "Failed", messages)).toBe(
      "Already exists"
    );
    expect(getDatabaseErrorMessage({ code: "23503" }, "Failed", messages)).toBe(
      "Still in use"
    );
  });

  it("falls back for any other error, and for a constraint the caller did not name", () => {
    expect(getDatabaseErrorMessage({ code: "42501" }, "Failed", messages)).toBe(
      "Failed"
    );
    expect(getDatabaseErrorMessage(null, "Failed", messages)).toBe("Failed");
    expect(
      getDatabaseErrorMessage({ code: "23505" }, "Failed", {
        referenced: "Still in use"
      })
    ).toBe("Failed");
  });
});
