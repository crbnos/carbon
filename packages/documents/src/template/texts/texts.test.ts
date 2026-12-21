// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { DEFAULT_DOCUMENT_SETTINGS, type DocumentTemplate } from "../schema";
import { makeText, withoutDefaultTexts } from "./index";
import type { TextEntry } from "./types";

describe("makeText rows", () => {
  const rows = [
    { key: "date", role: "field", default: "Date: {order.date}" },
    { key: "fixed", role: "field", default: "Thank you" },
    { key: "qty", role: "value", default: "{line.quantity} {line.unit}" }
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
    { key: "customer", role: "field", default: "Customer:" },
    { key: "customerValue", role: "value", default: "{c}", of: "customer" }
  ] as const satisfies readonly TextEntry[];

  it("prints no value when the user hid the row it belongs to", () => {
    const vars = { c: "Globex" };
    expect(makeText(owned, undefined, vars).prints("customerValue")).toBe(true);
    expect(
      makeText(owned, { hidden: ["customer"] }, vars).prints("customerValue")
    ).toBe(false);
  });
});

describe("withoutDefaultTexts", () => {
  // Only changed texts are stored, so a default changed in code reaches the template.
  it("drops a text that equals its default and keeps a changed, an empty and an unknown one", () => {
    const template: Pick<
      DocumentTemplate,
      "documentType" | "blocks" | "settings"
    > = {
      documentType: "purchaseOrder" as const,
      blocks: [
        {
          id: "parties",
          type: "parties",
          visible: true,
          text: { supplier: "Supplier", orderInfo: "", currency: "Money" },
          hidden: ["date"]
        },
        {
          id: "notes",
          type: "notes",
          visible: true,
          text: { notes: "Notes" }
        }
      ],
      settings: {
        ...DEFAULT_DOCUMENT_SETTINGS,
        text: { title: "Purchase Order", madeUp: "Purchase Order" }
      }
    };

    expect(withoutDefaultTexts(template)).toEqual({
      documentType: "purchaseOrder",
      blocks: [
        {
          id: "parties",
          type: "parties",
          visible: true,
          text: { orderInfo: "", currency: "Money" },
          hidden: ["date"]
        },
        { id: "notes", type: "notes", visible: true }
      ],
      settings: {
        ...DEFAULT_DOCUMENT_SETTINGS,
        text: { madeUp: "Purchase Order" }
      }
    });
  });
});
