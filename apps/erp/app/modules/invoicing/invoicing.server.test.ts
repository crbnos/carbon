// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  changePurchaseInvoiceLineAccount,
  changeSalesInvoiceLineAccount,
  updatePurchaseInvoiceField,
  updateSalesInvoiceField
} from "~/modules/invoicing/invoicing.server";
import { tieOutAdjustmentLines } from "~/modules/invoicing/invoicing.service";
import { fromServerFn } from "~/modules/shared/shared.service";

const context = () =>
  testContext({ actor: { type: "system", onBehalfOf: "user-1" } });

describe("a server function's refusal", () => {
  const refusal = (status: number, message: string) =>
    fromServerFn(context(), { status, message }, "Failed to void charge");

  it("keeps the server function's own message, in the category its status names", () => {
    // A generic string left the user looking at a Posted charge with no idea
    // why it stayed posted.
    expect(refusal(422, "Charge is already voided")).toMatchObject({
      category: "rule",
      message: "Charge is already voided"
    });
    expect(refusal(400, "The invoice has no lines").category).toBe(
      "validation"
    );
    expect(refusal(403, "No").category).toBe("forbidden");
    expect(refusal(404, "Gone").category).toBe("notFound");
    expect(refusal(409, "Changed").category).toBe("conflict");
    // A plain throw keeps its message at 500: an authored refusal, mapped as
    // `settle` maps it.
    expect(refusal(500, "Boom")).toMatchObject({
      category: "validation",
      message: "Boom"
    });
  });

  it("falls back to the operation's message when the failure has none", () => {
    // A data-layer failure arrives with an empty message by design.
    expect(refusal(500, "")).toMatchObject({
      category: "internal",
      message: "Failed to void charge"
    });
  });
});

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
      expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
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

    expect(expectRefusal(sales)).toMatchObject({ category: "forbidden" });
    expect(expectRefusal(purchase)).toMatchObject({ category: "forbidden" });
  });
});
