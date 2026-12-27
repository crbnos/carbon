// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import type { ReactNode } from "react";
import { forwardRef } from "react";

/**
 * The assembly screen: a header, the steps bar, then three columns from
 * `op-lg` (the job panel, the step, the parts) that stack and scroll below it.
 * The host gives its height (`h-dvh` on the MES, the device frame's in the
 * ERP preview) and renders its dialogs inside.
 */
export function AssemblyScreen({
  className,
  children
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative flex w-full flex-col overflow-hidden bg-background text-foreground",
        className
      )}
    >
      {children}
    </div>
  );
}

/** The three columns from `op-lg`; one scrolling stack below it. */
export function AssemblyBody({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col overflow-y-auto op-lg:flex-row op-lg:overflow-hidden">
      {children}
    </div>
  );
}

/** The left column, from `op-lg` only: the units of a multi-unit build and containment. */
export function AssemblyJobPanel({ children }: { children: ReactNode }) {
  return (
    <aside className="hidden w-[220px] shrink-0 flex-col overflow-hidden border-r border-border bg-card op-lg:flex op-xl:w-[280px]">
      {children}
    </aside>
  );
}

/** The middle column: its tabs, then the tab's content. */
export function AssemblyMain({ children }: { children: ReactNode }) {
  return (
    <div className="flex w-full flex-col op-lg:min-h-0 op-lg:flex-1 op-lg:overflow-hidden">
      {children}
    </div>
  );
}

/** The Details tab: the reference media, then the step. Scrolls on its own. */
export function AssemblyDetails({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {children}
    </div>
  );
}

/** The right column: the step's parts and tools, then `footer` (the step's actions) pinned under them. */
export function AssemblySidebar({
  children,
  footer
}: {
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-border bg-card op-lg:w-[280px] op-lg:overflow-hidden op-lg:border-l op-lg:border-t-0 op-xl:w-[320px]">
      <div className="flex flex-col op-lg:min-h-0 op-lg:flex-1 op-lg:overflow-hidden">
        {children}
      </div>
      {footer}
    </aside>
  );
}

/** Phones: the completing action in thumb reach, under everything. */
export const AssemblyBottomBar = forwardRef<
  HTMLDivElement,
  { children: ReactNode }
>(function AssemblyBottomBar({ children }, ref) {
  return (
    <div
      ref={ref}
      data-mes-bottom-bar
      className="flex shrink-0 gap-2 border-t border-border bg-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] op-md:hidden"
    >
      {children}
    </div>
  );
});

/**
 * Phones: the item and the steps bar, which scroll with the Details tab and
 * sit over the Model and Notes tabs. Hidden from `op-md`, where the bar sits
 * over the columns.
 */
export function AssemblyPhoneContext({
  itemId,
  stepsBar
}: {
  itemId?: ReactNode;
  stepsBar?: ReactNode;
}) {
  if (!itemId && !stepsBar) return null;
  return (
    <div className="flex shrink-0 flex-col border-b border-border bg-card op-md:hidden">
      {itemId ? (
        <span
          className={cn(
            "truncate px-4 pt-2 text-sm font-medium",
            !stepsBar && "pb-2"
          )}
        >
          {itemId}
        </span>
      ) : null}
      {stepsBar}
    </div>
  );
}
