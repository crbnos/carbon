// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, ClientOnly, cn } from "@carbon/react";
import { formatClock } from "@carbon/utils/duration";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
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

/** A lot verdict the operator can press, and whether it is open to them now. */
export type InspectionLotAction = { onPress: () => void; disabled: boolean };

/**
 * The lot's actions at the right of the desktop header: Add Sample, Complete
 * passed, Reject, Partial, Accept, more actions, then the timers. The host
 * passes what each does; `completePassed` and `timers` are its own controls,
 * drawn with `CompletePassedButton` and `InspectionTimerButton`.
 */
export function InspectionLotActions({
  addSample,
  completePassed,
  reject,
  partial,
  accept,
  onMore,
  timers
}: {
  /** Absent when the lot cannot take another sample. `prompt` marks it while the plan's samples are short. */
  addSample: { onPress: () => void; prompt: boolean } | null;
  completePassed?: ReactNode;
  reject: InspectionLotAction;
  /** Absent until every unit has a verdict and both outcomes are there. */
  partial: InspectionLotAction | null;
  accept: InspectionLotAction;
  onMore: () => void;
  timers: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <>
      {addSample ? (
        <button
          type="button"
          onClick={addSample.onPress}
          className={cn(
            "hidden h-full shrink-0 items-center gap-1 border-l border-border px-2 text-sm font-medium transition-colors hover:bg-accent active:scale-[0.98] op-md:gap-2 op-md:px-4 op-lg:flex",
            addSample.prompt && "text-primary"
          )}
        >
          <LuScan className="size-4" />
          <Trans>Add Sample</Trans>
        </button>
      ) : null}
      {completePassed}
      <button
        title={t`Reject`}
        aria-label={t`Reject`}
        type="button"
        onClick={reject.onPress}
        disabled={reject.disabled}
        className="flex h-full shrink-0 items-center gap-1 border-l border-border px-2 text-sm font-medium text-red-600 transition-colors hover:bg-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 dark:text-red-400 op-md:gap-2 op-md:px-4"
      >
        <LuX className="size-4" />
        <span className="hidden op-lg:inline">
          <Trans>Reject</Trans>
        </span>
      </button>
      {partial ? (
        <button
          title={t`Partial`}
          aria-label={t`Partial`}
          type="button"
          onClick={partial.onPress}
          disabled={partial.disabled}
          className="flex h-full shrink-0 items-center gap-1 border-l border-border px-2 text-sm font-medium text-amber-600 transition-colors hover:bg-accent active:scale-[0.98] dark:text-amber-400 op-md:gap-2 op-md:px-4"
        >
          <LuContrast className="size-4" />
          <span className="hidden op-lg:inline">
            <Trans>Partial</Trans>
          </span>
        </button>
      ) : null}
      <button
        title={t`Accept`}
        aria-label={t`Accept`}
        type="button"
        onClick={accept.onPress}
        disabled={accept.disabled}
        className="flex h-full shrink-0 items-center gap-1 border-l border-border px-2 text-sm font-medium text-emerald-600 transition-colors hover:bg-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 dark:text-emerald-400 op-md:gap-2 op-md:px-4"
      >
        <LuCheck className="size-4" />
        <span className="hidden op-lg:inline">
          <Trans>Accept</Trans>
        </span>
      </button>
      <button
        type="button"
        aria-label={t`More actions`}
        onClick={onMore}
        className="flex h-full shrink-0 items-center justify-center border-l border-border px-2 transition-colors hover:bg-accent active:scale-[0.98] op-md:px-4"
      >
        <LuEllipsisVertical className="size-4" />
      </button>
      {timers}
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
        variant="secondary"
        isDisabled={busy}
        leftIcon={<LuCheckCheck />}
        onClick={onClick}
        className="h-12 w-full text-emerald-600 dark:text-emerald-400"
      >
        <span className="truncate">{label}</span>
      </Button>
    );
  }

  return (
    <button
      // oxlint-disable-next-line react/button-has-type -- the host's form decides: submit in the MES
      type={type}
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-full shrink-0 items-center gap-1 border-l border-border px-2 text-sm font-medium text-emerald-600 transition-colors hover:bg-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 dark:text-emerald-400 op-md:gap-2 op-md:px-4"
    >
      <LuCheckCheck className="size-4" />
      {/* The label only where the header has room for it; the count
          always. */}
      <span className="hidden tabular-nums op-xl:inline">{label}</span>
      <span className="tabular-nums op-xl:hidden">{count}</span>
    </button>
  );
}

/**
 * One work type's timer in the lot header: its elapsed time and a start or
 * pause. The host wraps it in the form that posts the press; `type` and
 * `onClick` reach the button.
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
        "flex h-full shrink-0 items-center gap-1 border-l border-border px-2 transition-colors active:scale-[0.98] op-max-md:border-l-0 op-md:gap-2 op-md:px-4 disabled:bg-muted disabled:text-muted-foreground",
        timerToggleColor(active)
      )}
    >
      <span className="flex flex-col items-end leading-none">
        <span id={elapsedId} className="text-sm font-medium tabular-nums">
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
        <span className="text-[0.5625rem] op-max-md:text-xs uppercase tracking-wider opacity-80">
          {workTypeLabel}
        </span>
      </span>
      {active ? <LuPause className="size-4" /> : <LuPlay className="size-4" />}
    </button>
  );
}
