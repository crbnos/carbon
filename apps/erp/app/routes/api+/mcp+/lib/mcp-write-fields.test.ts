// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unknownArguments } from "@carbon/ee/mcp";
import { today } from "@internationalized/date";
import { expect, it } from "vitest";
import type { z } from "zod";
import { updateFixedAsset } from "~/modules/accounting/accounting.server";
import {
  createMemo,
  createPurchaseInvoiceLine,
  updateMemo,
  updatePayment,
  updatePurchaseInvoice,
  updatePurchaseInvoiceLine
} from "~/modules/invoicing/invoicing.server";
import metadata from "./tool-metadata.json";

const date = today("UTC").toString();
const customFields = { inspectionRequired: true };
const memo = {
  memoId: "CM-1",
  direction: "Credit",
  supplierId: "supplier-1",
  memoDate: date,
  currencyCode: "USD",
  exchangeRate: 1,
  netAmount: 500,
  customFields
};
const line = {
  invoiceId: "invoice-1",
  invoiceLineType: "G/L Account",
  accountId: "account-expense",
  description: "Calibration",
  quantity: 1,
  supplierUnitPrice: 500,
  supplierShippingCost: 0,
  taxPercent: 0,
  customFields
};
const unexpected = { unexpected: true };
type Input = Record<string, unknown>;
const payment = {
  id: "payment-1",
  paymentId: "PAY-1",
  paymentType: "Disbursement",
  supplierId: "supplier-1",
  paymentDate: date,
  currencyCode: "USD",
  totalAmount: 500,
  bankAccount: "account-bank",
  paymentMethod: "Check",
  checkNumber: "004012",
  purchaseOrderId: "po-1",
  customFields
};

it("accepts a cleared contract and purchase order while enforcing payment details", () => {
  const cleared = {
    ...payment,
    customerContractId: null,
    purchaseOrderId: null
  };
  expect(updatePayment.input.parse(cleared)).toMatchObject({
    customerContractId: undefined,
    purchaseOrderId: undefined
  });
  for (const invalid of [
    { paymentMethod: "Wire" },
    { customerId: "customer-1" },
    { customerContractId: "contract-1" }
  ]) {
    expect(
      updatePayment.input.safeParse({ ...payment, ...invalid }).success
    ).toBe(false);
  }
});

it("publishes fixed asset creation status as an optional string", () => {
  const published = metadata.tools.find(
    (tool) => tool.name === "accounting_insertFixedAsset"
  )?.schema;

  expect(published).toMatchObject({
    properties: { status: { type: "string" } }
  });
  expect(published?.required ?? []).not.toContain("status");
});

// An extra field must refuse the whole save without closing the custom field map.
it.each<[string, z.ZodType, Input, Input]>([
  [
    "invoicing_updatePurchaseInvoice",
    updatePurchaseInvoice.input,
    {
      id: "invoice-1",
      invoiceId: "BILL-1",
      supplierReference: null,
      datePaid: null,
      customFields
    },
    { status: "Draft" }
  ],
  [
    "invoicing_updatePayment",
    updatePayment.input,
    payment,
    { status: "Posted" }
  ],
  ["invoicing_createMemo", createMemo.input, memo, unexpected],
  [
    "invoicing_updateMemo",
    updateMemo.input,
    { ...memo, id: "memo-1" },
    { status: "Posted" }
  ],
  [
    "invoicing_createPurchaseInvoiceLine",
    createPurchaseInvoiceLine.input,
    line,
    unexpected
  ],
  [
    "invoicing_updatePurchaseInvoiceLine",
    updatePurchaseInvoiceLine.input,
    { ...line, id: "line-1" },
    unexpected
  ],
  [
    "accounting_updateFixedAsset",
    updateFixedAsset.input,
    {
      id: "asset-1",
      name: "Bench Press",
      description: null,
      customFields: { inspection: { required: true } }
    },
    { status: "Active", acquisitionCost: 5000, accumulatedDepreciation: 500 }
  ]
])(
  "%s preserves listed fields and names every unlisted field",
  (name, schema, input, extras) => {
    const keys = Object.keys(extras);
    const withExtras = { ...input, ...extras };

    expect(schema.safeParse(input)).toEqual({ success: true, data: input });
    expect(schema.safeParse(withExtras)).toMatchObject({
      success: false,
      error: { issues: [{ code: "unrecognized_keys", keys }] }
    });

    const published = metadata.tools.find((tool) => tool.name === name)?.schema;
    expect(unknownArguments(published, input)).toEqual([]);
    expect(unknownArguments(published, withExtras)).toEqual(keys);
  }
);
