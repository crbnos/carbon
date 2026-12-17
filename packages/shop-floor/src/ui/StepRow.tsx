// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  cn,
  HStack,
  IconButton,
  useDisclosure,
  VStack
} from "@carbon/react";
import { recordsResults } from "@carbon/utils/inspection-spec";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode, RefObject } from "react";
import { useEffect, useRef } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuCircleCheck,
  LuTrash
} from "react-icons/lu";
import { hasStepDescription } from "../description";
import { measurementInRange } from "../measurement";
import type { InstructionStep } from "../types";
import { useInstructions } from "./context";
import { ProcedureStepTypeIcon } from "./ProcedureStepTypeIcon";
import { StepMedia } from "./StepMedia";
import { useMeasurementLimits } from "./useMeasurementLimits";

export type StepRowVariant = "compact" | "default";

export type StepRowProps = {
  step: InstructionStep;
  /** The step's 1-based position in the list, so its action buttons name it. */
  stepNumber?: number;
  /**
   * `compact`: icon actions, for the narrow steps column of the Instructions tab.
   * `default`: labelled actions, with the recorded value (`children`) beside the name.
   */
  variant?: StepRowVariant;
  className?: string;
  /** The recorded value, shown between the name and the actions. */
  children?: ReactNode;
};

/**
 * The moment the operator records this step, brings the next unrecorded step
 * into view and focuses its action, so they never hunt for it. Only on a
 * change of this step's own record set (not a unit switch, nor another
 * operator's record arriving over realtime).
 */
function useAdvanceOnRecord(
  rowRef: RefObject<HTMLDivElement | null>,
  recordedByMe: boolean,
  recordIndex: number
) {
  const prev = useRef({ recordedByMe, recordIndex });
  useEffect(() => {
    const was = prev.current;
    prev.current = { recordedByMe, recordIndex };
    if (was.recordIndex !== recordIndex || was.recordedByMe || !recordedByMe)
      return;
    let next = rowRef.current?.nextElementSibling;
    while (next && next.getAttribute("data-recorded") === "true") {
      next = next.nextElementSibling;
    }
    if (!(next instanceof HTMLElement)) return;
    next.scrollIntoView({ behavior: "smooth", block: "center" });
    next
      .querySelector<HTMLElement>("[data-step-action]")
      ?.focus({ preventScroll: true });
  }, [recordedByMe, recordIndex, rowRef]);
}

