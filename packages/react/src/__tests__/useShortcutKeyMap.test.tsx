// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { useShortcutKeyMap } from "../hooks/useShortcutKeys";
import { OperatingSystemContextProvider } from "../OperatingSystem";

const COMBOS = [
  "mod+Enter",
  "shift+alt+enter",
  "ctrl + meta + k",
  "arrowleft",
  "alt+1",
  "shift+slash",
  "space",
  "escape"
];

/** The combos that ran when a page with all of them got one key press. */
function pressed(event: KeyboardEventInit): string[] {
  const ran: string[] = [];
  const entries = COMBOS.map((shortcut) => ({
    shortcut,
    action: () => ran.push(shortcut)
  }));
  function Page() {
    useShortcutKeyMap(entries);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <OperatingSystemContextProvider platform="mac">
        <Page />
      </OperatingSystemContextProvider>
    )
  );
  for (const type of ["keydown", "keyup"]) {
    document.dispatchEvent(
      new KeyboardEvent(type, { bubbles: true, ...event })
    );
  }
  act(() => root.unmount());
  return ran;
}

describe("useShortcutKeyMap", () => {
  it.each<[string, KeyboardEventInit]>([
    ["mod+Enter", { key: "Enter", code: "Enter", metaKey: true }],
    [
      "shift+alt+enter",
      { key: "Enter", code: "Enter", shiftKey: true, altKey: true }
    ],
    [
      "ctrl + meta + k",
      { key: "k", code: "KeyK", ctrlKey: true, metaKey: true }
    ],
    ["arrowleft", { key: "ArrowLeft", code: "ArrowLeft" }],
    // On a Mac the modifier changes the character, not the key.
    ["alt+1", { key: "¡", code: "Digit1", altKey: true }],
    ["shift+slash", { key: "?", code: "Slash", shiftKey: true }],
    ["space", { key: " ", code: "Space" }],
    ["escape", { key: "Escape", code: "Escape" }]
  ])("runs only %s for its key press", (combo, event) => {
    expect(pressed(event)).toEqual([combo]);
  });

  it("runs nothing for a key without its modifiers", () => {
    expect(pressed({ key: "Enter", code: "Enter" })).toEqual([]);
    expect(pressed({ key: "k", code: "KeyK", metaKey: true })).toEqual([]);
  });
});
