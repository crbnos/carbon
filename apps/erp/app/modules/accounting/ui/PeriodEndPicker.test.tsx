// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { OperatingSystemContextProvider } from "@carbon/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeriodEndPicker } from "./PeriodEndPicker";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (text: TemplateStringsArray) => text.join("") })
}));

// jsdom has no matchMedia, which the calendar's popover asks for its width.
vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {}
}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

/** The picker in a page that redraws on each change, with a button to leave to. */
function renderPicker(initial: string) {
  let redraw = () => {};
  const Page = () => {
    const [periodEnd, setPeriodEnd] = useState(initial);
    const [, setCount] = useState(0);
    redraw = () => setCount((count) => count + 1);
    return (
      <>
        <PeriodEndPicker value={periodEnd} onChange={setPeriodEnd} />
        <output>{periodEnd}</output>
        <button type="button" id="create">
          Create Run
        </button>
      </>
    );
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <OperatingSystemContextProvider platform="mac">
        <Page />
      </OperatingSystemContextProvider>
    )
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  const part = (name: string) => {
    const segment = Array.from(
      container.querySelectorAll<HTMLElement>('[role="spinbutton"]')
    ).find((found) => found.getAttribute("aria-label")?.startsWith(name));
    if (!segment) throw new Error(`no ${name} segment`);
    return segment;
  };
  return {
    type(name: string, digits: string) {
      act(() => part(name).focus());
      for (const data of digits) {
        act(() => {
          part(name).dispatchEvent(
            new InputEvent("beforeinput", {
              data,
              inputType: "insertText",
              bubbles: true,
              cancelable: true
            })
          );
        });
        act(() => redraw());
      }
    },
    leave: () =>
      act(() => container.querySelector<HTMLElement>("#create")?.focus()),
    periodEnd: () => container.querySelector("output")?.textContent,
    shown: () =>
      ["year", "month", "day"].map((name) =>
        Number(part(name).getAttribute("aria-valuenow"))
      )
  };
}

describe("PeriodEndPicker", () => {
  it("takes a February typed a digit at a time, while the page redraws", () => {
    const picker = renderPicker("2026-11-30");
    picker.type("month", "02");
    picker.type("day", "01");
    picker.type("year", "2027");
    expect(picker.periodEnd()).toBe("2027-02-28");
    picker.leave();
    expect(picker.periodEnd()).toBe("2027-02-28");
  });

  it("shows the month end once the field is left", () => {
    const picker = renderPicker("2026-11-30");
    picker.type("day", "10");
    expect(picker.shown()).toEqual([2026, 11, 10]);
    picker.leave();
    expect(picker.shown()).toEqual([2026, 11, 30]);
  });

  it("reads a two-digit year as the full year", () => {
    const picker = renderPicker("2026-11-30");
    picker.type("year", "27");
    picker.leave();
    expect(picker.periodEnd()).toBe("2027-11-30");
    expect(picker.shown()).toEqual([2027, 11, 30]);
  });
});
