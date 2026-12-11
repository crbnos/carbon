// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  cn,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { forwardRef } from "react";
import { FaPause, FaPlay, FaPlus } from "react-icons/fa6";
import {
  LuBarcode,
  LuEllipsisVertical,
  LuHammer,
  LuHardHat,
  LuPackageCheck,
  LuPanelRightClose,
  LuPanelRightOpen,
  LuTimer
} from "react-icons/lu";

/**
 * The operation's action panel: a full-height column from `lg` (collapsible to
 * an icon rail), a pinned bottom action bar below it. The host renders it
 * once, in the screen's `dock` area, with `DockBody` inside.
 */
export const Dock = forwardRef<
  HTMLElement,
  ComponentProps<"aside"> & {
    collapsed?: boolean;
    onCollapsedChange?: (collapsed: boolean) => void;
  }
>(
  (
    { children, className, collapsed = false, onCollapsedChange, ...props },
    ref
  ) => {
    const { t } = useLingui();
    return (
      <aside
        {...props}
        ref={ref}
        data-collapsed={collapsed}
        className={cn(
          "group/dock flex min-h-0 min-w-0 items-center gap-2 border-t bg-background/95 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/60",
          "op-lg:w-[var(--controls-width)] op-lg:flex-col op-lg:items-stretch op-lg:overflow-y-auto op-lg:overflow-x-hidden op-lg:border-t-0 op-lg:border-l op-lg:p-2 op-lg:transition-[width] op-lg:duration-200 op-lg:data-[collapsed=true]:w-[76px]",
          className
        )}
      >
        {children}
        {onCollapsedChange && (
          <button
            type="button"
            onClick={() => onCollapsedChange(!collapsed)}
            aria-label={collapsed ? t`Expand panel` : t`Collapse panel`}
            aria-expanded={!collapsed}
            className="mt-auto hidden h-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring op-lg:flex"
          >
            {collapsed ? (
              <LuPanelRightOpen className="size-4" />
            ) : (
              <LuPanelRightClose className="size-4" />
            )}
          </button>
        )}
      </aside>
    );
  }
);
Dock.displayName = "Dock";

/**
 * The dock's contents, in order: `DockFacts`, `WorkTypeToggle`, `DockStart`,
 * `DockActions`. Phones: the work-type picker on its own row, then the big
 * button with what is running beside it, then Log and More.
 */
export function DockBody({ children }: { children: ReactNode }) {
  return (
    <div className="flex w-full min-w-0 items-center gap-2 op-lg:flex-col op-lg:py-2 op-max-md:flex-wrap op-max-md:gap-y-2">
      {children}
    </div>
  );
}

/** Where the work is and what it makes, in the open dock from `lg`. */
export function DockFacts({
  workCenter,
  item
}: {
  workCenter: ReactNode;
  item: ReactNode;
}) {
  return (
    <dl className="hidden w-full gap-3 rounded-lg border bg-card p-3 op-lg:grid op-lg:group-data-[collapsed=true]/dock:hidden">
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">
          <Trans>Work Center</Trans>
        </dt>
        <dd>
          {workCenter && (
            <span className="text-sm break-words font-medium">
              {workCenter}
            </span>
          )}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">
          <Trans>Item</Trans>
        </dt>
        <dd className="text-sm break-words font-medium">{item}</dd>
      </div>
    </dl>
  );
}

/** The planned durations: a work type shows when its duration is above 0. */
type WorkDurations = {
  setupDuration: number;
  laborDuration: number;
  machineDuration: number;
};

