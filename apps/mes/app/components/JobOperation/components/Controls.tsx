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
import {
  Dock,
  IconButtonWithTooltip,
  PauseButton,
  PlayButton
} from "@carbon/shop-floor/ui";
import { getTestId } from "@carbon/testing";
import { useLingui } from "@lingui/react/macro";
import { AnimatePresence, motion } from "motion/react";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LuEllipsisVertical, LuX } from "react-icons/lu";
import { useFetcher } from "react-router";
import { useMesBottomBar } from "#/components/MesBottomBar";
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

// The dock's buttons moved to `@carbon/shop-floor/ui`; the service and
// dispatch timers still take them from here.
export {
  IconButtonWithTooltip,
  PauseButton,
  PlayButton
} from "@carbon/shop-floor/ui";

/**
 * The operation's action panel (`Dock`), published as the MES bottom bar.
 * One mounted instance, laid out by CSS: a full-height dock column from lg
 * (collapsible to an icon rail), a pinned bottom action bar below it —
 * never rendered twice, since it owns the start/stop form and the modal
 * triggers.
 */
export function Controls({
  children,
  className,
  collapsed = false,
  onCollapsedChange
}: {
  children: ReactNode;
  className?: string;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}) {
  const bottomBarRef = useMesBottomBar();
  return (
    <Dock
      ref={bottomBarRef}
      data-mes-bottom-bar=""
      className={className}
      collapsed={collapsed}
      onCollapsedChange={onCollapsedChange}
    >
      {children}
    </Dock>
  );
}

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
    disabled: fetcher.state !== "idle"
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

  return (
    <>
      <ValidatedForm
        id={startStopFormId}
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
        {isActive ? (
          <PauseButton
            ref={startStopRef}
            workType={workTypeLabel}
            disabled={fetcher.state !== "idle"}
            type={gate.asksPauseReason ? "button" : "submit"}
            onClick={(event) => {
              rememberFocus(event);
              gate.onPress();
            }}
          />
        ) : (
          <PlayButton
            data-testid={getTestId("action", "operation.start")}
            ref={startStopRef}
            workType={workTypeLabel}
            disabled={startDisabled || fetcher.state !== "idle"}
            type="submit"
            onClick={rememberFocus}
          />
        )}
      </ValidatedForm>
      {gate.dialogs}
    </>
  );
}

export type FABItem = {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: "default" | "success" | "destructive";
};

export function FloatingActionMenu({ items }: { items: FABItem[] }) {
  const [isOpen, setIsOpen] = useState(false);

  const toggle = useCallback(() => setIsOpen((prev) => !prev), []);

  return (
    <div className="relative flex flex-col items-center">
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            className="flex flex-row lg:flex-col items-center gap-2 mb-2"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            {items.map((item) => (
              <div key={item.label}>
                <IconButtonWithTooltip
                  icon={item.icon}
                  tooltip={item.label}
                  disabled={item.disabled}
                  variant={item.variant}
                  onClick={() => {
                    item.onClick();
                    setIsOpen(false);
                  }}
                />
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      <button
        type="button"
        onClick={toggle}
        className={cn(
          "size-16 text-xl lg:text-lg lg:size-[8dvh] flex items-center justify-center rounded-full shadow-lg transition-[scale,background-color] duration-200 active:scale-[0.96]",
          isOpen
            ? "bg-muted-foreground text-background"
            : "bg-accent text-accent-foreground hover:bg-accent/80"
        )}
      >
        <span className="flex items-center justify-center">
          {isOpen ? (
            <LuX className="size-5" />
          ) : (
            <LuEllipsisVertical className="size-5" />
          )}
        </span>
      </button>
    </div>
  );
}
