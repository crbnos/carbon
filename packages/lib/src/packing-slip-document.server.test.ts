// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { groupByShipmentLine } from "./packing-slip-document.server";

const entity = (
  id: string,
  readableId: string | null,
  line: string | null,
  index?: number
) => ({
  id,
  readableId,
  attributes: line
    ? { "Shipment Line": line, "Shipment Line Index": index }
    : {}
});

describe("groupByShipmentLine", () => {
  it("groups serials by line in the order they were assigned", () => {
    expect(
      groupByShipmentLine([
        entity("b", "41014", "line-1", 1),
        entity("c", "B-7", "line-2"),
        entity("a", "41013", "line-1", 0),
        entity("d", "41015", null)
      ])
    ).toEqual({
      "line-1": [
        { id: "a", serialBatch: "41013" },
        { id: "b", serialBatch: "41014" }
      ],
      "line-2": [{ id: "c", serialBatch: "B-7" }]
    });
  });

  it("prints the id of an entity without a number", () => {
    expect(groupByShipmentLine([entity("a", null, "line-1", 0)])).toEqual({
      "line-1": [{ id: "a", serialBatch: "a" }]
    });
  });
});
