// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster, toast } from "../Toast";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const toastElement = () =>
  document.querySelector<HTMLElement>("[data-sonner-toast]")!;

function pointer(
  target: Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  clientX: number
) {
  // jsdom has no PointerEvent: a mouse event of that name, with its pointer.
  const event = new MouseEvent(type, {
    bubbles: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX,
    clientY: 0
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  act(() => {
    target.dispatchEvent(event);
  });
}

function dragAcross(target: Element) {
  pointer(target, "pointerdown", 0);
  for (const x of [5, 50, 100]) pointer(target, "pointermove", x);
  pointer(target, "pointerup", 100);
}

async function showToast(coarsePointer: boolean) {
  // Sonner removes a swiped toast on a 200 ms timer. A real one can fire after
  // the file's DOM goes, where React's setState finds no `window` and the run
  // fails with every test passed. A fake one stops with the test.
  vi.useFakeTimers();
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: coarsePointer && query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false
      }) satisfies MediaQueryList
  );
  Element.prototype.setPointerCapture ??= () => undefined;

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<Toaster position="bottom-right" />);
  });
  // Sonner adds a toast on the next tick.
  await act(async () => {
    toast.error("Select a backup file");
    await vi.advanceTimersByTimeAsync(0);
  });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  toast.dismiss();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Toaster swipe", () => {
  it("a mouse drag across a toast leaves it in place, so its text can be selected", async () => {
    await showToast(false);
    const text = toastElement().querySelector("[data-title]")!;

    dragAcross(text);

    expect(toastElement().dataset.removed).toBe("false");
    expect(toastElement().dataset.swiped).toBe("false");
    expect(toastElement().style.getPropertyValue("--swipe-amount-x")).toBe(
      "0px"
    );
  });

  it("a swipe on a touch screen dismisses the toast", async () => {
    await showToast(true);
    const text = toastElement().querySelector("[data-title]")!;

    dragAcross(text);

    expect(toastElement().dataset.removed).toBe("true");
  });
});
