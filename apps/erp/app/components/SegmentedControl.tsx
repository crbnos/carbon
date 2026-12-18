// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, ToggleGroup, ToggleGroupItem } from "@carbon/react";
import type { ReactNode } from "react";

/** One choice of a few, as a row of segments: the chosen one is raised. */
export default function SegmentedControl<V extends string>({
  value,
  onChange,
  options,
  className,
  "aria-label": ariaLabel
}: {
  value: V;
  onChange: (value: V) => void;
  options: { value: V; label: ReactNode; disabled?: boolean }[];
  className?: string;
  "aria-label": string;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label={ariaLabel}
      value={value}
      onValueChange={(next) => {
        // A click on the chosen segment would clear it: keep the choice.
        if (next) onChange(next as V);
      }}
      className={cn(
        "w-full gap-0 rounded-lg border border-border bg-muted p-0.5",
        className
      )}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className="h-6 flex-1 rounded-md border border-transparent bg-transparent px-2.5 text-xs font-medium text-muted-foreground transition-[background-color,color,box-shadow,transform] duration-150 ease-out hover:bg-transparent hover:text-foreground active:scale-[0.97] disabled:opacity-50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-button-base hover:data-[state=on]:bg-background"
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
