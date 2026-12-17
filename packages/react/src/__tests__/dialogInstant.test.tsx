// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Drawer, DrawerContent, DrawerTitle } from "../Drawer";
import { Modal, ModalContent, ModalTitle } from "../Modal";
import { markShortcutFired } from "../utils/shortcutOpen";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const press = () =>
  document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const isInstant = () => dialog()?.hasAttribute("data-instant");

const drawer = (open: boolean) => (
  <Drawer open={open} onOpenChange={() => undefined}>
    <DrawerContent aria-describedby={undefined}>
      <DrawerTitle>New customer</DrawerTitle>
    </DrawerContent>
  </Drawer>
);

const modal = (open: boolean) => (
  <Modal open={open} onOpenChange={() => undefined}>
    <ModalContent aria-describedby={undefined}>
      <ModalTitle>Log time</ModalTitle>
    </ModalContent>
  </Modal>
);

async function render(node: ReactNode) {
  await act(async () => root?.render(node));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  press();
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

// Motion after a key press reads as lag, so a shortcut's dialog has none.
describe.each([
  ["drawer", drawer],
  ["modal", modal]
])("a %s", (_name, element) => {
  it("opens with no animation after a keyboard shortcut", async () => {
    await render(element(false));
    markShortcutFired();
    await render(element(true));
    expect(isInstant()).toBe(true);
  });

  it("animates when a click opens it", async () => {
    await render(element(false));
    markShortcutFired();
    press();
    await render(element(true));
    expect(isInstant()).toBe(false);
  });

  it("opens with no animation as the page a shortcut went to", async () => {
    markShortcutFired();
    await render(element(true));
    expect(isInstant()).toBe(true);
  });

  it("animates the next time, when a click opens it again", async () => {
    await render(element(false));
    markShortcutFired();
    await render(element(true));
    await render(element(false));
    press();
    await render(element(true));
    expect(isInstant()).toBe(false);
  });
});
