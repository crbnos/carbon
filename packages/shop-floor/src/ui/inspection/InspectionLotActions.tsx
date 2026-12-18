// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, ClientOnly, cn } from "@carbon/react";
import { formatClock } from "@carbon/utils/duration";
import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ButtonHTMLAttributes,
  ComponentProps,
  ReactNode,
  Ref
} from "react";
import { forwardRef } from "react";
import {
  LuCheck,
  LuCheckCheck,
  LuContrast,
  LuEllipsisVertical,
  LuPause,
  LuPlay,
  LuScan,
  LuX
} from "react-icons/lu";

/**
 * Colors for a timer toggle that isn't the big round `PlayButton` /
 * `PauseButton`: green to start, red to pause, the same as those.
 */
export function timerToggleColor(running: boolean) {
  return running
    ? "bg-red-500 text-white hover:bg-red-600"
    : "bg-emerald-500 text-white hover:bg-emerald-600";
}

const actionTone = {
  default: "text-foreground/80 hover:bg-accent hover:text-foreground",
  // The screen's finishing action: the one filled green control.
  complete:
    "bg-emerald-600 px-4 text-white shadow-sm hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500",
  danger:
    "text-red-600 hover:bg-red-500/10 dark:text-red-400 dark:hover:bg-red-500/15",
  warning:
    "text-amber-600 hover:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-500/15",
  success:
    "text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/15"
} as const;

/**
 * A lot header action: a 40px rounded control, an icon and a label. Without
 * a label it is a square icon button (give it an aria-label). The MES
 * work-screen header's `MesHeaderAction`, for a host that is not the MES.
 */
export const InspectionHeaderAction = forwardRef<
  HTMLButtonElement,
  ComponentProps<"button"> & {
    icon?: ReactNode;
    tone?: keyof typeof actionTone;
  }
>(function InspectionHeaderAction(
  { icon, tone = "default", className, children, type = "button", ...props },
  ref
) {
  return (
    <button
      ref={ref}
      // oxlint-disable-next-line react/button-has-type -- the caller's type, "button" by default
      type={type}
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
  );
});

/** A lot verdict the operator can press, and whether it is open to them now. */
export type InspectionLotAction = { onPress: () => void; disabled: boolean };

/**
 * The lot's actions at the right of the desktop header: Add Sample, Reject,
 * Partial, Accept, more actions, then Complete passed, the one filled
 * finishing action, last. The host passes what each does; `completePassed`
 * is its own control, drawn with `CompletePassedButton`. The timers go in
 * `InspectionLotHeader`'s `timers`.
 */
export function InspectionLotActions({
  addSample,
  completePassed,
  reject,
  partial,
  accept,
  onMore
}: {
  /** Absent when the lot cannot take another sample. `prompt` marks it while the plan's samples are short. */
  addSample: { onPress: () => void; prompt: boolean } | null;
  completePassed?: ReactNode;
  reject: InspectionLotAction;
  /** Absent until every unit has a verdict and both outcomes are there. */
  partial: InspectionLotAction | null;
  accept: InspectionLotAction;
  onMore: () => void;
}) {
  const { t } = useLingui();
  return (
    <>
      {addSample ? (
        <InspectionHeaderAction
          icon={<LuScan />}
          onClick={addSample.onPress}
          className={cn(
            "hidden op-lg:inline-flex",
            addSample.prompt && "text-primary"
          )}
        >
          <Trans>Add Sample</Trans>
        </InspectionHeaderAction>
      ) : null}
      <InspectionHeaderAction
        tone="danger"
        title={t`Reject`}
        aria-label={t`Reject`}
        icon={<LuX />}
        onClick={reject.onPress}
        disabled={reject.disabled}
      >
        <span className="hidden op-lg:inline">
          <Trans>Reject</Trans>
        </span>
      </InspectionHeaderAction>
      {partial ? (
        <InspectionHeaderAction
          tone="warning"
          title={t`Partial`}
          aria-label={t`Partial`}
          icon={<LuContrast />}
          onClick={partial.onPress}
          disabled={partial.disabled}
        >
          <span className="hidden op-lg:inline">
            <Trans>Partial</Trans>
          </span>
        </InspectionHeaderAction>
      ) : null}
      <InspectionHeaderAction
        tone="success"
        title={t`Accept`}
        aria-label={t`Accept`}
        icon={<LuCheck />}
        onClick={accept.onPress}
        disabled={accept.disabled}
      >
        <span className="hidden op-lg:inline">
          <Trans>Accept</Trans>
        </span>
      </InspectionHeaderAction>
      <InspectionHeaderAction
        aria-label={t`More actions`}
        icon={<LuEllipsisVertical />}
        onClick={onMore}
      />
      {completePassed}
    </>
  );
}

/**
 * Phones: the lot actions as labelled 48px buttons in thumb reach, at the
 * bottom of the screen. The host renders it only on a phone and passes the
 * bottom bar's ref.
 */
