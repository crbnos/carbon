// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  adjustmentModalDefaults,
  adjustmentModalStateForOpen
} from "./adjustmentModalState";

describe("adjustmentModalDefaults", () => {
  it("starts with no row picked and nothing editing", () => {
    // A plain-inventory item must see no editing session, no storage unit,
    // and no tracked entity — the state a batch item's session resets to.
    expect(adjustmentModalDefaults()).toEqual({
      quantity: 1,
      selectedStorageUnitId: null,
      selectedTrackedEntityId: null,
      selectedReadableId: null,
      selectedProjectId: null,
      isEditingRow: false,
      adjustmentType: "Set Quantity"
    });
  });
});

describe("adjustmentModalStateForOpen", () => {
  it("opens an existing batch row for editing with its values prefilled", () => {
    expect(
      adjustmentModalStateForOpen(
        {
          storageUnitId: "su-1",
          trackedEntityId: "batch-9",
          readableId: "B-009",
          currentQuantity: 3,
          projectId: null
        },
        { isSerial: false }
      )
    ).toMatchObject({
      quantity: 3,
      selectedStorageUnitId: "su-1",
      selectedTrackedEntityId: "batch-9",
      selectedReadableId: "B-009",
      selectedProjectId: null,
      isEditingRow: true,
      adjustmentType: "Set Quantity"
    });
  });

  it("opens a blank entry without carrying the previous session's quantity", () => {
    // The bug class of #310: state from one modal session leaking into the
    // next. A blank open always starts from the default quantity.
    expect(
      adjustmentModalStateForOpen({}, { isSerial: false })
    ).toMatchObject({
      quantity: 1,
      selectedStorageUnitId: null,
      selectedTrackedEntityId: null,
      selectedReadableId: null,
      isEditingRow: false
    });
  });

  it("defaults a new serial adjustment to a selectable option", () => {
    // A new serial unit has no "Set Quantity" option in the modal's list.
    expect(
      adjustmentModalStateForOpen({}, { isSerial: true }).adjustmentType
    ).toBe("Positive Adjmt.");
  });

  it("keeps Set Quantity when editing an existing serial row", () => {
    expect(
      adjustmentModalStateForOpen(
        { storageUnitId: "su-1", trackedEntityId: "serial-1", currentQuantity: 1 },
        { isSerial: true }
      ).adjustmentType
    ).toBe("Set Quantity");
  });

  it("keeps a null projectId as null, not undefined", () => {
    // The component renders a hidden projectId input only for project stock.
    expect(
      adjustmentModalStateForOpen({ projectId: null }, { isSerial: false })
        .selectedProjectId
    ).toBeNull();
  });
});
