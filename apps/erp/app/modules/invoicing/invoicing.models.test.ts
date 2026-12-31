// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  invoiceSettlementValidator,
  isInvoicePayable,
  memoPage,
  memoValidator,
  paymentJournalDifference,
  paymentUpdateValidator,
  paymentValidator,
  purchaseInvoiceRoundingAmount,
  purchaseInvoiceSupplierChange,
  salesInvoiceCustomerChange,
  salesInvoiceLineValidator
} from "./invoicing.models";

describe("paymentValidator", () => {
  const receipt = {
    paymentType: "Receipt",
    paymentDate: "2026-05-19",
    currencyCode: "USD",
    totalAmount: 100,
    bankAccount: "acc1"
  };
  const base = (overrides: Record<string, unknown>) =>
    paymentValidator.safeParse({ ...receipt, ...overrides });

  it.each([{}, { exchangeRate: "" }])(
    "defaults the rate only when creating a payment with %o",
    (fields) => {
      const input = { ...receipt, customerId: "cust1", ...fields };
      expect(paymentValidator.parse(input).exchangeRate).toBe(1);
      expect(paymentUpdateValidator.parse(input).exchangeRate).toBeUndefined();
    }
  );

  // Exactly one party; either direction is legal for a customer or a supplier
  // (refunds), an employee only receives a reimbursement payout.
  it.each([
    ["Receipt", { customerId: "cust1" }, true],
    ["Disbursement", { supplierId: "supp1" }, true],
    ["Disbursement", { customerId: "cust1" }, true],
    ["Receipt", { supplierId: "supp1" }, true],
    ["Disbursement", { employeeId: "emp1" }, true],
    ["Receipt", {}, false],
    ["Disbursement", {}, false],
    ["Receipt", { customerId: "cust1", supplierId: "supp1" }, false],
    ["Disbursement", { customerId: "cust1", supplierId: "supp1" }, false],
    ["Disbursement", { employeeId: "emp1", customerId: "cust1" }, false],
    ["Disbursement", { employeeId: "emp1", supplierId: "supp1" }, false]
  ])("%s with %o parses: %s", (paymentType, parties, success) => {
    expect(base({ paymentType, ...parties }).success).toBe(success);
  });

  it("keeps a supplier check number as text, including its leading zeros", () => {
    expect(
      base({
        paymentType: "Disbursement",
        supplierId: "supp1",
        paymentMethod: "Check",
        checkNumber: " 004012 "
      }).data
    ).toMatchObject({ paymentMethod: "Check", checkNumber: "004012" });
  });

  it.each([
    { paymentMethod: "Cheque" },
    { paymentMethod: "Wire", checkNumber: "004012" },
    { checkNumber: "004012" }
  ])("refuses inconsistent payment details %o", (fields) => {
    expect(base({ customerId: "cust1", ...fields }).success).toBe(false);
  });
});

describe("invoiceSettlementValidator", () => {
  const base = (overrides: Record<string, unknown>) =>
    invoiceSettlementValidator.safeParse({
      paymentId: "p1",
      appliedAmount: 50,
      discountAmount: 0,
      writeOffAmount: 0,
      targetExchangeRate: 1,
      sourceExchangeRate: 1,
      appliedDate: "2026-05-19",
      ...overrides
    });

  it.each([
    [{ appliedAmount: 0 }, false],
    [{ appliedAmount: 0, discountAmount: 5 }, true],
    [{ appliedAmount: 0, writeOffAmount: 5 }, true]
  ])("needs a non-zero component: %o parses %s", (amounts, success) => {
    expect(base({ targetSalesInvoiceId: "si1", ...amounts }).success).toBe(
      success
    );
  });

  it("keeps the exact document principal when its rounded base is zero", () => {
    const result = base({
      targetSalesInvoiceId: "si1",
      appliedAmount: 0,
      sourceAmount: 0.01,
      sourceExchangeRate: 100000,
      targetExchangeRate: 100000
    });
    expect(result.data?.sourceAmount).toBe(0.01);
  });
});

describe("isInvoicePayable", () => {
  it.each([
    ["Partially Paid", 25, true],
    ["Submitted", 0.01, true],
    ["Overdue", 100, true],
    // A foreign document remainder below one base cent is still owed.
    ["Partially Paid", 0.003, true],
    ["Paid", 0, false],
    ["Submitted", 0, false],
    ["Voided", 100, false],
    ["Draft", 100, false],
    ["Pending", 100, false],
    [null, null, false],
    [undefined, undefined, false]
  ])("%s with balance %s → %s", (status, balance, payable) => {
    expect(isInvoicePayable(status, balance)).toBe(payable);
  });
});

