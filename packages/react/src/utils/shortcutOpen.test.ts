// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import { markShortcutFired, openedByShortcut } from "./shortcutOpen";

const press = () =>
  document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

// Motion after a key press reads as lag, so what a shortcut opens skips it.
describe("openedByShortcut", () => {
  beforeEach(press);

  it("is false when no shortcut ran", () => {
    expect(openedByShortcut(5_000)).toBe(false);
  });

  it("is true for what opens right after a shortcut", () => {
    markShortcutFired(5_000);
    expect(openedByShortcut(5_000)).toBe(true);
  });

  it("still holds for a route that takes a second to load", () => {
    markShortcutFired(5_000);
    expect(openedByShortcut(6_000)).toBe(true);
  });

  it("is false for what opens long after the shortcut", () => {
    markShortcutFired(5_000);
    expect(openedByShortcut(6_001)).toBe(false);
  });

  it("is false once the pointer is pressed: that open is a click", () => {
    markShortcutFired(5_000);
    press();
    expect(openedByShortcut(5_100)).toBe(false);
  });
});
