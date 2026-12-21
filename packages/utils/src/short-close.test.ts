// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  getCompletionAfterQuantityChange,
  getRemainingQuantityToInvoice,
  type ShortCloseInvoicingLine
} from "./short-close";

const line = (
  overrides: Partial<ShortCloseInvoicingLine>
): ShortCloseInvoicingLine => ({
  purchaseQuantity: 9,
  quantityReceived: 0,
  quantityInvoiced: 0,
  receivedComplete: false,
  ...overrides
});

it("partial invoice against an open line leaves the remainder", () => {
  const l = line({ quantityReceived: 2, quantityInvoiced: 4 });
  expect(getRemainingQuantityToInvoice(l)).toEqual(5);
});

it("over-invoiced short-closed line clamps to zero", () => {
  const l = line({
    quantityReceived: 2,
    quantityInvoiced: 5,
    receivedComplete: true
  });
  expect(getRemainingQuantityToInvoice(l)).toEqual(0);
});

it("a short-closed line stays closed when its quantity changes", () => {
  // Ordered 9, received 2, Stop Receiving, then raised to 12.
  const l = line({ quantityReceived: 2, receivedComplete: true });
  expect(getCompletionAfterQuantityChange(l, 12)).toEqual({
    receivedComplete: true,
    invoicedComplete: false
  });
  expect(
    getCompletionAfterQuantityChange({ ...l, quantityInvoiced: 2 }, 12)
  ).toEqual({ receivedComplete: true, invoicedComplete: true });
});

it("a short-close settled by matching the quantity reopens on a later raise", () => {
  // Ordered 9, received 2, Stop Receiving, set to 2, then raised to 12.
  const settled = line({
    purchaseQuantity: 2,
    quantityReceived: 2,
    receivedComplete: true
  });
  expect(getCompletionAfterQuantityChange(settled, 12)).toEqual({
    receivedComplete: false,
    invoicedComplete: false
  });
});
