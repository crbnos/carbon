// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  actionOrderType,
  groupChangesByItem,
  matchesItemSearch,
  planningLinkOf,
  type RunChangeLike
} from "./planning-run-changes";

const change = (overrides: Partial<RunChangeLike>): RunChangeLike => ({
  change: "Created",
  itemId: "item-a",
  locationId: "loc-1",
  orderType: "Buy",
  quantity: 10,
  previousQuantity: null,
  dueDate: "2027-01-08",
  item: { readableIdWithRevision: "A-100", name: "Bracket" },
  ...overrides
});

describe("groupChangesByItem", () => {
  it("nets a run's created, updated and deleted orders of one item into one group", () => {
    const [group, ...rest] = groupChangesByItem([
      change({ quantity: 10, dueDate: "2027-01-15" }),
      change({ change: "Updated", quantity: 8, previousQuantity: 5 }),
      change({ change: "Deleted", quantity: 4, dueDate: "2027-01-01" })
    ]);
    expect(rest).toEqual([]);
    expect(group).toMatchObject({
      counts: { Created: 1, Updated: 1, Deleted: 1 },
      // +10 created, +3 updated, -4 deleted
      netQuantity: 9,
      // a deleted order's date is not a date the plan still has
      firstDueDate: "2027-01-08"
    });
  });

  // Each opens a different page: Production for Make, Purchasing for Buy.
  it("keeps an item's Make and Buy orders and its locations apart, sorted by item number", () => {
    const groups = groupChangesByItem([
      change({
        itemId: "item-b",
        item: { readableIdWithRevision: "B-200", name: "Plate" }
      }),
      change({ orderType: "Make" }),
      change({ locationId: "loc-2" }),
      change({})
    ]);
    expect(groups.map((group) => group.key)).toEqual([
      "item-a|loc-1|Buy",
      "item-a|loc-1|Make",
      "item-a|loc-2|Buy",
      "item-b|loc-1|Buy"
    ]);
  });
});

describe("matchesItemSearch", () => {
  it("finds an item by its number or its name, case blind", () => {
    expect(matchesItemSearch(change({}), "a-1")).toBe(true);
    expect(matchesItemSearch(change({}), "BRACK")).toBe(true);
    expect(matchesItemSearch(change({}), "plate")).toBe(false);
  });
});

describe("planningLinkOf", () => {
  it("opens the item's order drawer at its location, on Production for Make and Purchasing for Buy, and none for a Transfer", () => {
    expect(
      planningLinkOf({
        itemId: "item-a",
        locationId: "loc-1",
        orderType: "Make"
      })
    ).toBe("/x/production/planning?location=loc-1&item=item-a");
    expect(
      planningLinkOf({
        itemId: "item-a",
        locationId: "loc-1",
        orderType: "Buy"
      })
    ).toBe("/x/purchasing/planning?location=loc-1&item=item-a");
    expect(
      planningLinkOf({
        itemId: "item-a",
        locationId: "loc-1",
        orderType: "Transfer"
      })
    ).toBeNull();
  });
});

describe("actionOrderType", () => {
  const action = {
    type: "Expedite",
    jobId: null,
    purchaseOrderLineId: null,
    item: { replenishmentSystem: "Buy" }
  };
  it("opens a Make or an action on a job in Production, an Order or an action on a PO line in Purchasing", () => {
    expect(actionOrderType({ ...action, type: "Make" })).toBe("Make");
    expect(actionOrderType({ ...action, jobId: "job-1" })).toBe("Make");
    expect(actionOrderType({ ...action, type: "Order" })).toBe("Buy");
    expect(actionOrderType({ ...action, purchaseOrderLineId: "pol-1" })).toBe(
      "Buy"
    );
  });

  it("opens an action on a planned order by how the item is replenished, and a Transfer nowhere", () => {
    expect(
      actionOrderType({ ...action, item: { replenishmentSystem: "Make" } })
    ).toBe("Make");
    expect(actionOrderType(action)).toBe("Buy");
    expect(actionOrderType({ ...action, type: "Borrow" })).toBe("Transfer");
  });
});
