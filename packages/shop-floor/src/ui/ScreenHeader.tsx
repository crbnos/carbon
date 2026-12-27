// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, ClientOnly, cn } from "@carbon/react";
import { formatClock } from "@carbon/utils/duration";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps, ReactElement, ReactNode, Ref } from "react";
import { cloneElement, forwardRef, isValidElement, useId } from "react";
import { LuChevronLeft, LuPause, LuPlay } from "react-icons/lu";
import { useElapsedSince } from "./useEventTotals";

/**
 * The header of every work screen (operation, assembly, inspection, dispatch,
 * service) from `op-md`. Three zones, left to right:
 *   - where you are: the host's `leading` control, a quiet `back`, the
 *     record's id over what it is (item, operation, customer);
 *   - its state: the timers, beside the identity, read as "on this, for
 *     this long";
 *   - what you can do: quiet secondary actions, ⋮, and the one filled
 *     finishing action last — away from the timer, the most-pressed control.
 * Below `op-md` it is hidden: phones show `ScreenAppBar`.
 */
export function ScreenHeader({
  title,
  subtitle,
  badges,
  leading,
  back,
  timers,
  children
}: {
  title: ReactNode;
  /** What the record is: item, operation, work center, customer. */
  subtitle?: ReactNode;
  /** Status and markers, beside the title. */
  badges?: ReactNode;
  /** The host's first control, e.g. its sidebar trigger. */
  leading?: ReactNode;
  /** The host's way back: a `ScreenHeaderBack`. */
  back?: ReactNode;
  /** `ScreenHeaderTimer`s / `ScreenHeaderClock`s. */
  timers?: ReactNode;
  /** `ScreenHeaderAction`s: secondary first, the `complete` one last. */
  children?: ReactNode;
}) {
  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border bg-card px-3 op-max-md:hidden op-lg:px-4">
      {leading || back ? (
        <>
          <div className="flex shrink-0 items-center gap-1">
            {leading}
            {back}
          </div>
          <div aria-hidden className="h-8 w-px shrink-0 bg-border" />
        </>
      ) : null}

      {/* The record ID and its badges never give way: the column's
          minimum width is theirs. Only the subtitle does: it may break
          anywhere (so it adds nothing to that minimum) and is clamped to one
          line with an ellipsis. */}
      <div className="flex flex-col justify-center">
        <div className="flex items-center gap-2 [&>*]:shrink-0">
          <h1 className="whitespace-nowrap text-base font-semibold leading-tight tracking-tight">
            {title}
          </h1>
          {badges}
        </div>
        {subtitle ? (
          <p className="line-clamp-1 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">
            {subtitle}
          </p>
        ) : null}
      </div>

      {timers ? (
        <div className="ml-2 flex shrink-0 items-center gap-2">{timers}</div>
      ) : null}

      <div className="flex-1" />
      {children ? (
        <div className="flex shrink-0 items-center gap-1.5">{children}</div>
      ) : null}
    </header>
  );
}

type LinkElement = ReactElement<{ className?: string; children?: ReactNode }>;

/**
 * `ScreenHeader`'s quiet way back: a chevron, and the place's name from
 * `op-xl`. Give it the host's link element as its child (the MES passes a
 * router `Link`); without one it is a plain button.
 */
export function ScreenHeaderBack({
  label,
  children,
  onClick
}: {
  label: ReactNode;
  /** The host's link, e.g. `<Link to="…" />`: it gets the class and content. */
  children?: LinkElement;
  onClick?: () => void;
}) {
  const className =
    "flex h-9 items-center gap-1 rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
  const content = (
    <>
      <LuChevronLeft className="size-4" />
      <span className="hidden op-xl:inline">{label}</span>
    </>
  );
  if (isValidElement(children)) {
    return cloneElement(
      children,
      { className: cn(className, children.props.className) },
      content
    );
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  );
}

/** "item · operation": the parts given, in order. */
export function joinDetails(...parts: (string | null | undefined)[]) {
  return parts.filter(Boolean).join(" · ");
}

const actionTone = {
  default: "text-foreground/80 hover:bg-accent hover:text-foreground",
  // The screen's finishing action: the one filled green control.
  complete:
    "bg-emerald-600 px-4 text-white shadow-sm hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500",
  primary:
    "bg-primary px-4 text-primary-foreground shadow-sm hover:bg-primary/90",
  danger:
    "text-red-600 hover:bg-red-500/10 dark:text-red-400 dark:hover:bg-red-500/15",
  warning:
    "text-amber-600 hover:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-500/15",
  success:
    "text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/15"
} as const;

/**
 * A header action: a 40px rounded control, an icon and a label. Without a
 * label it is a square icon button (give it an aria-label).
 */
export const ScreenHeaderAction = forwardRef<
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
      "inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-[background-color,color,scale] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0",
      actionTone[tone],
      !children && "w-10 px-0",
      className
    )}
  >
    {icon}
    {children}
  </button>
));
ScreenHeaderAction.displayName = "ScreenHeaderAction";

/**
 * A work-type timer: a clock pill that is its own start/pause button. Idle
 * it is neutral with a green play disc; running it is tinted red with a
 * pause disc and a live dot, so the one filled green control on the bar
 * stays the finishing action. The host owns the form it submits.
 */
