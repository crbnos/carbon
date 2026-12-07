// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { historyRefs } from "./accounting-history-sync";

describe("historyRefs", () => {
  // A payment sent before its invoice would push the invoice itself, outside
  // the history run's own accounting.
  it("sends documents before the payments that settle them", () => {
    expect(
      historyRefs({
        payment: ["pay_1"],
        journalEntry: ["je_1"],
        invoice: ["inv_1"],
        bill: ["bill_1"],
        creditMemo: ["cm_1"],
        supplierCredit: ["sc_1"]
      })
    ).toEqual([
      { entityType: "invoice", entityId: "inv_1" },
      { entityType: "bill", entityId: "bill_1" },
      { entityType: "creditMemo", entityId: "cm_1" },
      { entityType: "supplierCredit", entityId: "sc_1" },
      { entityType: "journalEntry", entityId: "je_1" },
      { entityType: "payment", entityId: "pay_1" }
    ]);
  });
});
