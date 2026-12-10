// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { computeEventIds } from "./event-ids";

const base = {
  id: "po_1",
  companyId: "co_1",
  status: "Draft",
  supplierId: "sup_1",
  notes: "before",
  updatedAt: "2026-07-30T00:00:00.000Z",
  updatedBy: "usr_1"
};

describe("computeEventIds", () => {
  it("maps an INSERT to the table's created event", () => {
    expect(
      computeEventIds({
        table: "purchaseOrder",
        operation: "INSERT",
        old: null,
        new: base
      })
    ).toEqual(["purchaseOrder.created"]);
  });

  it("maps a DELETE to the table's deleted event", () => {
    expect(
      computeEventIds({
        table: "purchaseOrder",
        operation: "DELETE",
        old: base,
        new: null
      })
    ).toEqual(["purchaseOrder.deleted"]);
  });

  it("returns nothing for a table with no catalog events", () => {
    expect(
      computeEventIds({
        table: "notARealTable",
        operation: "INSERT",
        old: null,
        new: { id: "x", companyId: "co_1" }
      })
    ).toEqual([]);
  });
});

describe("custom-field events", () => {
  const update = (
    table: string,
    oldFields: Record<string, unknown> | undefined,
    newFields: Record<string, unknown> | undefined
  ) =>
    computeEventIds({
      table,
      operation: "UPDATE",
      old: { ...base, customFields: oldFields },
      new: { ...base, customFields: newFields }
    });

  it("emits nothing for an untouched custom field", () => {
    expect(update("purchaseOrder", { cf_1: "a" }, { cf_1: "a" })).toEqual([]);
  });

  // Item custom fields live on the subtypes; the catalog triggers on `item`.
  it("emits nothing for item", () => {
    expect(update("item", { cf_1: "a" }, { cf_1: "b" })).toEqual([]);
  });

  it("puts the watched column's id first when both changed", () => {
    expect(
      computeEventIds({
        table: "purchaseOrder",
        operation: "UPDATE",
        old: { ...base, status: "Draft", customFields: { cf_1: "a" } },
        new: { ...base, status: "Planned", customFields: { cf_1: "b" } }
      })
    ).toEqual([
      "purchaseOrder.status.changed",
      "purchaseOrder.customFields.cf_1.changed"
    ]);
  });
});
