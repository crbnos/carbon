// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  NO_UNIT_RECORDS,
  pressTimer,
  withRecord
} from "./ShopFloorPreview.assembly.sample";
import { IDLE_LABOR } from "./ShopFloorPreview.sample";

describe("pressTimer", () => {
  it("starts an idle timer of the pressed type", () => {
    expect(pressTimer(IDLE_LABOR, "Setup", 100)).toEqual({
      workType: "Setup",
      since: 100,
      banked: { Setup: 0, Labor: 0, Machine: 0 }
    });
  });

  it("pauses the running type and banks its time", () => {
    const running = pressTimer(IDLE_LABOR, "Labor", 100);
    expect(pressTimer(running, "Labor", 600)).toEqual({
      workType: "Labor",
      since: null,
      banked: { Setup: 0, Labor: 500, Machine: 0 }
    });
  });

  it("starting another type ends the running one first", () => {
    const running = pressTimer(IDLE_LABOR, "Labor", 100);
    expect(pressTimer(running, "Machine", 400)).toEqual({
      workType: "Machine",
      since: 400,
      banked: { Setup: 0, Labor: 300, Machine: 0 }
    });
  });
});

describe("withRecord", () => {
  it("keeps each unit's records apart", () => {
    const one = withRecord(NO_UNIT_RECORDS, 0, "step", { createdBy: "me" });
    const two = withRecord(one, 1, "step", { createdBy: "me" });
    const cleared = withRecord(two, 0, "step", null);
    expect(cleared.get(0)?.has("step")).toBe(false);
    expect(cleared.get(1)?.has("step")).toBe(true);
    expect(one.get(1)).toBeUndefined();
  });
});
