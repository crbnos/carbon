// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isTabBarPath } from "./MesTabBar";

describe("isTabBarPath", () => {
  // `/x` renders only for someone with no queue; on a phone, More is their only way out.
  it("shows the tab bar on the MES root, the queues and the time card, not on pushed pages", () => {
    expect(isTabBarPath("/x")).toBe(true);
    expect(isTabBarPath("/x/picking")).toBe(true);
    expect(isTabBarPath("/x/picking/")).toBe(true);
    expect(isTabBarPath("/x/picking/pl_1")).toBe(false);
  });
});
