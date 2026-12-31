// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { serialCompletionSpawn } from "./serial-units";

const unit = {
  unitQuantity: 1,
  unitConsumed: false,
  units: 5,
  operationQuantity: 5
};

describe("serialCompletionSpawn", () => {
  // A job of 5 starts as one seed holding all 5: completing it cuts it to
  // one, and the other 4 go to the next unit.
  it("passes an unsplit seed's other units to the next unit", () => {
    expect(
      serialCompletionSpawn({ ...unit, unitQuantity: 5, units: 1 })
    ).toEqual({ seedUnitsLeft: 4, nextUnits: 4 });
  });

  it("makes the next unit while the units number fewer than the operation quantity", () => {
    expect(serialCompletionSpawn({ ...unit, units: 3 })).toEqual({
      seedUnitsLeft: 0,
      nextUnits: 1
    });
  });

  it("makes no unit once every unit exists", () => {
    expect(serialCompletionSpawn(unit)).toEqual({
      seedUnitsLeft: 0,
      nextUnits: 0
    });
  });
});
