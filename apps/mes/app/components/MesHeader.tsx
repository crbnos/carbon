// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  ClientOnly,
  cn,
  SidebarTrigger,
  useMode,
  useViewport
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps, ReactNode } from "react";
import { forwardRef, useId } from "react";
import { LuChevronLeft, LuPause, LuPlay } from "react-icons/lu";
import { Link } from "react-router";
import { useUser } from "#/hooks";
import { useElapsedSince } from "#/hooks/useEventTotals";
import { formatClock } from "#/utils/eventTime";
import { useMesBottomBar } from "./MesBottomBar";

/**
 * The md+ header of every MES work screen (operation, assembly, inspection,
 * dispatch, service): full-height segments divided by borders — sidebar,
 * back, logo, title — then the screen's actions and timers at the right.
 * Phones render `MesAppBar` instead.
 */
export function MesHeader({
  title,
  details,
  back,
  showLogo = true,
  children
}: {
  title: ReactNode;
  /** After the title: the item, the operation, status badges. */
  details?: ReactNode;
  back?: { to: string; label: ReactNode };
  showLogo?: boolean;
  /** `MesHeaderAction`s and `MesHeaderTimer`s. */
  children?: ReactNode;
}) {
  const { isPhone } = useViewport();
  const user = useUser();
  const mode = useMode();
  if (isPhone) return null;

  const logo =
    mode === "dark" ? user.company.logoDarkIcon : user.company.logoLightIcon;

  return (
    <header className="flex h-[52px] shrink-0 items-center border-b border-border bg-card max-md:hidden">
      <SidebarTrigger className="h-full w-auto shrink-0 rounded-none border-r border-border px-2 hover:bg-accent md:px-4" />
      {back ? (
        <Link
          to={back.to}
          className="flex h-full shrink-0 items-center gap-1 border-r border-border px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <LuChevronLeft className="size-4" />
          <span className="hidden xl:inline">{back.label}</span>
        </Link>
      ) : null}
      {showLogo && logo ? (
        <div className="hidden h-full shrink-0 items-center border-r border-border px-4 2xl:flex">
          <img
            src={logo}
            alt={`${user.company.name} logo`}
            className="h-7 w-auto max-w-[140px] object-contain"
          />
        </div>
      ) : null}
      <div className="flex h-full min-w-0 items-center gap-2 border-r border-border px-3 md:px-5">
        <h1 className="shrink-0 text-sm font-semibold">{title}</h1>
        {details}
      </div>
      <div className="flex-1" />
      {children}
    </header>
  );
}

/** A `·`-separated detail after the header title; hidden where space is short. */
export function MesHeaderDetail({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <>
      <span className="hidden text-muted-foreground lg:inline">·</span>
      <span className="hidden truncate text-sm text-foreground/90 lg:inline">
        {children}
      </span>
    </>
  );
}

const actionTone = {
  default: "hover:bg-accent",
  // The screen's finishing action: the one filled segment besides the timer.
  complete:
    "bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-700",
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  danger: "text-red-600 hover:bg-accent dark:text-red-400",
  warning: "text-amber-600 hover:bg-accent dark:text-amber-400",
  success: "text-emerald-600 hover:bg-accent dark:text-emerald-400"
} as const;

/** A full-height header segment: icon and label, divided by a left border. */
export const MesHeaderAction = forwardRef<
  HTMLButtonElement,
  ComponentProps<"button"> & {
    icon?: ReactNode;
    tone?: keyof typeof actionTone;
  }
>(({ icon, tone = "default", className, children, ...props }, ref) => (
  <button
    ref={ref}
    // A plain button; a caller inside a form can override the type.
    type="button"
    {...props}
    className={cn(
      "flex h-full shrink-0 items-center justify-center gap-1 border-l border-border px-2 text-sm font-medium transition-colors active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 max-md:min-w-11 md:gap-2 md:px-4 [&>svg]:size-4 [&>svg]:shrink-0",
      actionTone[tone],
      className
    )}
  >
    {icon}
    {children}
  </button>
));
MesHeaderAction.displayName = "MesHeaderAction";

/**
 * A work-type timer as a header segment: the elapsed time is the start/pause
 * button. Idle it is quiet, with a green play glyph, so it never reads as the
 * green finishing action beside it; running it is solid red with a live dot.
 * Callers own the form it submits.
 */
export const MesHeaderTimer = forwardRef<
  HTMLButtonElement,
  ComponentProps<"button"> & {
    active: boolean;
    elapsedMs: number;
    /** The translated work type: Setup, Labor, Machine. */
    label: string;
  }
>(({ active, elapsedMs, label, className, ...props }, ref) => {
  const { t } = useLingui();
  const elapsedId = useId();
  return (
    <button
      ref={ref}
      // The caller's form decides: pass type submit, with an in-flight guard.
      type="button"
      aria-label={active ? t`Pause ${label} timer` : t`Start ${label} timer`}
      // The elapsed time, which the label above replaces as the name.
      aria-describedby={elapsedId}
      className={cn(
        "flex h-full shrink-0 items-center gap-1 border-l border-border px-2 transition-colors active:scale-[0.98] max-md:min-w-11 max-md:justify-center md:gap-2 md:px-4 disabled:bg-muted disabled:text-muted-foreground",
        active
          ? "bg-red-500 text-white hover:bg-red-600"
          : "text-foreground hover:bg-accent [&>svg]:text-emerald-600 dark:[&>svg]:text-emerald-400",
        className
      )}
      {...props}
    >
      {active ? (
        <span
          aria-hidden
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-white max-md:hidden"
        />
      ) : null}
      <span className="flex flex-col items-end leading-none">
        <span id={elapsedId} className="text-sm font-medium tabular-nums">
          {/* The clock moves between the server render and hydration, so the
              elapsed time is only rendered in the browser. */}
          <ClientOnly fallback={formatClock(0)}>
            {() => formatClock(elapsedMs)}
          </ClientOnly>
          <span className="sr-only">
            {active ? t`, running` : t`, not running`}
          </span>
        </span>
        <span className="text-[0.5625rem] uppercase tracking-wider opacity-80 max-md:text-xs">
          {label}
        </span>
      </span>
      {active ? <LuPause className="size-4" /> : <LuPlay className="size-4" />}
    </button>
  );
});
MesHeaderTimer.displayName = "MesHeaderTimer";

/**
 * A `MesHeaderTimer` for a clock that is not a production event (a
 * maintenance dispatch, a service job): `baseMs` logged, plus the running
 * time since `startTime`. Ticks on its own, so the page does not re-render.
 */
export function MesHeaderClock({
  startTime,
  baseMs = 0,
  ...props
}: Omit<ComponentProps<typeof MesHeaderTimer>, "active" | "elapsedMs"> & {
  startTime: string | null;
  baseMs?: number;
}) {
  const elapsedMs = useElapsedSince(startTime, baseMs);
  return (
    <MesHeaderTimer active={!!startTime} elapsedMs={elapsedMs} {...props} />
  );
}

/** Phones: the screen's main actions in thumb reach, under the content. */
export function MesBottomBar({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useMesBottomBar();
  return (
    <div
      ref={ref}
      data-mes-bottom-bar
      className={cn(
        "flex shrink-0 gap-2 border-t border-border bg-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden [&>*]:h-12 [&>*]:min-w-0 [&>*]:flex-1",
        className
      )}
    >
      {children}
    </div>
  );
}

/** The phone bottom bar's filled green finishing button. */
export const completeButtonClass =
  "bg-none bg-emerald-600 text-white hover:bg-emerald-700";
