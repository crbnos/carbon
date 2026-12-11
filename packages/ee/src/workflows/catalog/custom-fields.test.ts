// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { t } from "../definition/types";
import {
  buildCatalogOverlay,
  type CustomFieldDef,
  customFieldEventId,
  resolveCustomFieldEvent
} from "./custom-fields";

const field = (over: Partial<CustomFieldDef> = {}): CustomFieldDef => ({
  table: "salesOrder",
  id: "cf_1",
  name: "Rush Reason",
  dataTypeId: 5,
  listOptions: null,
  active: true,
  ...over
});

describe("buildCatalogOverlay", () => {
  it("drops an unknown DataType rather than guessing", () => {
    expect(buildCatalogOverlay([field({ dataTypeId: 99 })]).properties).toEqual(
      {}
    );
  });

  it("drops an inactive field", () => {
    expect(buildCatalogOverlay([field({ active: false })]).properties).toEqual(
      {}
    );
  });

  // Item custom fields live on part/material/tool/…; the catalog triggers on `item`.
  it("drops a table that is not a registry entity", () => {
    expect(
      buildCatalogOverlay([field({ table: "notATable" })]).properties
    ).toEqual({});
  });

  it("makes a non-List field writable with no choices", () => {
    const overlay = buildCatalogOverlay([field()]);
    expect(
      overlay.actionInputs["salesOrder.update"]?.["customFields.cf_1"]
    ).toEqual({ type: t.string, required: false });
    expect(
      overlay.labels["action.salesOrder.update.input.customFields.cf_1"]
    ).toBe("Rush Reason");
  });
});

describe("resolveCustomFieldEvent", () => {
  it("parses a well-formed id into a synthetic UPDATE event", () => {
    const id = customFieldEventId("salesOrder", "cf_1");
    expect(id).toBe("salesOrder.customFields.cf_1.changed");

    const event = resolveCustomFieldEvent(id);
    expect(event?.match).toEqual({
      table: "salesOrder",
      operation: "UPDATE",
      field: "customFields.cf_1"
    });
    expect(event?.permission).toBe("sales.salesOrders");
    expect(event?.outputs).toEqual({
      record: t.entity("salesOrder"),
      before: t.entity("salesOrder"),
      after: t.entity("salesOrder")
    });
  });

  it("refuses item", () => {
    expect(
      resolveCustomFieldEvent("item.customFields.cf_1.changed")
    ).toBeUndefined();
  });

  // A reference-only entity has no `watch` block, so it has no change events at all.
  it("refuses a reference-only entity", () => {
    expect(
      resolveCustomFieldEvent("user.customFields.cf_1.changed")
    ).toBeUndefined();
  });
});
