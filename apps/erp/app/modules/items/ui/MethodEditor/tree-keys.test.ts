// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { treeRowKeyAction } from "./tree-keys";

const press = (key: string, mods: Partial<Record<string, boolean>> = {}) =>
  treeRowKeyAction({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods
  });

describe("treeRowKeyAction", () => {
  it("deletes on Delete or Backspace with no modifier", () => {
    expect(press("Delete")).toBe("delete");
    expect(press("Backspace")).toBe("delete");
    expect(press("Backspace", { metaKey: true })).toBeNull();
    expect(press("Delete", { shiftKey: true })).toBeNull();
  });

  it("copies on ⌘D or Ctrl+D", () => {
    expect(press("d", { metaKey: true })).toBe("duplicate");
    expect(press("d", { ctrlKey: true })).toBe("duplicate");
    expect(press("D", { metaKey: true })).toBe("duplicate");
    expect(press("d")).toBeNull();
    expect(press("d", { metaKey: true, shiftKey: true })).toBeNull();
  });

  it("does nothing on any other key", () => {
    expect(press("Enter")).toBeNull();
    expect(press("x", { metaKey: true })).toBeNull();
  });
});
