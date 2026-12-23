// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { operationTimerTypes } from "./operation";

describe("operationTimerTypes", () => {
  it("gives a timer to each work type with planned time, in Setup, Labor, Machine order", () => {
    expect(operationTimerTypes({ setup: 1, labor: 0, machine: 5 })).toEqual([
      "Setup",
      "Machine"
    ]);
    expect(operationTimerTypes({ setup: 2, labor: 3, machine: 4 })).toEqual([
      "Setup",
      "Labor",
      "Machine"
    ]);
  });

  it("gives Labor when no time is planned, so time can always be recorded", () => {
    expect(operationTimerTypes({ setup: 0, labor: 0, machine: 0 })).toEqual([
      "Labor"
    ]);
  });
});
