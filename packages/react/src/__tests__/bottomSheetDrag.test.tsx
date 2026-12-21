// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BottomSheet,
  BottomSheetContent,
  BottomSheetHeader,
  BottomSheetTitle
} from "../BottomSheet";
import { English } from "./i18n-test-fixture";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const grabber = () => sheet().querySelector("[data-sheet-grabber]")!;
const body = () => document.getElementById("body")!;

function pointer(
  target: Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  pointerId: number,
  clientY: number
) {
  // jsdom has no PointerEvent: a mouse event of that name, with its pointer.
  const event = new MouseEvent(type, {
    bubbles: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientY
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  act(() => {
    target.dispatchEvent(event);
  });
}

async function openSheet() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <English>
        <BottomSheet open onOpenChange={() => undefined}>
          <BottomSheetContent aria-describedby={undefined}>
            <BottomSheetHeader>
              <BottomSheetTitle>Sheet</BottomSheetTitle>
            </BottomSheetHeader>
            <p id="body">Body</p>
          </BottomSheetContent>
        </BottomSheet>
      </English>
    );
  });
}

beforeEach(() => {
  // A phone: only there does a sheet drag.
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query === "(width < 48rem)",
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }) as unknown as MediaQueryList
  );
  // jsdom has no pointer capture.
  Element.prototype.setPointerCapture = () => undefined;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
});

describe("BottomSheet drag", () => {
  it("follows the finger that started the drag", async () => {
    await openSheet();
    pointer(grabber(), "pointerdown", 1, 100);
    pointer(grabber(), "pointermove", 1, 140);
    expect(sheet().style.transform).toBe("translateY(40px)");
  });

  it("does not jump to a second finger that moves on the sheet", async () => {
    await openSheet();
    pointer(grabber(), "pointerdown", 1, 100);
    pointer(grabber(), "pointermove", 1, 140);
    pointer(body(), "pointerdown", 2, 400);
    pointer(body(), "pointermove", 2, 460);
    expect(sheet().style.transform).toBe("translateY(40px)");
  });

  it("springs back when the first finger lifts after a second one touched the sheet", async () => {
    await openSheet();
    pointer(grabber(), "pointerdown", 1, 100);
    pointer(grabber(), "pointermove", 1, 140);
    pointer(body(), "pointerdown", 2, 400);
    pointer(body(), "pointerup", 2, 400);
    pointer(grabber(), "pointerup", 1, 140);
    // A sheet that stays open is put back on the next frame.
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done()))
    );
    expect(sheet().style.transform).toBe("");
  });

  it("keeps the drag when a second finger starts on the header", async () => {
    await openSheet();
    pointer(grabber(), "pointerdown", 1, 100);
    pointer(grabber(), "pointermove", 1, 140);
    pointer(grabber(), "pointerdown", 2, 300);
    pointer(grabber(), "pointermove", 2, 310);
    pointer(grabber(), "pointermove", 1, 150);
    expect(sheet().style.transform).toBe("translateY(50px)");
  });

  it("lets a new press drag after a press that never moved", async () => {
    await openSheet();
    pointer(grabber(), "pointerdown", 1, 100);
    pointer(grabber(), "pointerdown", 2, 200);
    pointer(grabber(), "pointermove", 2, 230);
    expect(sheet().style.transform).toBe("translateY(30px)");
  });
});
