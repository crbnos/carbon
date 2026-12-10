// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { formatWait } from "./formatWait";

const since = "2026-12-10T08:00:00.000Z";
const at = (iso: string) => Date.parse(iso);

describe("formatWait", () => {
  it.each([
    ["2026-12-10T08:00:00.000Z", "0:00"],
    ["2026-12-10T08:02:14.900Z", "2:14"],
    ["2026-12-10T08:59:59.000Z", "59:59"],
    ["2026-12-10T09:05:03.000Z", "1:05:03"]
  ])("shows the wait at %s as %s", (now, shown) => {
    expect(formatWait(since, at(now))).toBe(shown);
  });

  // The server clock snapshot is 0; a clock behind the call never shows a negative wait.
  it("shows no negative wait when the clock is behind the call", () => {
    expect(formatWait(since, 0)).toBe("0:00");
  });
});
