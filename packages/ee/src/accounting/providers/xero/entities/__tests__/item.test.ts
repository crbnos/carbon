// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { expect, it } from "vitest";
import type { Accounting } from "../../../../core/types";
import { buildXeroItem } from "../item";

/**
 * Xero items are pushed NON-TRACKED so the provider never books inventory
 * (bills) or COGS (invoices) — per-SKU valuation stays in Carbon. On create
 * we force `IsTrackedAsInventory: false`; on update we OMIT it (Xero rejects
 * untracking an item with stock/transactions) and warn if the remote is still
 * tracked.
 */

const item = (overrides: Partial<Accounting.Item> = {}): Accounting.Item =>
  ({
    id: "item-1",
    code: "WIDGET-1",
    name: "Widget",
    description: "A widget",
    companyId: "company-1",
    type: "Part",
    unitOfMeasureCode: "EA",
    unitCost: 10,
    unitSalePrice: 25,
    isPurchased: true,
    isSold: true,
    isTrackedAsInventory: true,
    updatedAt: "2026-08-04T00:00:00.000Z",
    ...overrides
  }) as unknown as Accounting.Item;

it("forces a new item non-tracked", () => {
  expect(buildXeroItem(item(), null, null)).toEqual({
    payload: {
      ItemID: null,
      Code: "WIDGET-1",
      Name: "Widget",
      Description: "A widget",
      IsPurchased: true,
      IsSold: true,
      PurchaseDetails: { UnitPrice: 10 },
      SalesDetails: { UnitPrice: 25 },
      IsTrackedAsInventory: false
    },
    stillTracked: false
  });
});

it.each([
  ["not tracked", { IsTrackedAsInventory: false }, false],
  ["still tracked", { IsTrackedAsInventory: true }, true],
  ["unreadable", null, false]
])(
  "leaves tracking out of an update, and says when Xero's item is %s",
  (_, remote, stillTracked) => {
    const update = buildXeroItem(item(), "xero-item-1", remote);
    expect(update.payload).not.toHaveProperty("IsTrackedAsInventory");
    expect(update.stillTracked).toBe(stillTracked);
  }
);
