// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TimedEvent } from "@carbon/shop-floor";
import { ScreenHeaderTimer } from "@carbon/shop-floor/ui";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import { useTimerGate } from "#/components/JobOperation/hooks/useTimerGate";
import { useUser } from "#/hooks";
import { useWorkTypeElapsed } from "#/hooks/useEventTotals";
import { path } from "#/utils/path";
import { presentFields, type WorkType } from "#/utils/startGates";

/**
 * The assembly and inspection views' single-phase clock: the whole time display
 * is the Start/Pause trigger, and `exclusive` makes a Start end any other open
 * work type of this operator's. `ScreenHeaderTimer` draws it; this is the
 * form that posts the press.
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
  requirePauseReason = false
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
        <ScreenHeaderTimer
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
          label={workTypeLabel}
          active={active}
          elapsedMs={elapsed}
        />
      </fetcher.Form>
      {gate.dialogs}
    </>
  );
}
