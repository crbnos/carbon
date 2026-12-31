// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";

import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import type { ComponentPropsWithoutRef, ElementRef } from "react";
import { forwardRef } from "react";
import { cn } from "./utils/cn";

/**
 * A few mutually exclusive modes in one inline track, such as Off, Auto and
 * Custom. It is a radio group: one tab stop, and the arrow keys move and
 * select. It posts nothing itself; bind `value` to the form at the call site.
 * For a choice between screens or panels use `Tabs`.
 */
const SegmentedControl = forwardRef<
  ElementRef<typeof RadioGroupPrimitive.Root>,
  ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>
>(({ className, ...props }, ref) => (
  <RadioGroupPrimitive.Root
    ref={ref}
    orientation="horizontal"
    className={cn(
      "inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5",
      className
    )}
    {...props}
  />
));
SegmentedControl.displayName = "SegmentedControl";

const SegmentedControlItem = forwardRef<
  ElementRef<typeof RadioGroupPrimitive.Item>,
  ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item>
>(({ className, ...props }, ref) => (
  <RadioGroupPrimitive.Item
    ref={ref}
    className={cn(
      "inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none",
      "transition-[color,background-color,box-shadow] duration-150 ease-out",
      "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
      "disabled:pointer-events-none disabled:opacity-50",
      "data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-button-base",
      // Phones: a 44pt-tall target.
      "max-md:h-9 max-md:px-3",
      className
    )}
    {...props}
  />
));
SegmentedControlItem.displayName = "SegmentedControlItem";

export { SegmentedControl, SegmentedControlItem };
