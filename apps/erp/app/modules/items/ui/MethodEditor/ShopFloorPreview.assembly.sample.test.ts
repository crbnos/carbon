// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import {
  NO_UNIT_RECORDS,
  pressTimer,
  withRecord
} from "./ShopFloorPreview.assembly.sample";

const start = parseAbsolute("2026-01-01T08:00:00Z", "UTC");

describe("pressTimer", () => {
  it("starts an idle timer of the pressed type", () => {
    expect(pressTimer([], "Setup", start)).toEqual([
      { id: "sample-0", type: "Setup", startTime: start.toAbsoluteString() }
    ]);
  });

  it("pauses the running type and stores its seconds", () => {
    const running = pressTimer([], "Labor", start);
    expect(pressTimer(running, "Labor", start.add({ seconds: 5 }))).toEqual([
      {
        id: "sample-0",
        type: "Labor",
        startTime: start.toAbsoluteString(),
        endTime: start.add({ seconds: 5 }).toAbsoluteString(),
        duration: 5
      }
    ]);
  });

  it("starting another type ends the running one first", () => {
    const running = pressTimer([], "Labor", start);
    const next = pressTimer(running, "Machine", start.add({ seconds: 3 }));
    expect(next.map((event) => [event.type, event.duration])).toEqual([
      ["Labor", 3],
      ["Machine", undefined]
    ]);
    expect(next.filter((event) => !event.endTime)).toHaveLength(1);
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
