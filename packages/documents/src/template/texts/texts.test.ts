// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { makeText } from "./index";
import type { TextEntry } from "./types";

describe("makeText rows", () => {
  const rows = [
    { key: "date", kind: "field", default: "Date: {order.date}" },
    { key: "fixed", kind: "field", default: "Thank you" },
    { key: "qty", kind: "value", default: "{line.quantity} {line.unit}" }
  ] as const satisfies readonly TextEntry[];

  it("prints a row when one variable has a value, without stray spaces", () => {
    const t = makeText(rows, undefined, {});
    const row = { "line.quantity": "", "line.unit": "EA" };
    expect(t.prints("qty", row)).toBe(true);
    expect(t("qty", row)).toBe("EA");
  });
});

describe("makeText values", () => {
  const owned = [
    { key: "customer", kind: "field", default: "Customer:" },
    { key: "customerValue", kind: "value", default: "{c}", of: "customer" }
  ] as const satisfies readonly TextEntry[];

  it("prints no value when the user hid the row it belongs to", () => {
    const vars = { c: "Globex" };
    expect(makeText(owned, undefined, vars).prints("customerValue")).toBe(true);
    expect(
      makeText(owned, { hidden: ["customer"] }, vars).prints("customerValue")
    ).toBe(false);
  });
});
