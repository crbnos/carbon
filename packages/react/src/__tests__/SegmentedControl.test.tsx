// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SegmentedControl, SegmentedControlItem } from "../SegmentedControl";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function Modes() {
  const [mode, setMode] = useState("auto");
  return (
    <SegmentedControl
      aria-label="Assistant chat"
      value={mode}
      onValueChange={setMode}
    >
      <SegmentedControlItem value="off">Off</SegmentedControlItem>
      <SegmentedControlItem value="auto">Auto</SegmentedControlItem>
      <SegmentedControlItem value="custom">Custom</SegmentedControlItem>
    </SegmentedControl>
  );
}

function render() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(<Modes />));
  return container;
}

const radio = (name: string) =>
  [...container!.querySelectorAll<HTMLElement>("[role=radio]")].find(
    (element) => element.textContent === name
  )!;

describe("SegmentedControl", () => {
  it("is a radio group named by its label, with one mode checked", () => {
    const view = render();
    const group = view.querySelector("[role=radiogroup]");
    expect(group?.getAttribute("aria-label")).toBe("Assistant chat");
    expect(radio("Auto").getAttribute("aria-checked")).toBe("true");
    expect(radio("Off").getAttribute("aria-checked")).toBe("false");
  });

  it("checks the mode that is pressed", () => {
    render();
    act(() => radio("Off").click());
    expect(radio("Off").getAttribute("aria-checked")).toBe("true");
    expect(radio("Auto").getAttribute("aria-checked")).toBe("false");
  });

  it("posts nothing of its own, so the call site owns the form field", () => {
    const view = render();
    expect(view.querySelector("input")).toBeNull();
  });
});
