// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noInlineSensorOptions } from "./no-inline-sensor-options";

describe("no-inline-sensor-options", () => {
  it("flags an inline options object", () => {
    expect(
      findings(
        noInlineSensorOptions,
        `const sensors = useSensors(
  useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  useSensor(KeyboardSensor, {
    coordinateGetter
  })
);`
      ).map(({ line }) => line)
    ).toEqual([2, 3]);
  });

  it("accepts a sensor with no options or a module constant", () => {
    expect(
      snippets(
        noInlineSensorOptions,
        `const sensors = useSensors(
  useSensor(MouseSensor),
  useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS)
);`
      )
    ).toEqual([]);
  });
});
