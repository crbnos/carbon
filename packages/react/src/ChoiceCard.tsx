// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type ReactNode, useEffect, useId, useRef } from "react";
import { RadioGroup, RadioGroupItem } from "./Radio";
import { cn } from "./utils/cn";

/**
 * A single option in a {@link ChoiceCardGroup}.
 *
 * - `value`       — the underlying string value submitted/stored.
 * - `title`       — the bold label rendered in the card.
 * - `description` — optional secondary line for context.
 * - `icon`        — optional left-aligned glyph (e.g. a `react-icons` component).
 * - `disabled`    — greys the card out and blocks selection.
 */
export type ChoiceCardOption<V extends string = string> = {
  value: V;
  title: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
};

type ChoiceCardGroupProps<V extends string = string> = {
  /** Optional small label rendered above the stack of cards. */
  label?: string;
  /** Currently selected value. */
  value: V;
  /** Called with the new value when the user picks a different card. */
  onChange: (value: V) => void;
  /** Choices to render. */
  options: ChoiceCardOption<V>[];
  /**
   * Layout direction for the cards. `"column"` (default) stacks vertically;
   * `"row"` lays them out horizontally with equal-width columns: two per
   * row, or all three when there are three. `"grid"` wraps any number of
   * them: one column on phones, two from sm, three from md.
   */
  direction?: "row" | "column" | "grid";
  /**
   * Focus the selected card (falling back to the first) on mount, so a
   * choice screen is immediately arrow-key navigable without a Tab first.
   */
  autoFocus?: boolean;
  /** Extra classes for the wrapping `<div>`. */
  className?: string;
};

/**
 * A reusable card-style radio group, generic over a string-enum value type.
 *
 * Mirrors shadcn/ui's choice card pattern: the radio indicator stays
 * visible on the right edge of each card, and the card's selected state
 * is driven by a CSS `:has([data-state=checked])` selector on the label.
 * No JavaScript-level "is this selected?" comparison is needed — Radix
 * flips `data-state="checked"` on the `RadioGroupItem` when selection
 * changes, and Tailwind's `has-[]` variant picks that up automatically.
 *
 * Cards are stacked vertically by design — each card is a full-width
 * row so the title and description have room to breathe. If you need a
 * grid, wrap the component in one at the call site.
 *
 * Generic over `V extends string` so callers can pass a tighter union
 * than `string` (e.g. `"all" | "item" | "category"`) and have `onChange`
 * infer the same type. Pure controlled component — callers own the state.
 */
export function ChoiceCardGroup<V extends string = string>({
  label,
  value,
  onChange,
  options,
  direction = "column",
  autoFocus = false,
  className
}: ChoiceCardGroupProps<V>) {
  const groupId = useId();
  const groupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoFocus) return;
    const radio =
      groupRef.current?.querySelector<HTMLElement>(
        '[role="radio"][data-state="checked"]'
      ) ?? groupRef.current?.querySelector<HTMLElement>('[role="radio"]');
    radio?.focus();
    // oxlint-disable-next-line react/exhaustive-deps -- mount-only focus
  }, []);

  return (
    <div className={cn("space-y-2 w-full", className)}>
      {label && (
        <span
          id={`${groupId}-label`}
          className="text-xs font-medium text-muted-foreground"
        >
          {label}
        </span>
      )}
      <RadioGroup
        ref={groupRef}
        aria-labelledby={label ? `${groupId}-label` : undefined}
        value={value}
        onValueChange={(v) => onChange(v as V)}
        className={cn(
          "gap-2",
          direction === "grid"
            ? "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3"
            : direction === "row"
              ? // Three choices share one row; two keep their halves.
                options.length === 3
                ? "grid grid-cols-1 md:grid-cols-3"
                : "grid grid-cols-2"
              : "flex flex-col"
        )}
      >
        {options.map((opt, index) => {
          // By position: a value may hold spaces ("Set on Receipt"), and an
          // id with spaces cannot be named in `aria-labelledby`.
          const inputId = `${groupId}-${index}`;
          return (
            <label
              key={opt.value}
              htmlFor={inputId}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-md border border-border bg-accent-40 p-3 transition-colors",
                "hover:bg-card",
                "has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-card",
                "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                opt.disabled && "cursor-not-allowed opacity-50"
              )}
            >
              {opt.icon && (
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground mt-0.5">
                  {opt.icon}
                </span>
              )}
              <div className="flex flex-1 flex-col gap-0.5">
                <span id={`${inputId}-title`} className="text-sm font-medium">
                  {opt.title}
                </span>
                {opt.description && (
                  <span
                    id={`${inputId}-description`}
                    className="text-xs text-muted-foreground leading-snug"
                  >
                    {opt.description}
                  </span>
                )}
              </div>
              <RadioGroupItem
                id={inputId}
                // The title names the choice; the label around it would
                // also read out the description.
                aria-labelledby={`${inputId}-title`}
                aria-describedby={
                  opt.description ? `${inputId}-description` : undefined
                }
                value={opt.value}
                disabled={opt.disabled}
                className="mt-1 flex-shrink-0"
              />
            </label>
          );
        })}
      </RadioGroup>
    </div>
  );
}