// Every party × direction is legal: deriving direction from the party once
// made a customer Debit / supplier Credit memo unauthorable.
describe("memoValidator", () => {
  const base = {
    memoDate: "2026-09-28",
    currencyCode: "USD",
    amount: "100",
    exchangeRate: "1"
  };

  it.each([
    [{ customerId: "cust_1" }, "Credit"],
    [{ customerId: "cust_1" }, "Debit"],
    [{ supplierId: "sup_1" }, "Credit"],
    [{ supplierId: "sup_1" }, "Debit"]
  ] as const)("accepts %o in the %s direction", (party, direction) => {
    expect(
      memoValidator.safeParse({ ...base, direction, ...party }).data?.direction
    ).toBe(direction);
  });

  it.each([{}, { customerId: "cust_1", supplierId: "sup_1" }])(
    "requires exactly one party, refusing %o",
    (parties) => {
      expect(
        memoValidator.safeParse({ ...base, direction: "Credit", ...parties })
          .success
      ).toBe(false);
    }
  );

  it("requires a direction rather than defaulting one", () => {
    expect(
      memoValidator.safeParse({ ...base, customerId: "cust_1" }).success
    ).toBe(false);
  });

  it("takes the form's net amount and tax code", () => {
    const { amount: _gross, ...withoutGross } = base;
    const result = memoValidator.safeParse({
      ...withoutGross,
      direction: "Credit",
      customerId: "cust_1",
      netAmount: "1000",
      taxCodeId: "txc_1"
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({
        netAmount: 1000,
        taxCodeId: "txc_1"
      });
      expect(result.data.amount).toBeUndefined();
    }
  });

  it("refuses a memo with neither a net nor a gross amount", () => {
    const { amount: _gross, ...withoutGross } = base;
    expect(
      memoValidator.safeParse({
        ...withoutGross,
        direction: "Credit",
        customerId: "cust_1"
      }).success
    ).toBe(false);
  });

  it("refuses a tax code on a gross amount, which would need tax worked out backwards", () => {
    expect(
      memoValidator.safeParse({
        ...base,
        direction: "Credit",
        customerId: "cust_1",
        taxCodeId: "txc_1"
      }).success
    ).toBe(false);
  });
});

describe("invoice party change", () => {
  const eur = { currencyCode: "EUR", exchangeRate: 0.92 };

  it("takes the invoice customer's currency, never the sold-to customer", () => {
    expect(salesInvoiceCustomerChange("cust_billing", eur)).toEqual({
      invoiceCustomerId: "cust_billing",
      invoiceCustomerContactId: null,
      invoiceCustomerLocationId: null,
      ...eur
    });
  });

  it("sets the invoice supplier and takes its currency, never the supplier", () => {
    expect(purchaseInvoiceSupplierChange("supp_billing", null)).toEqual({
      invoiceSupplierId: "supp_billing",
      invoiceSupplierContactId: null,
      invoiceSupplierLocationId: null
    });
    expect(purchaseInvoiceSupplierChange("supp_billing", eur)).toEqual({
      invoiceSupplierId: "supp_billing",
      invoiceSupplierContactId: null,
      invoiceSupplierLocationId: null,
      ...eur
    });
  });
});

describe("salesInvoiceLineValidator: a Service line with no item", () => {
  // A service job's labor line, as the line form posts it: no item, method
  // or location.
  const labor = {
    invoiceId: "inv1",
    invoiceLineType: "Service",
    description: "Labor",
    quantity: 3,
    unitPrice: 95
  };

  it("accepts an edit of an existing line", () => {
    expect(
      salesInvoiceLineValidator.safeParse({ ...labor, id: "line1" }).success
    ).toBe(true);
  });

  it("refuses a new line: a new Service line needs an item", () => {
    const r = salesInvoiceLineValidator.safeParse(labor);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((issue) => issue.path)).toContainEqual([
      "itemId"
    ]);
  });

  it("refuses the type Labor: old Labor lines save as Service", () => {
    expect(
      salesInvoiceLineValidator.safeParse({
        ...labor,
        id: "line1",
        invoiceLineType: "Labor"
      }).success
    ).toBe(false);
  });
});

describe("memoPage", () => {
  it("gives a memo with a supplier Supplier Credits, one with a customer Credit Memos", () => {
    expect(memoPage({ supplierId: "s1", customerId: null })).toBe(
      "invoicing.supplierCredits"
    );
    expect(memoPage({ supplierId: null, customerId: "c1" })).toBe(
      "invoicing.creditMemos"
    );
    expect(memoPage("supplier")).toBe("invoicing.supplierCredits");
    expect(memoPage("customer")).toBe("invoicing.creditMemos");
  });
});

describe("paymentJournalDifference", () => {
  const line = (
    accountId: string,
    description: string,
    amount: number,
    documentLineReference: string | null = null
  ) => ({ accountId, description, amount, documentLineReference });

  it("is what unapplying one invoice changes", () => {
    const before = [
      line("bank", "Bank / Cash", 100),
      line("ar", "Accounts Receivable", 70, "inv1"),
      line("ar", "Accounts Receivable", 30, "inv2")
    ];
    const after = [
      line("bank", "Bank / Cash", 100),
      line("ar", "Accounts Receivable", 30, "inv2"),
      line("ar", "Accounts Receivable (on-account credit)", 70)
    ];
    expect(paymentJournalDifference(before, after)).toEqual([
      line("ar", "Accounts Receivable (on-account credit)", 70),
      line("ar", "Accounts Receivable", -70, "inv1")
    ]);
  });
});

describe("purchaseInvoiceRoundingAmount", () => {
  it("allows exactly 100 minor units and refuses more", () => {
    expect(purchaseInvoiceRoundingAmount(10, 11, 2)).toEqual({ amount: 1 });
    expect(purchaseInvoiceRoundingAmount(10, 11.01, 2)).toHaveProperty(
      "refusal"
    );
  });
});
