// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { type RampBill, RampBillSchema } from "../models";
import {
  importedRampBillMetadata,
  rampBillFingerprint,
  rampBillPurchaseOrderIds,
  rampBillStanding,
  readImportedRampBill
} from "../order-bills";

const coded = (id: string) => [
  {
    external_id: id,
    name: `Account ${id}`,
    category_info: { type: "GL_ACCOUNT" }
  }
];

const bill = (overrides: Partial<RampBill> = {}): RampBill => ({
  id: "bill-1",
  invoice_number: "INV-1",
  approval_status: "APPROVED",
  amount: { amount: 3000, currency_code: "USD" },
  purchase_order_id: "po-1",
  vendor: { id: "vendor-1", name: "Fasteners Ltd" },
  line_items: [
    {
      amount: { amount: 1000, currency_code: "USD" },
      purchase_order_line_item_id: "line-1",
      accounting_field_selections: coded("85")
    },
    {
      amount: { amount: 2000, currency_code: "USD" },
      purchase_order_line_item_id: "line-2",
      accounting_field_selections: coded("85")
    }
  ],
  ...overrides
});

describe("rampBillFingerprint", () => {
  it("stays the same when only dates, memos, payment or line order change", () => {
    const later = bill({
      issued_at: "2026-10-01",
      due_at: "2026-11-01",
      status: "PAID",
      payment: { id: "payment-1" },
      line_items: [...bill().line_items!]
        .reverse()
        .map((line) => ({ ...line, memo: "reworded" }))
    } as Partial<RampBill>);
    expect(rampBillFingerprint(later)).toBe(rampBillFingerprint(bill()));
  });

  it.each<[string, Partial<RampBill>]>([
    ["the amount", { amount: { amount: 3001, currency_code: "USD" } }],
    ["the currency", { amount: { amount: 3000, currency_code: "EUR" } }],
    ["the order", { purchase_order_id: "po-2" }],
    ["the vendor", { vendor: { id: "vendor-2" } }],
    ["the invoice number", { invoice_number: "INV-2" }],
    [
      "a line's account",
      {
        line_items: [
          {
            ...bill().line_items![0]!,
            accounting_field_selections: coded("90")
          },
          bill().line_items![1]!
        ]
      }
    ],
    [
      "a line's order line",
      {
        line_items: [
          { ...bill().line_items![0]!, purchase_order_line_item_id: "line-3" },
          bill().line_items![1]!
        ]
      } as Partial<RampBill>
    ]
  ])("changes with %s", (_what, change) => {
    expect(rampBillFingerprint(bill(change))).not.toBe(
      rampBillFingerprint(bill())
    );
  });
});

// Every imported bill's mapping stores its fingerprint, and a different value
// voids and reposts the invoice. The literal is what a stored mapping holds for
// this bill; it must not move.
it("gives a bill the fingerprint its mapping stored", () => {
  const selection = (id: string, name: string) => [
    { external_id: id, name, category_info: { type: "GL_ACCOUNT" } }
  ];
  const stored = RampBillSchema.parse({
    id: "bill-fixed",
    invoice_number: " INV-1042 ",
    approval_status: "APPROVED",
    status: "OPEN",
    issued_at: "2026-10-01",
    amount: { amount: 13250, currency_code: "USD" },
    purchase_order_id: "po-a",
    vendor: { id: "vendor-a", name: "Fasteners Ltd" },
    line_items: [
      {
        amount: { amount: 10000, currency_code: "USD" },
        memo: "Brackets",
        purchase_order_line_item_id: "po-line-a",
        accounting_field_selections: selection("85", "Received not invoiced")
      },
      {
        amount: { amount: 1250, currency_code: "USD" },
        memo: "Freight",
        accounting_field_selections: selection("90", "Freight in")
      }
    ],
    inventory_line_items: [
      {
        amount: { amount: 2000, currency_code: "USD" },
        quantity: 4,
        purchase_order_line_item_id: "po-line-b",
        accounting_field_selections: selection("85", "Received not invoiced")
      }
    ]
  });

  expect(rampBillFingerprint(stored)).toBe(
    String.raw`["INV-1042","USD",13250,["po-a"],"vendor-a",["[\"po-line-a\",10000,null,\"85\"]","[\"po-line-b\",2000,4,\"85\"]","[null,1250,null,\"90\"]"]]`
  );
});

describe("rampBillStanding", () => {
  it("is due only while approved and not archived", () => {
    expect(rampBillStanding(bill())).toBe("due");
    expect(rampBillStanding(bill({ archived_at: "2026-10-01" }))).toBe("gone");
    expect(rampBillStanding(bill({ approval_status: "REJECTED" }))).toBe(
      "gone"
    );
    expect(rampBillStanding(bill({ approval_status: "TERMINATED" }))).toBe(
      "gone"
    );
    expect(rampBillStanding(null)).toBe("gone");
  });

  it("waits while the bill is in approval again", () => {
    expect(rampBillStanding(bill({ approval_status: "PENDING" }))).toBe(
      "waiting"
    );
    expect(rampBillStanding(bill({ approval_status: undefined }))).toBe(
      "waiting"
    );
  });
});

describe("the import a mapping remembers", () => {
  const imported = {
    fingerprint: "f",
    currencyCode: "USD",
    coding: [{ accountId: "85", accountName: "Received", amount: 10 }]
  };

  it("reads back what it stored", () => {
    expect(readImportedRampBill(importedRampBillMetadata(imported))).toEqual(
      imported
    );
  });

  it.each([null, undefined, {}, { linkedByHand: true }])(
    "is null for a mapping that records no import: %j",
    (metadata) => {
      expect(readImportedRampBill(metadata)).toBeNull();
    }
  );
});

it("reads one or several purchase orders, each once", () => {
  expect(rampBillPurchaseOrderIds(bill())).toEqual(["po-1"]);
  expect(
    rampBillPurchaseOrderIds(bill({ purchase_order_ids: ["po-2", "po-1"] }))
  ).toEqual(["po-1", "po-2"]);
  expect(rampBillPurchaseOrderIds(bill({ purchase_order_id: null }))).toEqual(
    []
  );
});
