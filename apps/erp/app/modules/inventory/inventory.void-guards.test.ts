// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findVoidShortfalls } from "./inventory.service";

const at = (
  storageUnitId: string | null,
  trackedEntityId: string | null = null
) => ({ itemId: "item", locationId: "loc", storageUnitId, trackedEntityId });

const key = (
  storageUnitId: string | null,
  trackedEntityId: string | null = null
) => ["item", "loc", storageUnitId ?? "", trackedEntityId ?? ""].join("|");

describe("findVoidShortfalls", () => {
  it("passes when the received stock is still in its bin", () => {
    expect(
      findVoidShortfalls(
        [{ ...at("A1", "lot"), quantity: -4 }],
        new Map([[key("A1", "lot"), 4]])
      )
    ).toEqual([]);
  });

  it("nets a row the same reversal puts back (consumed by a project at receipt)", () => {
    expect(
      findVoidShortfalls(
        [
          { ...at("A1"), quantity: -4 },
          { ...at("A1"), quantity: 4 }
        ],
        new Map([[key("A1"), 0]])
      )
    ).toEqual([]);
    expect(
      findVoidShortfalls(
        [
          { ...at("A1"), quantity: -4 },
          { ...at("A1"), quantity: 1 }
        ],
        new Map([[key("A1"), 2]])
      )
    ).toEqual([{ ...at("A1"), required: 3, onHand: 2 }]);
  });
});