export function InspectionLotPhoneBar({
  barRef,
  completePassed,
  reject,
  partial,
  accept
}: {
  barRef?: Ref<HTMLDivElement>;
  /** `CompletePassedButton` with `variant="bar"`, when it shows. */
  completePassed?: ReactNode;
  reject: InspectionLotAction;
  partial: InspectionLotAction | null;
  accept: InspectionLotAction;
}) {
  return (
    <div
      ref={barRef}
      data-mes-bottom-bar
      className="flex shrink-0 flex-wrap gap-2 border-t border-border bg-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] op-md:hidden [&>button]:min-w-0 [&>button]:flex-1"
    >
      {/* Its label carries a count, so it takes a row of its own. */}
      {completePassed ? (
        <div className="basis-full [&>*]:w-full">{completePassed}</div>
      ) : null}
      <Button
        size="lg"
        variant="secondary"
        leftIcon={<LuX />}
        isDisabled={reject.disabled}
        onClick={reject.onPress}
        className="h-12 text-red-600 dark:text-red-400"
      >
        <span className="truncate">
          <Trans>Reject</Trans>
        </span>
      </Button>
      {partial ? (
        <Button
          size="lg"
          variant="secondary"
          leftIcon={<LuContrast />}
          onClick={partial.onPress}
          isDisabled={partial.disabled}
          className="h-12 text-amber-600 dark:text-amber-400"
        >
          <span className="truncate">
            <Trans>Partial</Trans>
          </span>
        </Button>
      ) : null}
      <Button
        size="lg"
        leftIcon={<LuCheck />}
        isDisabled={accept.disabled}
        onClick={accept.onPress}
        className="h-12"
      >
        <span className="truncate">
          <Trans>Accept</Trans>
        </span>
      </Button>
    </div>
  );
}

/**
 * Progressive completion of what has passed so far, while the lot stays
 * open. The host wraps it in the form that posts it; `type` and `onClick`
 * reach the button.
 */
export function CompletePassedButton({
  count,
  accepted,
  busy,
  variant = "header",
  type = "submit",
  onClick
}: {
  count: number;
  /** The lot is already accepted: the label drops "passed". */
  accepted: boolean;
  busy: boolean;
  variant?: "header" | "bar";
  type?: ButtonHTMLAttributes<HTMLButtonElement>["type"];
  onClick?: () => void;
}) {
  const { t } = useLingui();
  const label = accepted
    ? `${t`Complete`} (${count})`
    : t`Complete (${count} passed)`;

  if (variant === "bar") {
    return (
      <Button
        type={type}
        size="lg"
        isDisabled={busy}
        leftIcon={<LuCheckCheck />}
        onClick={onClick}
        // The phone bar's filled green finishing button.
        className="h-12 w-full bg-none bg-emerald-600 text-white hover:bg-emerald-700"
      >
        <span className="truncate">{label}</span>
      </Button>
    );
  }

  return (
    <InspectionHeaderAction
      type={type}
      tone="complete"
      disabled={busy}
      aria-label={label}
      title={label}
      icon={<LuCheckCheck />}
      onClick={onClick}
    >
      {/* The full label where the header has room; else the verb and the
          count, never the count alone. */}
      <span className="hidden tabular-nums op-xl:inline">{label}</span>
      <span className="flex items-center gap-1.5 op-xl:hidden">
        <Trans>Complete</Trans>
        <span className="rounded-full bg-white/20 px-1.5 text-xs tabular-nums">
          {count}
        </span>
      </span>
    </InspectionHeaderAction>
  );
}

/**
 * One work type's timer in the lot header: a clock pill that is its own
 * start/pause button. Idle it is neutral with a green play disc; running it
 * is tinted red with a pause disc and a live dot, so the one filled green
 * control on the bar stays the finishing action. The host wraps it in the
 * form that posts the press; `type` and `onClick` reach the button.
 */
export function InspectionTimerButton({
  workTypeLabel,
  active,
  elapsedMs,
  disabled,
  elapsedId,
  buttonRef,
  type = "submit",
  onClick
}: {
  workTypeLabel: string;
  /** Running, or about to be: the host passes its optimistic state. */
  active: boolean;
  elapsedMs: number;
  disabled: boolean;
  /** The id of the elapsed time, which describes the button. */
  elapsedId: string;
  buttonRef?: Ref<HTMLButtonElement>;
  type?: ButtonHTMLAttributes<HTMLButtonElement>["type"];
  onClick?: () => void;
}) {
  const { t } = useLingui();
  return (
    <button
      ref={buttonRef}
      disabled={disabled}
      onClick={onClick}
      // oxlint-disable-next-line react/button-has-type -- the host's form decides: submit in the MES
      type={type}
      aria-label={
        active
          ? t`Pause ${workTypeLabel} timer`
          : t`Start ${workTypeLabel} timer`
      }
      // The elapsed time, which the label above replaces as the name.
      aria-describedby={elapsedId}
      className={cn(
        "group inline-flex h-10 shrink-0 items-center gap-2.5 rounded-full border py-1 pl-1 pr-4 transition-[background-color,border-color,scale] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 op-max-md:mr-1.5 op-max-md:pr-3",
        active
          ? "border-red-500/30 bg-red-500/10 text-red-700 hover:bg-red-500/15 dark:text-red-300"
          : "border-border bg-card text-foreground hover:bg-accent"
      )}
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
          {/* The running state, read with the elapsed time. */}
          <span className="sr-only">
            {active ? t`, running` : t`, not running`}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1 text-[0.625rem] font-medium uppercase tracking-wider opacity-70">
          {active ? (
            <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
          ) : null}
          {workTypeLabel}
        </span>
      </span>
    </button>
  );
}
