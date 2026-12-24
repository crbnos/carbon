// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyDraftChanges,
  draftChangesOf,
  firmableStatusOf,
  notOrderedPlannedOrderRows,
  plannedOrderChangeOf,
  suggestedPlannedOrderIds
} from "./planned-order-firm";

const planned = {
  id: "po-1",
  status: "Planned",
  quantity: "25",
  dueDate: "2026-03-10"
};

describe("plannedOrderChangeOf", () => {
  it("firms an unedited row as MRP planned it", () => {
    expect(
      plannedOrderChangeOf({ quantity: 25, dueDate: "2026-03-10" }, planned)
    ).toEqual({ action: "firmPlannedOrder", id: "po-1" });
  });

  it("unfirms a Firm order whose row holds its saved numbers", () => {
    expect(
      plannedOrderChangeOf(
        { quantity: 25, dueDate: "2026-03-10" },
        { ...planned, status: "Firm" }
      )
    ).toEqual({ action: "unfirmPlannedOrder", id: "po-1" });
  });

  it("saves an edited row on its Firm order instead of unfirming it", () => {
    expect(
      plannedOrderChangeOf(
        { quantity: 40, dueDate: "2026-03-12" },
        { ...planned, status: "Firm" }
      )
    ).toEqual({
      action: "updatePlannedOrder",
      id: "po-1",
      quantity: 40,
      dueDate: "2026-03-12"
    });
  });

  it("saves only the edited quantity of a job row", () => {
    expect(
      plannedOrderChangeOf({ quantity: 30, dueDate: "2026-03-10" }, planned)
    ).toEqual({ action: "updatePlannedOrder", id: "po-1", quantity: 30 });
  });

  it("reads a purchase row in purchase units, rounded up as it was seeded", () => {
    // 25 inventory units at 10 a purchase unit show as 3 purchase units
    expect(
      plannedOrderChangeOf({ quantity: 3, dueDate: "2026-03-10" }, planned, 10)
    ).toEqual({ action: "firmPlannedOrder", id: "po-1" });
  });

  it("saves an edited purchase row in inventory units", () => {
    expect(
      plannedOrderChangeOf({ quantity: 4, dueDate: "2026-03-10" }, planned, 10)
    ).toEqual({ action: "updatePlannedOrder", id: "po-1", quantity: 40 });
  });
});

describe("firmableStatusOf", () => {
  it("offers Firm / Unfirm only on a Planned or Firm order", () => {
    expect(firmableStatusOf({ status: "Planned" })).toBe("Planned");
    expect(firmableStatusOf({ status: "Firm" })).toBe("Firm");
    expect(firmableStatusOf({ status: "Converted" })).toBeNull();
    expect(firmableStatusOf(undefined)).toBeNull();
  });
});

describe("notOrderedPlannedOrderRows", () => {
  it("lists the planned orders no suggestion stands for, up to the horizon, with or without an action", () => {
    const ids = suggestedPlannedOrderIds([
      { plannedOrderId: "a" },
      { plannedOrderId: undefined },
      {}
    ]);
    const rows = [
      { id: "a", dueDate: "2026-03-10", action: { id: "expedite" } },
      { id: "b", dueDate: "2026-03-10", action: null },
      { id: "after", dueDate: "2026-03-11", action: { id: "cancel" } }
    ];
    expect(notOrderedPlannedOrderRows(rows, ids, "2026-03-10")).toEqual([
      rows[1]
    ]);
    expect(notOrderedPlannedOrderRows(rows, ids, null)).toEqual([
      rows[1],
      rows[2]
    ]);
  });
});

describe("draftChangesOf and applyDraftChanges", () => {
  const order = (
    plannedOrderId: string | undefined,
    quantity: number,
    dueDate: string
  ) => ({ plannedOrderId, quantity, dueDate, startDate: dueDate });

  it("has no changes for an untouched draft", () => {
    const seed = [order("a", 170, "2026-12-20"), order("b", 75, "2027-01-24")];
    expect(draftChangesOf(seed, [...seed])).toBeNull();
  });

  it("keeps a removed suggestion removed when the new plan resizes its order", () => {
    const seed = [order("a", 170, "2026-12-20"), order("b", 75, "2027-01-24")];
    const changes = draftChangesOf(seed, [seed[1]])!;
    const replanned = [
      order("a", 95, "2026-12-20"),
      order("b", 75, "2027-01-24"),
      order("c", 75, "2027-01-24")
    ];
    expect(applyDraftChanges(replanned, changes)).toEqual([
      replanned[1],
      replanned[2]
    ]);
  });

  it("keeps an edit on the planned order it was made on", () => {
    const seed = [order("a", 170, "2026-12-20")];
    const changes = draftChangesOf(seed, [{ ...seed[0], quantity: 120 }])!;
    expect(applyDraftChanges([order("a", 95, "2026-12-20")], changes)).toEqual([
      { ...order("a", 95, "2026-12-20"), quantity: 120 }
    ]);
  });

  it("keeps a moved date on the new plan's quantity", () => {
    const seed = [order("a", 170, "2026-12-20")];
    const rescheduled = {
      ...seed[0],
      dueDate: "2027-01-02",
      startDate: "2026-12-26"
    };
    const changes = draftChangesOf(seed, [rescheduled])!;
    expect(applyDraftChanges([order("a", 95, "2026-12-20")], changes)).toEqual([
      { ...rescheduled, quantity: 95 }
    ]);
  });

  it("keeps a row the planner added, after the plan's rows", () => {
    const seed = [order("a", 75, "2027-01-24")];
    const added = order(undefined, 5, "2027-03-01");
    const changes = draftChangesOf(seed, [...seed, added])!;
    const replanned = [order("c", 60, "2027-01-24")];
    expect(applyDraftChanges(replanned, changes)).toEqual([
      ...replanned,
      added
    ]);
  });

  it("keeps a removed policy split row removed by its values", () => {
    const seed = [
      order(undefined, 10, "2027-01-24"),
      order(undefined, 10, "2027-01-25")
    ];
    const changes = draftChangesOf(seed, [seed[0]])!;
    expect(applyDraftChanges(seed, changes)).toEqual([seed[0]]);
  });

  it("names no planned order on a draft row whose order is gone", () => {
    const seed = [order("c", 75, "2027-01-24")];
    const stale = order("gone", 75, "2027-02-14");
    const changes = draftChangesOf(seed, [...seed, stale])!;
    expect(changes.added).toEqual([{ ...stale, plannedOrderId: undefined }]);
  });
});
