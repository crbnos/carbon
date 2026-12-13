// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  ariaKeyShortcuts,
  KeyboardKeys,
  parseShortcut,
  resolveShortcutKeys
} from "../hooks/useShortcutKeys";

describe("resolveShortcutKeys", () => {
  it("returns [] for undefined", () => {
    expect(resolveShortcutKeys(undefined, true)).toEqual([]);
  });

  it("resolves modifiers into a joined combo string", () => {
    expect(
      resolveShortcutKeys({ key: KeyboardKeys.S, modifiers: ["mod"] }, true)
    ).toEqual(["mod+s"]);
    expect(
      resolveShortcutKeys(
        { key: KeyboardKeys.Enter, modifiers: ["shift", "alt"] },
        false
      )
    ).toEqual(["shift+alt+enter"]);
  });

  it("passes string bindings through, lowercased and trimmed", () => {
    expect(resolveShortcutKeys("mod+S", true)).toEqual(["mod+s"]);
    expect(resolveShortcutKeys("mod + s", true)).toEqual(["mod+s"]);
    expect(resolveShortcutKeys(["space", "Enter"], true)).toEqual([
      "space",
      "enter"
    ]);
    expect(resolveShortcutKeys("  ", true)).toEqual([]);
  });
});

describe("parseShortcut", () => {
  it("keeps a lone modifier-looking token as the key", () => {
    expect(parseShortcut("mod", true)).toEqual({ key: "mod", modifiers: [] });
  });

  it("picks the platform arm of a structured definition", () => {
    const definition = {
      mac: { key: KeyboardKeys.Enter, modifiers: ["meta" as const] },
      windows: { key: KeyboardKeys.Enter, modifiers: ["ctrl" as const] }
    };
    expect(parseShortcut(definition, true)).toEqual(definition.mac);
    expect(parseShortcut(definition, false)).toEqual(definition.windows);
  });
});

describe("ariaKeyShortcuts", () => {
  it("returns undefined without a binding", () => {
    expect(ariaKeyShortcuts(undefined)).toBeUndefined();
  });

  it("lists both platforms for mod", () => {
    expect(ariaKeyShortcuts({ key: "enter", modifiers: ["mod"] })).toBe(
      "Meta+Enter Control+Enter"
    );
    expect(ariaKeyShortcuts("mod+s")).toBe("Meta+S Control+S");
  });

  it("lists both arms of a dual-platform definition", () => {
    expect(
      ariaKeyShortcuts({
        mac: { key: KeyboardKeys.Enter, modifiers: ["meta"] },
        windows: { key: KeyboardKeys.Enter, modifiers: ["ctrl"] }
      })
    ).toBe("Meta+Enter Control+Enter");
  });

  it("uses ARIA key names and drops duplicates", () => {
    expect(ariaKeyShortcuts(["n", "shift+alt+escape", "N"])).toBe(
      "N Shift+Alt+Escape"
    );
    expect(ariaKeyShortcuts("backspace")).toBe("Backspace");
  });
});
