// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, Component } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "../Dropdown";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../HoverCard";
import { Popover, PopoverContent, PopoverTrigger } from "../Popover";
import { English } from "./i18n-test-fixture";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let caught: Error | null = null;

const PHONE_PX = 400;
const DESKTOP_PX = 1280;

/*
 * A browser's matchMedia: each call returns its own list with its own
 * listeners, and React finishes the render one listener asks for before the
 * next listener runs (a browser empties its microtasks between them).
 */
type FakeList = { query: string; listeners: Set<() => void> };
let width = DESKTOP_PX;
let lists: FakeList[] = [];

const matches = (query: string) => {
  if (query === "(width < 48rem)") return width < 768;
  if (query === "(48rem <= width < 64rem)") return width >= 768 && width < 1024;
  return false;
};

async function resize(next: number) {
  const before = lists.map((list) => matches(list.query));
  width = next;
  const changed = lists.filter((list, i) => matches(list.query) !== before[i]);
  for (const list of changed) {
    for (const listener of [...list.listeners]) {
      await act(async () => listener());
    }
  }
}

class Catch extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error) {
    caught = error;
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

async function render(node: ReactNode) {
  await act(async () =>
    root?.render(
      <English>
        <Catch>{node}</Catch>
      </English>
    )
  );
}

const trigger = () =>
  Array.from(document.querySelectorAll<HTMLElement>("button, a")).find(
    (el) => el.textContent === "Open"
  );

async function tapTrigger() {
  await act(async () => {
    // Radix menus open on pointer down, popovers and sheets on click.
    trigger()?.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0 })
    );
    trigger()?.click();
  });
}

// Only a bottom sheet draws a backdrop behind its content.
const showsSheet = () => document.querySelector("[data-backdrop]") !== null;

const popover = (
  <Popover>
    <PopoverTrigger>Open</PopoverTrigger>
    <PopoverContent>Definition</PopoverContent>
  </Popover>
);

const hoverCard = (
  <HoverCard>
    <HoverCardTrigger href="#">Open</HoverCardTrigger>
    <HoverCardContent>Definition</HoverCardContent>
  </HoverCard>
);

const dropdown = (
  <DropdownMenu>
    <DropdownMenuTrigger>Open</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuItem>Definition</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

beforeEach(() => {
  width = DESKTOP_PX;
  lists = [];
  caught = null;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list: FakeList = { query, listeners: new Set() };
    lists.push(list);
    return {
      get matches() {
        return matches(query);
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) =>
        list.listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        list.listeners.delete(listener)
    } as unknown as MediaQueryList;
  });
  // The error a mismatched part throws is asserted, not printed.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
});

// Academy mounts no ViewportProvider: each part then reads the viewport itself.
describe("a popup mounted while the viewport crosses the phone breakpoint, with no ViewportProvider", () => {
  it.each([
    ["popover", popover],
    ["hover card", hoverCard],
    ["dropdown menu", dropdown]
  ])(
    "a %s keeps its trigger when the window narrows to a phone and widens again",
    async (_name, node) => {
      await render(node);
      await resize(PHONE_PX);
      await resize(DESKTOP_PX);
      expect(caught).toBeNull();
      expect(trigger()?.textContent).toBe("Open");
    }
  );

  it("a popover opens as a bottom sheet after the window narrows to a phone", async () => {
    await render(popover);
    await resize(PHONE_PX);
    await tapTrigger();
    expect(caught).toBeNull();
    expect(showsSheet()).toBe(true);
  });

  it("a popover opens as a desktop popover after the window widens again", async () => {
    await render(popover);
    await resize(PHONE_PX);
    await resize(DESKTOP_PX);
    await tapTrigger();
    expect(caught).toBeNull();
    expect(document.body.textContent).toContain("Definition");
    expect(showsSheet()).toBe(false);
  });

  it("a part that renders again before the browser reports the resize keeps its root's variant", async () => {
    let rerender: (() => void) | undefined;
    class Rerenders extends Component<{ children: ReactNode }> {
      override componentDidMount() {
        rerender = () => this.forceUpdate();
      }
      override render() {
        return <PopoverTrigger>Open</PopoverTrigger>;
      }
    }
    await render(
      <Popover>
        <Rerenders>{null}</Rerenders>
        <PopoverContent>Definition</PopoverContent>
      </Popover>
    );
    // The media query already matches; its change event has not fired yet.
    width = PHONE_PX;
    await act(async () => rerender?.());
    expect(caught).toBeNull();
    expect(trigger()?.textContent).toBe("Open");
  });
});