/** One step of the operator's list: its name, limits, record action and reference material. */
export function StepRow({
  step,
  stepNumber,
  variant = "default",
  className,
  children
}: StepRowProps) {
  const { t } = useLingui();
  const {
    state: { records, recordIndex, userId, disabled, pendingStepIds },
    actions: { onRecord, onComplete, onDelete },
    meta: { resolveImageUrl, renderMentions, renderMention, renderResults }
  } = useInstructions();
  const { name, description, type } = step;
  const limits = useMeasurementLimits(step);
  // "step 2: Torque bolts" — names which step each action acts on.
  const stepLabel =
    stepNumber === undefined ? name : t`step ${stepNumber}: ${name}`;

  const hasDescription = hasStepDescription(description);
  const resultStep = recordsResults(step.inspectionSpec);
  const disclosure = useDisclosure({ defaultIsOpen: hasDescription });

  const record = records.get(step.id);
  const recordedByMe = !!record && record.createdBy === userId;
  const rowRef = useRef<HTMLDivElement>(null);
  useAdvanceOnRecord(rowRef, recordedByMe, recordIndex);

  const compact = variant === "compact";
  const pending = pendingStepIds?.has(step.id) ?? false;
  const outOfRange =
    record?.numericValue != null &&
    !measurementInRange(record.numericValue, step);

  const recordAction = compact ? (
    <IconButton
      data-step-action
      aria-label={t`Record ${stepLabel}`}
      variant="secondary"
      size="lg"
      icon={<LuCircleCheck />}
      isDisabled={disabled}
      onClick={() => onRecord(step)}
    />
  ) : (
    <Button
      variant="secondary"
      size="lg"
      rightIcon={<LuCircleCheck />}
      isDisabled={disabled}
      onClick={() => onRecord(step)}
      data-step-action
      aria-label={t`Record ${stepLabel}`}
    >
      <Trans>Record</Trans>
    </Button>
  );

  const completeAction = compact ? (
    <IconButton
      data-step-action
      aria-label={t`Record ${stepLabel}`}
      variant="secondary"
      size="lg"
      icon={<LuCircleCheck />}
      isLoading={pending}
      isDisabled={disabled || pending}
      onClick={() => onComplete(step)}
    />
  ) : (
    <Button
      variant="secondary"
      size="lg"
      rightIcon={<LuCircleCheck />}
      isLoading={pending}
      isDisabled={disabled || pending}
      onClick={() => onComplete(step)}
      data-step-action
      aria-label={t`Complete ${stepLabel}`}
    >
      <Trans>Complete</Trans>
    </Button>
  );

  return (
    <div
      ref={rowRef}
      data-recorded={!!record}
      className={cn("border-b hover:bg-muted/30 p-6", className)}
    >
      <div className="flex flex-1 justify-between items-center w-full gap-2">
        <HStack spacing={4} className="w-2/3">
          <HStack spacing={4} className="flex-1">
            <div className="bg-muted border rounded-full flex items-center justify-center p-2">
              <ProcedureStepTypeIcon type={type} />
            </div>
            <VStack spacing={0}>
              <HStack>
                <span className="text-foreground text-sm font-medium">
                  {name}
                </span>
              </HStack>
              {type === "Measurement" && (
                <span className="text-xs text-muted-foreground">{limits}</span>
              )}
            </VStack>
            {resultStep ? renderResults?.(step) : children}
          </HStack>
        </HStack>
        <div className="flex items-center justify-end gap-2">
          {resultStep ? (
            <>
              <Button
                variant="secondary"
                size="lg"
                rightIcon={<LuCircleCheck />}
                isDisabled={disabled}
                onClick={() => onRecord(step)}
                data-step-action={record ? undefined : true}
                aria-label={t`Results for ${stepLabel}`}
              >
                <Trans>Results</Trans>
              </Button>
              {record && (
                <IconButton
                  aria-label={t`Delete ${stepLabel}`}
                  variant="secondary"
                  size="lg"
                  icon={<LuTrash />}
                  // The results wrote this record, not one operator: any
                  // operator here may clear it to fire the unit again.
                  isDisabled={disabled}
                  onClick={() => onDelete(step)}
                />
              )}
            </>
          ) : record ? (
            <div className="flex items-center gap-2">
              {type !== "Task" &&
                (compact ? (
                  <IconButton
                    aria-label={t`Update ${stepLabel}`}
                    variant="secondary"
                    size="lg"
                    icon={<LuCircleCheck />}
                    isDisabled={disabled || !recordedByMe}
                    onClick={() => onRecord(step)}
                    className={outOfRange ? "text-red-500" : "text-emerald-500"}
                  />
                ) : (
                  <Button
                    variant="secondary"
                    size="lg"
                    rightIcon={<LuCircleCheck />}
                    isDisabled={disabled}
                    onClick={() => onRecord(step)}
                    aria-label={t`Update ${stepLabel}`}
                  >
                    <Trans>Update</Trans>
                  </Button>
                ))}
              <IconButton
                aria-label={t`Delete ${stepLabel}`}
                variant="secondary"
                size="lg"
                icon={<LuTrash />}
                isDisabled={disabled || !recordedByMe}
                onClick={() => onDelete(step)}
              />
            </div>
          ) : type === "Task" ? (
            completeAction
          ) : (
            recordAction
          )}
          {hasDescription && (
            <IconButton
              aria-expanded={disclosure.isOpen}
              aria-label={
                disclosure.isOpen ? t`Hide description` : t`Show description`
              }
              variant="ghost"
              size="lg"
              icon={disclosure.isOpen ? <LuChevronDown /> : <LuChevronRight />}
              onClick={disclosure.onToggle}
            />
          )}
        </div>
      </div>
      <StepMedia
        description={description}
        slides={step.slides}
        showDescription={disclosure.isOpen && hasDescription}
        resolveImageUrl={resolveImageUrl}
        renderMentions={renderMentions}
        renderMention={renderMention}
      />
    </div>
  );
}