/** Setup, Labor or Machine: which timer the big button runs. */
export function WorkTypeToggle({
  active,
  operation,
  value,
  onChange,
  className
}: {
  /** The timers running now: each shows a dot. */
  active: { setup: boolean; labor: boolean; machine: boolean };
  operation: WorkDurations;
  value: string;
  onChange: (type: string) => void;
  className?: string;
}) {
  const { t } = useLingui();
  const count =
    (operation.setupDuration > 0 ? 1 : 0) +
    (operation.laborDuration > 0 ? 1 : 0) +
    (operation.machineDuration > 0 ? 1 : 0);

  return (
    <ToggleGroup
      value={value}
      type="single"
      aria-label={t`Time type`}
      onValueChange={(type) => {
        // Clicking the selected choice again does not clear it.
        if (!type) return;
        onChange(type);
      }}
      disabled={!!value && count <= 1}
      className={cn(
        "grid w-full op-lg:group-data-[collapsed=true]/dock:grid-cols-1",
        count <= 1 && "grid-cols-1",
        // Phones: one type needs no picker; the caption names it.
        count <= 1 && "op-max-md:hidden",
        count === 2 && "grid-cols-2 op-lg:py-2",
        count === 3 && "grid-cols-3 op-lg:py-2",
        className
      )}
    >
      {operation.setupDuration > 0 && (
        <ToggleGroupItem
          className="flex flex-col items-center relative justify-center text-center h-12 op-lg:h-14 w-full op-max-md:h-10 op-max-md:flex-row op-max-md:gap-1.5"
          value="Setup"
          size="lg"
          aria-label={active.setup ? t`Setup, timer running` : t`Setup`}
        >
          <LuTimer className="size-6 pt-1 op-max-md:size-4 op-max-md:pt-0" />
          <span className="text-xxs op-max-md:text-sm op-lg:group-data-[collapsed=true]/dock:sr-only">
            <Trans>Setup</Trans>
          </span>
          {active.setup && <RunningDot />}
        </ToggleGroupItem>
      )}
      {operation.laborDuration > 0 && (
        <ToggleGroupItem
          className="flex flex-col items-center relative justify-center text-center h-12 op-lg:h-14 w-full op-max-md:h-10 op-max-md:flex-row op-max-md:gap-1.5"
          value="Labor"
          size="lg"
          aria-label={active.labor ? t`Labor, timer running` : t`Labor`}
        >
          <LuHardHat className="size-6 pt-1 op-max-md:size-4 op-max-md:pt-0" />
          <span className="text-xxs op-max-md:text-sm op-lg:group-data-[collapsed=true]/dock:sr-only">
            <Trans>Labor</Trans>
          </span>
          {active.labor && <RunningDot />}
        </ToggleGroupItem>
      )}
      {operation.machineDuration > 0 && (
        <ToggleGroupItem
          className="flex flex-col items-center relative justify-center text-center h-12 op-lg:h-14 w-full op-max-md:h-10 op-max-md:flex-row op-max-md:gap-1.5"
          value="Machine"
          size="lg"
          aria-label={active.machine ? t`Machine, timer running` : t`Machine`}
        >
          <LuHammer className="size-6 pt-1 op-max-md:size-4 op-max-md:pt-0" />
          <span className="text-xxs op-max-md:text-sm op-lg:group-data-[collapsed=true]/dock:sr-only">
            <Trans>Machine</Trans>
          </span>
          {active.machine && <RunningDot />}
        </ToggleGroupItem>
      )}
    </ToggleGroup>
  );
}

function RunningDot() {
  return (
    <span className="absolute -top-1 -right-1 h-3 w-3 op-max-md:top-1.5 op-max-md:right-1.5 op-max-md:size-2 bg-emerald-500 rounded-full" />
  );
}

/**
 * The big start and pause button (`PlayButton`, `PauseButton`, or the host's
 * form around one), and below it what it will do or what is running. On a
 * phone the caption sits beside it; from `md` the wrapper is invisible to layout.
 */
