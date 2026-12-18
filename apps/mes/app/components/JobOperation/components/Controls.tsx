// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Hidden, ValidatedForm } from "@carbon/form";
import {
  cn,
  hasOpenDialog,
  isBareKeyForAnotherControl,
  TooltipProvider,
  useShortcutKeys
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef } from "react";
import { useFetcher } from "react-router";
import { MesHeaderTimer } from "#/components/MesHeader";
import type { OutOfOrderRefusal, productionEventType } from "#/services/models";
import { productionEventValidator } from "#/services/models";
import type {
  Job,
  OperationWithDetails,
  ProductionEvent
} from "#/services/types";
import { START_STOP_SHORTCUT } from "#/shortcuts";
import { path } from "#/utils/path";
import { useTimerGate } from "../hooks/useTimerGate";

export function Times({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <TooltipProvider>
      <div
        className={cn(
          "min-w-0 border-t bg-background/95 px-4 py-2.5 max-md:py-1.5 backdrop-blur supports-[backdrop-filter]:bg-background/60 lg:px-6",
          className
        )}
      >
        {children}
      </div>
    </TooltipProvider>
  );
}

const startStopFormId = "start-stop-form";
export function StartStopButton({
  className,
  job,
  operation,
  eventType,
  setupProductionEvent,
  laborProductionEvent,
  machineProductionEvent,
  isTrackedActivity,
  trackedEntityId,
  startDisabled = false,
  requirePauseReason = false,
  elapsedMs = 0,
  shortcut = true,
  ...props
}: ComponentProps<"button"> & {
  eventType: (typeof productionEventType)[number];
  job: Job;
  operation: OperationWithDetails;
  setupProductionEvent: ProductionEvent | undefined;
  laborProductionEvent: ProductionEvent | undefined;
  machineProductionEvent: ProductionEvent | undefined;
  isTrackedActivity: boolean;
  trackedEntityId: string | undefined;
  // Starting is refused (ability policy 'block'); a running timer can still
  // be paused.
  startDisabled?: boolean;
  /** Pause opens the pause reason dialog instead of submitting. */
  requirePauseReason?: boolean;
  /** The time shown on the header segment. */
  elapsedMs?: number;
  /** Space starts and pauses it: give it to one timer on the page. */
  shortcut?: boolean;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher<ProductionEvent | OutOfOrderRefusal>();
  // Names the timer the button runs: "Start Labor", not just "Start".
  const workTypeLabel = {
    Setup: t`Setup`,
    Labor: t`Labor`,
    Machine: t`Machine`
  }[eventType];

  // Space = Start/Pause, the most-pressed button in MES. Inert in inputs
  // (hook default), under any open dialog, and while focus is on another
  // control that acts on Space itself (a button, a switch, a role="button"
  // file name or thumbnail) — otherwise one press would both activate that
  // control and start/pause the timer. AssemblyView owns its own Space
  // handling on a separate route (assembly.$operationId) — the two never
  // co-mount. Ref-click so a disabled button stays a native no-op.
  const startStopRef = useRef<HTMLButtonElement>(null);
  useShortcutKeys({
    shortcut: START_STOP_SHORTCUT,
    action: (event) => {
      event.preventDefault();
      startStopRef.current?.click();
    },
    guard: (event) =>
      !hasOpenDialog() &&
      !isBareKeyForAnotherControl(event, startStopRef.current),
    disabled: !shortcut || fetcher.state !== "idle"
  });

  // Start and Pause are different elements (and both disable mid-submit), so
  // toggling drops keyboard focus to <body>. Remember that the button had
  // focus when it was pressed and put it back on its replacement once the
  // submission settles.
  const refocusAfterSubmitRef = useRef(false);
  const rememberFocus = (event: MouseEvent<HTMLButtonElement>) => {
    refocusAfterSubmitRef.current =
      document.activeElement === event.currentTarget;
  };
  useEffect(() => {
    if (fetcher.state !== "idle" || !refocusAfterSubmitRef.current) return;
    refocusAfterSubmitRef.current = false;
    startStopRef.current?.focus();
  }, [fetcher.state]);

  const isActive = useMemo(() => {
    if (fetcher.formData?.get("action") === "End") {
      return false;
    }
    if (eventType === "Setup") {
      return (
        (fetcher.formData?.get("action") === "Start" &&
          fetcher.formData.get("type") === "Setup") ||
        !!setupProductionEvent
      );
    }
    if (eventType === "Labor") {
      return (
        (fetcher.formData?.get("action") === "Start" &&
          fetcher.formData.get("type") === "Labor") ||
        !!laborProductionEvent
      );
    }
    return (
      (fetcher.formData?.get("action") === "Start" &&
        fetcher.formData.get("type") === "Machine") ||
      !!machineProductionEvent
    );
  }, [
    eventType,
    setupProductionEvent,
    laborProductionEvent,
    machineProductionEvent,
    fetcher.formData
  ]);

  const id = useMemo(() => {
    if (eventType === "Setup") {
      return setupProductionEvent?.id;
    }
    if (eventType === "Labor") {
      return laborProductionEvent?.id;
    }
    return machineProductionEvent?.id;
  }, [
    eventType,
    setupProductionEvent,
    laborProductionEvent,
    machineProductionEvent
  ]);

  // No `exclusive`: this view runs each work type's timer on its own.
  const fields = {
    id,
    ...(isTrackedActivity ? { trackedEntityId } : {}),
    jobOperationId: operation.id,
    action: isActive ? "End" : "Start",
    type: eventType,
    workCenterId: operation.workCenterId ?? undefined
  };
  const gate = useTimerGate({
    fetcher,
    fields,
    openEventId: id,
    requirePauseReason
  });

  // Start is what the end-to-end suite presses; a running timer has none.
  const testId = isActive ? undefined : getTestId("action", "operation.start");

  return (
    <>
      <ValidatedForm
        id={`${startStopFormId}-${eventType}`}
        className="flex shrink-0"
        action={path.to.productionEvent}
        method="post"
        validator={productionEventValidator}
        defaultValues={{
          id,
          jobOperationId: operation.id,
          action: isActive ? "End" : "Start",
          type: eventType,
          workCenterId: operation.workCenterId ?? undefined
        }}
        fetcher={fetcher}
      >
        {Object.entries(fields).map(([name, value]) => (
          <Hidden key={name} name={name} value={value} />
        ))}
        <MesHeaderTimer
          ref={startStopRef}
          type={isActive && gate.asksPauseReason ? "button" : "submit"}
          data-testid={testId}
          active={isActive}
          elapsedMs={elapsedMs}
          label={workTypeLabel}
          disabled={fetcher.state !== "idle" || (startDisabled && !isActive)}
          onClick={(event) => {
            rememberFocus(event);
            if (isActive) gate.onPress();
          }}
        />
      </ValidatedForm>
      {gate.dialogs}
    </>
  );
}
