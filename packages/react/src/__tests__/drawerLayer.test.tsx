// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from "../Drawer";
import { markShortcutFired } from "../utils/shortcutOpen";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let exitMotion: HTMLStyleElement | undefined;

const press = () =>
  document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

const panel = () => document.querySelector<HTMLElement>('[role="dialog"]');
// The full-screen element that places the panel.
const layer = () => panel()?.parentElement;

const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === name
  );

const controlled = (open: boolean) => (
  <Drawer open={open} onOpenChange={() => undefined}>
    <DrawerContent aria-describedby={undefined}>
      <DrawerTitle>Edit columns</DrawerTitle>
    </DrawerContent>
  </Drawer>
);

const uncontrolled = (
  <Drawer>
    <DrawerTrigger>Columns</DrawerTrigger>
    <DrawerContent aria-describedby={undefined}>
      <DrawerTitle>Edit columns</DrawerTitle>
    </DrawerContent>
  </Drawer>
);

async function render(node: ReactNode) {
  await act(async () => root?.render(node));
}

async function click(name: string) {
  await act(async () => button(name)?.click());
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  press();
  // jsdom runs no animations and builds no Tailwind classes. An exit
  // animation on every closing part keeps a closed drawer mounted, as a
  // browser does while it slides out, so the test can read its parts.
  exitMotion = document.createElement("style");
  exitMotion.textContent = '[data-state="closed"]{animation-name:exit}';
  document.head.append(exitMotion);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  exitMotion?.remove();
});

// The layer covers the page; one left behind after its panel takes every click.
describe("a drawer's layer", () => {
  it("is open while its drawer is open", async () => {
    await render(controlled(true));
    expect(layer()?.getAttribute("data-state")).toBe("open");
  });

  it("is closed while its drawer closes", async () => {
    await render(controlled(true));
    await render(controlled(false));
    expect(panel()?.getAttribute("data-state")).toBe("closed");
    expect(layer()?.getAttribute("data-state")).toBe("closed");
  });

  it("closes with the panel of a drawer its own trigger opened", async () => {
    await render(uncontrolled);
    await click("Columns");
    expect(layer()?.getAttribute("data-state")).toBe("open");

    await click("Close");

    expect(panel()?.getAttribute("data-state")).toBe("closed");
    expect(layer()?.getAttribute("data-state")).toBe("closed");
  });

  it("skips its animation when a keyboard shortcut opened the drawer", async () => {
    await render(controlled(false));
    markShortcutFired();
    await render(controlled(true));
    expect(layer()?.hasAttribute("data-instant")).toBe(true);
  });
});
