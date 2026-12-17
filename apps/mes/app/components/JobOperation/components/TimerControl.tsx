// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ClientOnly, cn } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef } from "react";
import { LuPause, LuPlay } from "react-icons/lu";
import { useFetcher } from "react-router";
import { useTimerGate } from "#/components/JobOperation/hooks/useTimerGate";
import { useUser } from "#/hooks";
import { useWorkTypeElapsed } from "#/hooks/useEventTotals";
import { formatClock, type TimedEvent } from "#/utils/eventTime";
import { path } from "#/utils/path";
import { presentFields, type WorkType } from "#/utils/startGates";
import { timerToggleColor } from "#/utils/timerColor";

/**
 * The assembly and inspection views' single-phase clock: the whole time display
 * is the Start/Pause trigger, and `exclusive` makes a Start end any other open
 * work type of this operator's.
 */
export function TimerControl({
  operationId,
  workCenterId,
  events,
  openEvent,
  workType,
  trackedEntityId,
  unitIndex,
  startDisabled = false,
  requirePauseReason = false,
  className
}: {
  operationId: string;
  workCenterId?: string;
  events: TimedEvent[];
  openEvent: { id: string; startTime: string } | null;
  workType: WorkType;
  trackedEntityId?: string;
  unitIndex?: number;
  // Starting is refused (ability policy Block); a running timer can still be
  // paused.
  startDisabled?: boolean;
  /** Pause opens the pause reason dialog instead of submitting. */
  requirePauseReason?: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher<unknown>();
  const fields = {
    jobOperationId: operationId,
    type: workType,
    exclusive: "true",
    action: openEvent ? "End" : "Start",
    workCenterId,
    id: openEvent?.id,
    trackedEntityId,
    unitIndex: typeof unitIndex === "number" ? String(unitIndex) : undefined
  };
  const gate = useTimerGate({
    fetcher,
    fields,
    openEventId: openEvent?.id,
    requirePauseReason
  });
  const user = useUser();
  const workTypeLabel = {
    Setup: t`Setup`,
    Labor: t`Labor`,
    Machine: t`Machine`
  }[workType];
  const elapsedId = useId();

  // Optimistic state: flip the moment Start/End is submitted, so the clock
  // stops the instant Pause is pressed rather than after the round trip.
  const pendingAction = fetcher.formData?.get("action");
  const active =
    pendingAction === "Start"
      ? true
      : pendingAction === "End"
        ? false
        : !!openEvent;

  // A disabled button drops focus to the page: when the press settles, put
  // focus back on the button the user pressed.
  const timerButtonRef = useRef<HTMLButtonElement>(null);
  const refocusTimer = useRef(false);
  const isTimerBusy = fetcher.state !== "idle";
  useEffect(() => {
    if (isTimerBusy || !refocusTimer.current) return;
    refocusTimer.current = false;
    if (!document.activeElement || document.activeElement === document.body) {
      timerButtonRef.current?.focus();
    }
  }, [isTimerBusy]);

  // Freeze the clock while a stop is in flight; otherwise tick live. The button shows this operator's own time.
  const elapsed = useWorkTypeElapsed({
    events,
    workType,
    openEvent,
    employeeId: user.id,
    frozen: pendingAction === "End"
  });

  return (
    <>
      <fetcher.Form
        method="post"
        action={path.to.productionEvent}
        className="h-full shrink-0"
      >
        {presentFields(fields).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <button
          ref={timerButtonRef}
          // Disabled while the press is in flight, so a second press can't post
          // again; the effect above gives focus back once it settles.
          disabled={isTimerBusy || (startDisabled && !openEvent)}
          onClick={() => {
            refocusTimer.current =
              document.activeElement === timerButtonRef.current;
            gate.onPress();
          }}
          type={gate.asksPauseReason ? "button" : "submit"}
          aria-label={
            active
              ? t`Pause ${workTypeLabel} timer`
              : t`Start ${workTypeLabel} timer`
          }
          // The elapsed time, which the label above replaces as the name.
          aria-describedby={elapsedId}
          className={cn(
            "flex h-full shrink-0 items-center gap-1 border-l border-border px-2 transition-colors active:scale-[0.98] md:gap-2 md:px-4 disabled:bg-muted disabled:text-muted-foreground",
            timerToggleColor(active),
            className
          )}
        >
          <span className="flex flex-col items-end leading-none">
            <span id={elapsedId} className="text-sm font-medium tabular-nums">
              {/* The clock moves between the server render and hydration, so the
                elapsed time is only rendered in the browser. */}
              <ClientOnly fallback={formatClock(0)}>
                {() => formatClock(elapsed)}
              </ClientOnly>
              {/* The running state, read with the elapsed time. */}
              <span className="sr-only">
                {active ? t`, running` : t`, not running`}
              </span>
            </span>
            <span className="text-[0.5625rem] max-md:text-xs uppercase tracking-wider opacity-80">
              {workTypeLabel}
            </span>
          </span>
          {active ? (
            <LuPause className="size-4" />
          ) : (
            <LuPlay className="size-4" />
          )}
        </button>
      </fetcher.Form>
      {gate.dialogs}
    </>
  );
}
