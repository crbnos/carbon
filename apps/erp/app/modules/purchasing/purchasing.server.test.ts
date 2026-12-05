// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  convertSupplierQuoteToOrder,
  finalizePurchasingRfqAndNotify,
  orderPlannedPurchases
} from "~/modules/purchasing/purchasing.server";

type Held = Parameters<typeof employee>[0];

// No handle is reachable: each refusal comes before anything is read or written.
const as = (held: Held) => testContext({ actor: employee(held) });

describe("convertSupplierQuoteToOrder", () => {
  it("refuses a role without Purchase Orders, before reading anything", async () => {
    const result = await convertSupplierQuoteToOrder(
      as({ "purchasing.supplierQuotes": "all" }),
      { id: "supplier-quote-1", selectedLines: {} }
    );
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });
});

describe("finalizePurchasingRfqAndNotify", () => {
  const finalize = (held: Held) =>
    finalizePurchasingRfqAndNotify(as(held), {
      rfqId: "rfq-1",
      suppliers: []
    });

  // The posting writes the supplier quotes as the system: the gate is the only check.
  it("refuses a role without Supplier Quotes, before reading anything", async () => {
    const result = await finalize({ "purchasing.rfqs": "all" });
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });

  it("admits a role with RFQs Edit and Supplier Quotes Create", async () => {
    const result = await finalize({
      "purchasing.rfqs": ["view", "create", "update"],
      "purchasing.supplierQuotes": ["view", "create"]
    });
    expect(result.isErr() && result.error.category).not.toBe("forbidden");
  });

  it("refuses a role that may create RFQs but not edit them", async () => {
    const result = await finalize({
      "purchasing.rfqs": ["view", "create", "delete"],
      "purchasing.supplierQuotes": "all"
    });
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });
});

describe("orderPlannedPurchases", () => {
  // An existing line is changed through updateLine or Apply, which carry the
  // status and promised-date guards: ordering it again would duplicate it.
  it("refuses an order that names an existing line, before reading anything", async () => {
    const result = await orderPlannedPurchases(as({ purchasing: ["create"] }), {
      locationId: "loc-1",
      items: [
        {
          id: "item-1",
          orders: [
            {
              startDate: null,
              dueDate: "2026-11-02",
              periodId: "period-1",
              quantity: 5,
              supplierId: "supplier-1",
              existingLineId: "pol-1"
            }
          ]
        }
      ]
    });
    expect(expectRefusal(result)).toMatchObject({
      category: "validation",
      message: "Existing orders are changed from the Open Orders list"
    });
  });
});
