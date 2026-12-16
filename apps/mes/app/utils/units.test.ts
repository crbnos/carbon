// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { bySerialNumber } from "./units";

const units = (...serials: (string | null)[]) =>
  serials.map((readableId, index) => ({ id: `unit-${index}`, readableId }));

describe("bySerialNumber", () => {
  it("lists units numbered out of order by serial number, 9 before 10", () => {
    expect(
      bySerialNumber(units("SN-1", "SN-10", "SN-9", "SN-2")).map(
        (unit) => unit.readableId
      )
    ).toEqual(["SN-1", "SN-2", "SN-9", "SN-10"]);
  });

  it("lists units with no number last, in the order they were created", () => {
    expect(bySerialNumber(units(null, "SN-2", null, "SN-1"))).toEqual([
      { id: "unit-3", readableId: "SN-1" },
      { id: "unit-1", readableId: "SN-2" },
      { id: "unit-0", readableId: null },
      { id: "unit-2", readableId: null }
    ]);
  });
});
