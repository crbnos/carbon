// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import type { ComponentProps, ReactNode } from "react";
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

/**
 * The md+ header: the host's leading controls (menu, logo), the item and the
 * operation, then the host's full-height actions (`AssemblyHeaderButton`s and
 * timers) at the end.
 */
export function AssemblyHeader({
  leading,
  title,
  description,
  badge,
  actions,
  className
}: {
  leading?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** After the title: the rework badge. */
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex h-[52px] shrink-0 items-center bg-card border-b border-border",
        className
      )}
    >
      {leading}
      <h1 className="flex h-full min-w-0 items-center gap-2 border-r border-border px-3 op-md:px-5">
        <span className="truncate text-sm font-semibold">{title}</span>
        {description ? (
          <>
            <span className="hidden text-muted-foreground op-md:inline">·</span>
            <span className="hidden truncate text-sm text-foreground/90 op-lg:inline">
              {description}
            </span>
          </>
        ) : null}
        {badge}
      </h1>
      <div className="flex-1" />
      {actions}
    </header>
  );
}

/** The header's company logo, in its own full-height segment from `op-sm`. */
export function AssemblyHeaderLogo({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="hidden h-full shrink-0 items-center border-r border-border px-4 op-sm:flex">
      <img
        src={src}
        alt={alt}
        className="h-7 w-auto max-w-[140px] object-contain"
      />
    </div>
  );
}

const HEADER_BUTTON = {
  default:
    "flex h-full shrink-0 items-center gap-1 border-l border-border px-2 text-sm font-medium transition-colors hover:bg-accent active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 op-md:gap-2 op-md:px-4",
  primary:
    "flex h-full shrink-0 items-center gap-1 border-l border-border bg-primary px-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 active:scale-[0.98] op-md:gap-2 op-md:px-4",
  icon: "flex h-full shrink-0 items-center justify-center border-l border-border px-2 transition-colors hover:bg-accent active:scale-[0.98] op-max-md:min-w-11 op-md:px-4"
} as const;

/** A flush, full-height header action with a left divider: Flag issue, Complete, More. */
export const AssemblyHeaderButton = forwardRef<
  HTMLButtonElement,
  ComponentProps<"button"> & { variant?: keyof typeof HEADER_BUTTON }
>(function AssemblyHeaderButton(
  { variant = "default", className, type = "button", ...props },
  ref
) {
  return (
    <button
      ref={ref}
      // oxlint-disable-next-line react/button-has-type -- the caller's type, "button" by default
      type={type}
      className={cn(HEADER_BUTTON[variant], className)}
      {...props}
    />
  );
});

/** A warning over the body: an ability shortfall, a maintenance block, a unit hold. */
export function AssemblyNotice({ children }: { children: ReactNode }) {
  return <div className="shrink-0 px-4 pt-3">{children}</div>;
}

/** The three columns from `op-lg`; one scrolling stack below it. */
export function AssemblyBody({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col overflow-y-auto op-lg:flex-row op-lg:overflow-hidden">
      {children}
    </div>
  );
}

/** The left column, from `op-lg` only: the part, progress, units, containment and status. */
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
