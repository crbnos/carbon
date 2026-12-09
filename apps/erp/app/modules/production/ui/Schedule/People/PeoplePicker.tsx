// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverAnchor,
  PopoverContent
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuCheck, LuTriangleAlert } from "react-icons/lu";
import type { AbilityFit } from "./peopleShared";

export type PickerOption = {
  id: string;
  label: string;
  /** extra text cmdk matches on (skills, station names) */
  keywords?: string[];
  detail?: string;
  /** right-aligned fact: "4.5h free", "3 / 12h" */
  aside?: string;
  leading?: ReactNode;
  /** good = qualified for a gated station, warn = not qualified */
  tone?: "good" | "warn";
};

export type PickerGroup = { heading: string; options: PickerOption[] };

/**
 * Ranked groups for a picker: qualified first, then open (no gate), then not
 * qualified with what's missing. `compare` orders within a group.
 */
export function groupByFit<T extends PickerOption>(
  entries: { option: T; fit: AbilityFit }[],
  labels: {
    qualified: string;
    open: string;
    missing: string;
    needs: (missing: string[]) => string;
  },
  compare: (a: T, b: T) => number
): PickerGroup[] {
  const qualified: T[] = [];
  const open: T[] = [];
  const missing: T[] = [];
  for (const { option, fit } of entries) {
    if (fit.kind === "qualified") qualified.push({ ...option, tone: "good" });
    else if (fit.kind === "open") open.push(option);
    else
      missing.push({
        ...option,
        tone: "warn",
        detail: labels.needs(fit.missing)
      });
  }
  return [
    { heading: labels.qualified, options: qualified.sort(compare) },
    { heading: labels.open, options: open.sort(compare) },
    { heading: labels.missing, options: missing.sort(compare) }
  ];
}

/**
 * The board's one assignment control: a ranked, searchable list anchored to
 * whatever was clicked (a station's "Assign" button, a person's card). Ranking
 * is a hint for the eye — the server decides what an assignment allows.
 */
export function PeoplePicker({
  open,
  onOpenChange,
  anchor,
  placeholder,
  groups,
  onSelect,
  footer,
  side = "bottom",
  closeOnSelect = true
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: ReactNode;
  placeholder: string;
  groups: PickerGroup[];
  onSelect: (id: string) => void;
  footer?: { label: string; onSelect: () => void };
  /** "right" opens toward the stations instead of over the list it came from */
  side?: "bottom" | "right";
  /** stay open to add several people to one station in a row */
  closeOnSelect?: boolean;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{anchor}</PopoverAnchor>
      <PopoverContent
        side={side}
        align="start"
        sideOffset={8}
        className="w-[320px] p-0"
      >
        {open && (
          <Command>
            <CommandInput placeholder={placeholder} className="h-9" />
            <CommandList className="max-h-[360px]">
              <CommandEmpty>
                <Trans>No matches</Trans>
              </CommandEmpty>
              {groups
                .filter((group) => group.options.length > 0)
                .map((group) => (
                  <CommandGroup key={group.heading} heading={group.heading}>
                    {group.options.map((option) => (
                      <CommandItem
                        key={option.id}
                        // cmdk 0.2 filters on value alone: fold in keywords,
                        // id last to keep values unique
                        value={[
                          option.label,
                          ...(option.keywords ?? []),
                          option.id
                        ].join(" ")}
                        onSelect={() => {
                          onSelect(option.id);
                          if (closeOnSelect) onOpenChange(false);
                        }}
                        className="gap-2 py-1.5"
                      >
                        {option.leading}
                        <div className="min-w-0 flex-1 leading-tight">
                          <div className="truncate text-sm">{option.label}</div>
                          {option.detail && (
                            <div
                              className={cn(
                                "truncate text-xs text-muted-foreground",
                                option.tone === "warn" &&
                                  "text-amber-600 dark:text-amber-400"
                              )}
                            >
                              {option.detail}
                            </div>
                          )}
                        </div>
                        {option.aside && (
                          <span className="flex-shrink-0 text-xs tabular-nums text-muted-foreground">
                            {option.aside}
                          </span>
                        )}
                        {option.tone === "good" && (
                          <LuCheck className="h-3.5 w-3.5 flex-shrink-0 text-emerald-600" />
                        )}
                        {option.tone === "warn" && (
                          <LuTriangleAlert className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" />
                        )}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
            </CommandList>
            {/* outside the list, so a search never filters it away */}
            {footer && (
              <div className="border-t p-1">
                <button
                  type="button"
                  className="w-full rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    onOpenChange(false);
                    footer.onSelect();
                  }}
                >
                  {footer.label}
                </button>
              </div>
            )}
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}