export const ScreenHeaderTimer = forwardRef<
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
      // The host's form decides: pass type submit, with an in-flight guard.
      type="button"
      aria-label={active ? t`Pause ${label} timer` : t`Start ${label} timer`}
      // The elapsed time, which the label above replaces as the name.
      aria-describedby={elapsedId}
      className={cn(
        "group inline-flex h-10 shrink-0 items-center gap-2.5 rounded-full border py-1 pl-1 pr-4 transition-[background-color,border-color,scale] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 op-max-md:mr-1.5 op-max-md:pr-3",
        active
          ? "border-red-500/30 bg-red-500/10 text-red-700 hover:bg-red-500/15 dark:text-red-300"
          : "border-border bg-card text-foreground hover:bg-accent",
        className
      )}
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-full text-white shadow-sm transition-colors",
          active
            ? "bg-red-500 group-hover:bg-red-600"
            : "bg-emerald-600 group-hover:bg-emerald-700"
        )}
      >
        {active ? (
          <LuPause className="size-3.5 fill-current" />
        ) : (
          <LuPlay className="ml-0.5 size-3.5 fill-current" />
        )}
      </span>
      <span className="flex flex-col items-start leading-none">
        <span
          id={elapsedId}
          className="flex items-center gap-1.5 font-mono text-sm font-semibold tabular-nums"
        >
          {/* The clock moves between the server render and hydration, so the
              elapsed time is only rendered in the browser. */}
          <ClientOnly fallback={formatClock(0)}>
            {() => formatClock(elapsedMs)}
          </ClientOnly>
          <span className="sr-only">
            {active ? t`, running` : t`, not running`}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1 text-[0.625rem] font-medium uppercase tracking-wider opacity-70">
          {active ? (
            <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
          ) : null}
          {label}
        </span>
      </span>
    </button>
  );
});
ScreenHeaderTimer.displayName = "ScreenHeaderTimer";

/**
 * A `ScreenHeaderTimer` for a clock that is not a production event (a
 * maintenance dispatch, a service job): `baseMs` logged, plus the running
 * time since `startTime`. Ticks on its own, so the page does not re-render.
 */
export function ScreenHeaderClock({
  startTime,
  baseMs = 0,
  ...props
}: Omit<ComponentProps<typeof ScreenHeaderTimer>, "active" | "elapsedMs"> & {
  startTime: string | null;
  baseMs?: number;
}) {
  const { t } = useLingui();
  const elapsedMs = useElapsedSince(startTime, baseMs);
  const running = !!startTime;
  // One clock-in, not a work type: it starts and stops, and says when it runs.
  return (
    <ScreenHeaderTimer
      active={running}
      elapsedMs={elapsedMs}
      aria-label={running ? t`Stop` : t`Start`}
      {...props}
      label={running ? t`Running` : props.label}
    />
  );
}

/**
 * Below `op-md`: the screen's main actions in thumb reach, under the
 * content. The host passes `barRef` to learn where the bar sits (the MES
 * lifts its toasts above it).
 */
export function ScreenBottomBar({
  children,
  className,
  barRef
}: {
  children: ReactNode;
  className?: string;
  barRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={barRef}
      data-mes-bottom-bar
      className={cn(
        "flex shrink-0 gap-2 border-t border-border bg-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] op-md:hidden [&>*]:h-12 [&>*]:min-w-0 [&>*]:flex-1",
        className
      )}
    >
      {children}
    </div>
  );
}

/** The bottom bar's filled green finishing button. */
export const completeButtonClass =
  "bg-none bg-emerald-600 text-white hover:bg-emerald-700";

/**
 * A pushed work screen's header below `op-md`: one 52px bar with the host's
 * `back` (a `ScreenAppBarBack`), a 17px title over its `subtitle`, and up to
 * 2 actions. From `op-md` it is hidden: `ScreenHeader` shows instead.
 */
export function ScreenAppBar({
  title,
  subtitle,
  back,
  actions
}: {
  title: ReactNode;
  /** The parent page's name, under the title. */
  subtitle?: ReactNode;
  back?: ReactNode;
  /** At most 2 icon actions, each 44×44. */
  actions?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 flex h-[calc(52px+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b border-border bg-card px-1 pt-safe op-md:hidden">
      {back ?? <span className="w-2 shrink-0" />}
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <h1 className="truncate text-[1.0625rem] font-semibold leading-tight text-foreground">
          {title}
        </h1>
        {subtitle ? (
          <span className="truncate text-xs text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center self-stretch">{actions}</div>
      ) : null}
    </header>
  );
}

/**
 * `ScreenAppBar`'s Back: a 44px chevron. Give it the host's link element as
 * its child (the MES passes a router `Link`); without one it is a button.
 */
export function ScreenAppBarBack({
  children,
  onClick
}: {
  /** The host's link, e.g. `<Link to="…" />`: it gets the chevron. */
  children?: LinkElement;
  onClick?: () => void;
}) {
  const { t } = useLingui();
  const icon = <LuChevronLeft className="size-6" />;
  return (
    <Button
      asChild={isValidElement(children)}
      isIcon
      variant="ghost"
      size="lg"
      aria-label={t`Back`}
      className="shrink-0"
      onClick={onClick}
    >
      {isValidElement(children)
        ? cloneElement(children, undefined, icon)
        : icon}
    </Button>
  );
}
