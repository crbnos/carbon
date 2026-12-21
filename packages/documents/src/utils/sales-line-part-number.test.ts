// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { describe, expect, it } from "vitest";
import { getSalesOrderLinePartNumber, PART_NUMBER_DISPLAYS } from "./index";
import { getLineDescription as getQuoteLineDescription } from "./quote";
import { getLineDescription as getInvoiceLineDescription } from "./sales-invoice";
import {
  getLineDescription as getOrderLineDescription,
  getLineDescriptionDetails as getOrderLineDetails
} from "./sales-order";

type QuoteLine = Database["public"]["Views"]["quoteLines"]["Row"];
type OrderLine = Database["public"]["Views"]["salesOrderLines"]["Row"];
type InvoiceLine = Database["public"]["Views"]["salesInvoiceLines"]["Row"];

const orderLine = (overrides: Partial<OrderLine>) =>
  ({
    salesOrderLineType: "Part",
    itemReadableId: "P000123.B",
    ...overrides
  }) as OrderLine;

describe("sales order line part numbers", () => {
  it("never prints the customer part number in the details", () => {
    const details = getOrderLineDetails(
      orderLine({
        description: "Bracket",
        customerPartId: "C-100",
        customerPartRevision: "3",
        customerPartIdFromCustomer: "C-101"
      })
    );
    expect(details).toBe("Bracket");
    expect(details).not.toContain("C-10");
  });
});

describe("sales order screen part numbers", () => {
  it.each(PART_NUMBER_DISPLAYS)(
    "show what the order PDF prints for %s",
    (partNumberDisplay) => {
      const line = orderLine({
        customerPartId: "C-100",
        customerPartRevision: "3",
        partNumberDisplay
      });
      expect(getSalesOrderLinePartNumber(line)).toBe(
        getOrderLineDescription(line)
      );
    }
  );
});

describe("quote line part numbers", () => {
  it("prints a legacy line as before: ours, then the customer's with its revision", () => {
    expect(
      getQuoteLineDescription({
        itemReadableId: "P000123.B",
        customerPartId: "C-100",
        customerPartRevision: "3",
        partNumberDisplay: null
      } as QuoteLine)
    ).toBe("P000123.B (C-100 Rev 3)");
  });
});

describe("sales invoice line part numbers", () => {
  it("prints a legacy line as before: our part number only", () => {
    expect(
      getInvoiceLineDescription({
        invoiceLineType: "Part",
        itemId: "item_1",
        itemReadableId: "P000123.B",
        customerPartId: "C-100",
        customerPartRevision: "3",
        partNumberDisplay: null
      } as InvoiceLine)
    ).toBe("P000123.B");
  });
});
