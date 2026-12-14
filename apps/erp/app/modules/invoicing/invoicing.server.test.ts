// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  changePurchaseInvoiceLineAccount,
  changeSalesInvoiceLineAccount,
  updatePurchaseInvoiceField,
  updateSalesInvoiceField
} from "~/modules/invoicing/invoicing.server";
import { tieOutAdjustmentLines } from "~/modules/invoicing/invoicing.service";

describe("a tie-out adjustment", () => {
  const lines = (side: "receivables" | "payables", variance: number) =>
    tieOutAdjustmentLines({
      side,
      variance,
      controlAccount: "control",
      offsetAccount: "rounding",
      description: "adjustment"
    }).map(({ accountId, debit, credit }) => ({ accountId, debit, credit }));

  it("raises an understated receivables balance with a debit", () => {
    expect(lines("receivables", 12.5)).toEqual([
      { accountId: "control", debit: 12.5, credit: 0 },
      { accountId: "rounding", debit: 0, credit: 12.5 }
    ]);
    expect(lines("receivables", -3)).toEqual([
      { accountId: "control", debit: 0, credit: 3 },
      { accountId: "rounding", debit: 3, credit: 0 }
    ]);
  });

  it("raises an understated payables balance with a credit", () => {
    expect(lines("payables", 12.5)).toEqual([
      { accountId: "control", debit: 0, credit: 12.5 },
      { accountId: "rounding", debit: 12.5, credit: 0 }
    ]);
    expect(lines("payables", -3)).toEqual([
      { accountId: "control", debit: 3, credit: 0 },
      { accountId: "rounding", debit: 0, credit: 3 }
    ]);
  });
});

// No handle is reachable: each refusal comes before anything is read or written.
describe("an invoice operation's gate", () => {
  it("needs accounting update as well as invoicing update to change a posted line's account", async () => {
    const actor = employee({ invoicing: "all", accounting: ["view"] });
    for (const change of [
      changeSalesInvoiceLineAccount,
      changePurchaseInvoiceLineAccount
    ]) {
      const result = await change(testContext({ actor }), {
        invoiceId: "inv-1",
        lineId: "line-1",
        accountId: "acc-1"
      });
      expect(result).toBeRefused({ category: "forbidden" });
    }
  });

  it("needs Edit on the invoice's page to set a header field, which the invoice tables' RLS asks for, not on sales or purchasing", async () => {
    const actor = employee({
      sales: "all",
      purchasing: "all",
      invoicing: ["view"]
    });
    const input = { ids: ["inv-1"], value: "PO-9" };

    const sales = await updateSalesInvoiceField(testContext({ actor }), {
      ...input,
      field: "customerReference"
    });
    const purchase = await updatePurchaseInvoiceField(testContext({ actor }), {
      ...input,
      field: "supplierReference"
    });

    expect(sales).toBeRefused({ category: "forbidden" });
    expect(purchase).toBeRefused({ category: "forbidden" });
  });
});
