// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import type { DateValue } from "@internationalized/date";
import { CalendarDate } from "@internationalized/date";
import { I18nProvider } from "@react-aria/i18n";
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import DateField from "../Date/components/DateField";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

function renderField(initial: DateValue, locale = "en-US") {
  const onChange = vi.fn();
  // Renders on each change as the form's DatePicker does, with flushSync.
  const Field = () => {
    const [value, setValue] = useState<DateValue | null>(initial);
    return (
      <>
        <DateField
          aria-label="Date"
          value={value}
          onChange={(next) => {
            onChange(next?.toString() ?? null);
            flushSync(() => setValue(next));
          }}
        />
        <button type="button">Save</button>
      </>
    );
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <I18nProvider locale={locale}>
        <Field />
      </I18nProvider>
    )
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  // The segment's label is the locale's own word for "year".
  const year = Array.from(
    container.querySelectorAll<HTMLElement>('[role="spinbutton"]')
  ).find((segment) => /^(year|年)/.test(segment.ariaLabel ?? ""));
  const save = container.querySelector("button");
  if (!year || !save) throw new Error("no year segment");
  const leave = () => act(() => save.focus());
  return { onChange, year, leave };
}

function type(segment: HTMLElement, digits: string) {
  for (const data of digits) {
    act(() => {
      segment.dispatchEvent(
        new InputEvent("beforeinput", {
          data,
          inputType: "insertText",
          bubbles: true,
          cancelable: true
        })
      );
    });
  }
}

describe("DateField year segment", () => {
  it("reads a typed two-digit year as the full year on leaving the field", () => {
    const { onChange, year, leave } = renderField(
      new CalendarDate(2026, 12, 16)
    );
    act(() => year.focus());
    type(year, "25");
    expect(onChange).toHaveBeenLastCalledWith("0025-12-16");
    leave();
    expect(onChange).toHaveBeenLastCalledWith("2025-12-16");
    expect(year.getAttribute("aria-valuenow")).toBe("2025");
  });

  it("reads 98 as 1998", () => {
    const { onChange, year, leave } = renderField(new CalendarDate(98, 3, 1));
    act(() => year.focus());
    leave();
    expect(onChange).toHaveBeenLastCalledWith("1998-03-01");
    expect(year.getAttribute("aria-valuenow")).toBe("1998");
  });

  it("leaves a year of three or four digits as it is", () => {
    for (const initial of [
      new CalendarDate(202, 12, 16),
      new CalendarDate(2025, 12, 16)
    ]) {
      const { onChange, year, leave } = renderField(initial);
      act(() => year.focus());
      leave();
      expect(onChange).not.toHaveBeenCalled();
      cleanup?.();
    }
  });

  it("leaves a year counted within an era alone", () => {
    const { onChange, year, leave } = renderField(
      new CalendarDate(2026, 12, 16),
      "ja-JP-u-ca-japanese"
    );
    expect(year.getAttribute("aria-valuenow")).toBe("8");
    act(() => year.focus());
    leave();
    expect(onChange).not.toHaveBeenCalled();
  });
});
