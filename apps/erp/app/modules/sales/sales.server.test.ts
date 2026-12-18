// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  cancelContract,
  convertQuote,
  convertSalesRfq,
  createContractFromSalesOrder
} from "~/modules/sales/sales.server";

type Held = Parameters<typeof employee>[0];
type Result = Promise<{ isOk(): boolean; error?: { category: string } }>;

// No handle is reachable: a refusal comes before anything is read or written,
// and a call past it fails on the first read, in another category.
const as = (held: Held) => testContext({ actor: employee(held) });

describe("an operation that writes another page's document", () => {
  const toQuote = (held: Held): Result =>
    convertQuote(as(held), { quoteId: "quote-1", selectedLines: {} });
  const rfqToQuote = (held: Held): Result =>
    convertSalesRfq(as(held), { id: "rfq-1" });
  const contractFromOrder = (held: Held): Result =>
    createContractFromSalesOrder(as(held), {
      salesOrderId: "order-1",
      name: "Support",
      startDate: "2026-11-01",
      duration: "12",
      billingFrequency: "Month",
      billingAlignment: "Anniversary",
      billingTiming: "Advance",
      lines: [{ salesOrderLineId: "line-1", revenueType: "One-time" }]
    });
  const cancel =
    (creditUnusedTime: boolean) =>
    (held: Held): Result =>
      cancelContract(as(held), {
        customerContractId: "contract-1",
        endDate: "2026-12-31",
        reason: "Customer left",
        creditUnusedTime
      });

  it.each<[string, Held, (held: Held) => Result, boolean]>([
    [
      "a quote to an order, without Sales Orders",
      { "sales.quotes": "all" },
      toQuote,
      false
    ],
    [
      "an RFQ to a quote, without Sales RFQs",
      { "sales.quotes": "all" },
      rfqToQuote,
      false
    ],
    [
      "a contract from an order, without Service Contracts",
      { "sales.salesOrders": "all" },
      contractFromOrder,
      false
    ],
    [
      "a contract from an order, with both pages",
      { "sales.salesOrders": "all", "sales.serviceContracts": "all" },
      contractFromOrder,
      true
    ],
    [
      "a cancelled contract's credit, without invoicing",
      { sales: "all" },
      cancel(true),
      false
    ],
    [
      "a cancelled contract's credit, with invoicing",
      { sales: "all", invoicing: "all" },
      cancel(true),
      true
    ],
    [
      "a contract cancelled without credit",
      { sales: "all" },
      cancel(false),
      true
    ]
  ])("gates %s", async (_case, held, call, admitted) => {
    const { error } = await call(held);
    expect(error?.category === "forbidden").toBe(!admitted);
  });
});