export function DockStart({
  running,
  idleLabel,
  children
}: {
  /** The timer running now: its work type and elapsed time, formatted. */
  running: { workType: string; elapsed: string } | null;
  /** What the button starts ("Start labor"). */
  idleLabel: string;
  children: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col items-center gap-0.5 op-md:contents op-max-md:min-w-0 op-max-md:flex-1 op-max-md:flex-row op-max-md:gap-3">
      {children}
      {/* What is running, for assistive tech at every width: the caption
          below is hidden on tablets and in the collapsed dock, and the button
          already says what it will do. */}
      {running && (
        <span role="timer" className="sr-only">
          {t`${running.workType} running: ${running.elapsed}`}
        </span>
      )}
      {/* The dock only; the rail and the phone bar stay icon-sized. */}
      <div
        aria-hidden
        className={cn(
          "flex flex-col items-center gap-0.5 text-center op-md:op-max-lg:hidden op-lg:group-data-[collapsed=true]/dock:hidden",
          // Phones: the caption beside the button, the type over the time.
          "op-max-md:min-w-0 op-max-md:items-start op-max-md:gap-0 op-max-md:text-left op-max-md:whitespace-nowrap"
        )}
      >
        {running ? (
          <>
            <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 op-max-md:leading-tight">
              <span className="size-2 animate-pulse rounded-full bg-emerald-500" />
              <span>{running.workType}</span>
            </span>
            <span className="font-mono text-lg tabular-nums op-max-md:text-base op-max-md:font-semibold op-max-md:leading-tight">
              {running.elapsed}
            </span>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">{idleLabel}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Select a unit, Log completed (or Complete batch) and More actions: icon
 * buttons on a phone, a tablet and in the collapsed dock; full buttons in
 * the open dock from `lg`.
 */
export function DockActions({
  complete,
  completeDisabled = false,
  completeTestId,
  onComplete,
  onMore,
  onPickUnit
}: {
  /** `log`: a quantity of this operation; `batch`: the whole batch. */
  complete: "log" | "batch";
  completeDisabled?: boolean;
  completeTestId?: string;
  onComplete: () => void;
  /** Opens the host's actions; the button that opened it gets focus back. */
  onMore: (opener: HTMLElement) => void;
  /** When given, the operator must pick the unit they work on. */
  onPickUnit?: () => void;
}) {
  const { t } = useLingui();
  const iconClass =
    "text-accent-foreground group-hover:text-accent-foreground/80";
  const more = (event: MouseEvent<HTMLElement>) => onMore(event.currentTarget);
  return (
    <>
      <div className="flex flex-row op-lg:hidden op-lg:group-data-[collapsed=true]/dock:flex op-lg:flex-col items-center gap-2 justify-center">
        {onPickUnit && (
          <div className="flex flex-col items-center gap-0.5">
            <IconButtonWithTooltip
              icon={<LuBarcode className={iconClass} />}
              tooltip={t`Select a unit`}
              onClick={onPickUnit}
            />
          </div>
        )}
        <div className="flex flex-col items-center gap-0.5">
          <IconButtonWithTooltip
            disabled={completeDisabled}
            icon={
              complete === "batch" ? (
                <LuPackageCheck className={iconClass} />
              ) : (
                <FaPlus className={iconClass} />
              )
            }
            tooltip={
              complete === "batch" ? t`Complete Batch` : t`Log Completed`
            }
            onClick={onComplete}
          />
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <IconButtonWithTooltip
            icon={<LuEllipsisVertical className={iconClass} />}
            tooltip={t`More Actions`}
            onClick={more}
          />
        </div>
      </div>
      <div className="hidden w-full flex-col gap-2 op-lg:flex op-lg:group-data-[collapsed=true]/dock:hidden">
        {onPickUnit && (
          <Button
            size="lg"
            variant="primary"
            className="w-full"
            leftIcon={<LuBarcode />}
            onClick={onPickUnit}
          >
            <Trans>Select a unit</Trans>
          </Button>
        )}
        <Button
          size="lg"
          variant="secondary"
          className="w-full"
          leftIcon={complete === "batch" ? <LuPackageCheck /> : <FaPlus />}
          data-testid={completeTestId}
          isDisabled={completeDisabled}
          onClick={onComplete}
        >
          {complete === "batch" ? (
            <Trans>Complete batch</Trans>
          ) : (
            <Trans>Log completed</Trans>
          )}
        </Button>
        <Button
          size="lg"
          variant="ghost"
          className="w-full"
          leftIcon={<LuEllipsisVertical />}
          onClick={more}
        >
          <Trans>More actions</Trans>
        </Button>
      </div>
    </>
  );
}

export const ButtonWithTooltip = forwardRef<
  HTMLButtonElement,
  ComponentProps<"button"> & { tooltip: string }
>(({ tooltip, children, ...props }, ref) => {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button ref={ref} aria-label={tooltip} {...props}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
});
ButtonWithTooltip.displayName = "ButtonWithTooltip";

export function IconButtonWithTooltip({
  icon,
  tooltip,
  disabled,
  variant,
  ...props
}: ComponentProps<"button"> & {
  icon: ReactNode;
  tooltip: string;
  variant?: "default" | "success" | "destructive";
  disabled?: boolean;
}) {
  return (
    <ButtonWithTooltip
      {...props}
      tooltip={tooltip}
      disabled={disabled}
      className={cn(
        "size-12 shrink-0 text-lg op-lg:size-[8dvh] op-lg:group-data-[collapsed=true]/dock:size-12 flex flex-row items-center gap-2 justify-center bg-accent rounded-full shadow-lg hover:cursor-pointer hover:accent transition-colors disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-30 text-accent-foreground group-hover:text-accent-foreground/80",
        variant === "success" &&
          "bg-emerald-500 !text-white hover:bg-emerald-600 hover:text-white",
        variant === "destructive" &&
          "bg-red-500 !text-white hover:bg-red-600 hover:text-white"
      )}
    >
      {icon}
    </ButtonWithTooltip>
  );
}

export const PauseButton = forwardRef<
  HTMLButtonElement,
  // The translated work type the timer runs, so the name says which timer.
  ComponentProps<"button"> & { workType?: string }
>(({ className, workType, ...props }, ref) => {
  const { t } = useLingui();
  return (
    <ButtonWithTooltip
      ref={ref}
      {...props}
      tooltip={workType ? t`Pause ${workType}` : t`Pause`}
      className={cn(
        "group size-14 text-2xl op-lg:size-24 op-lg:text-4xl op-lg:tall:size-32 op-lg:group-data-[collapsed=true]/dock:!size-14 op-lg:group-data-[collapsed=true]/dock:!text-2xl shrink-0 flex flex-row items-center gap-2 justify-center bg-red-500 rounded-full shadow-lg hover:cursor-pointer hover:bg-red-600 transition-[color,background-color,translate] text-accent disabled:bg-muted disabled:text-muted-foreground/80 border-b-4 border-red-700 active:border-b-0 active:translate-y-1 disabled:bg-gray-500 disabled:hover:bg-gray-600 disabled:border-gray-700 disabled:text-white",
        className
      )}
    >
      <FaPause />
    </ButtonWithTooltip>
  );
});
PauseButton.displayName = "PauseButton";

export const PlayButton = forwardRef<
  HTMLButtonElement,
  // The translated work type the timer runs, so the name says which timer.
  ComponentProps<"button"> & { workType?: string }
>(({ className, workType, ...props }, ref) => {
  const { t } = useLingui();
  return (
    <ButtonWithTooltip
      ref={ref}
      {...props}
      tooltip={workType ? t`Start ${workType}` : t`Start`}
      className={cn(
        "group size-14 text-2xl op-lg:size-24 op-lg:text-4xl op-lg:tall:size-32 op-lg:group-data-[collapsed=true]/dock:!size-14 op-lg:group-data-[collapsed=true]/dock:!text-2xl shrink-0 flex flex-row items-center gap-2 justify-center bg-emerald-500 rounded-full shadow-lg hover:cursor-pointer hover:bg-emerald-600 transition-[color,background-color,translate] text-accent disabled:bg-muted disabled:text-muted-foreground/80 border-b-4 border-emerald-700 active:border-b-0 active:translate-y-1 disabled:bg-gray-500 disabled:hover:bg-gray-600 disabled:border-gray-700 disabled:text-white",
        className
      )}
    >
      <FaPlay />
    </ButtonWithTooltip>
  );
});
PlayButton.displayName = "PlayButton";
