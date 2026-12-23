// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, cn, IconButton, useDisclosure } from "@carbon/react";
import { recordsResults } from "@carbon/utils/inspection-spec";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode, RefObject } from "react";
import { useEffect, useRef } from "react";
import {
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleCheck,
  LuTrash
} from "react-icons/lu";
import { hasStepDescription, stepHasMedia } from "../description";
import { measurementInRange } from "../measurement";
import type { InstructionStep } from "../types";
import { AssemblyKitPartRow } from "./assembly/AssemblyParts";
import { useInstructions } from "./context";
import { StepMedia } from "./StepMedia";
import { useMeasurementLimits } from "./useMeasurementLimits";

export type StepRowVariant = "compact" | "default";

export type StepRowProps = {
  step: InstructionStep;
  /** The step's 1-based position in the list, so its action buttons name it. */
  stepNumber?: number;
  /**
   * `compact`: icon actions, for a narrow steps column.
   * `default`: labelled actions.
   */
  variant?: StepRowVariant;
  className?: string;
  /** The recorded value, shown under the name. */
  children?: ReactNode;
  /** The first step not yet recorded: the one action the screen leads with. */
  isNext?: boolean;
  /**
   * From md, the step's media and action show in the focus pane
   * (`StepFocus`), not the row: the row is a one-line entry that selects it.
   * Phones keep them inline.
   */
  focusPane?: boolean;
  isSelected?: boolean;
  onSelect?: () => void;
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

/** Order and state in one mark: the number, or a check once done. */
function StepMark({
  number,
  done,
  isNext,
  className
}: {
  number?: number;
  done: boolean;
  isNext: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold tabular-nums",
        done
          ? "bg-emerald-600 text-white"
          : isNext
            ? "bg-foreground text-background"
            : "border border-border text-muted-foreground",
        className
      )}
    >
      {done ? <LuCheck className="size-4" /> : number}
    </span>
  );
}

/** "step 2: Torque bolts": names which step each action acts on. */
function useStepLabel(step: InstructionStep, stepNumber?: number) {
  const { t } = useLingui();
  return stepNumber === undefined
    ? step.name
    : t`step ${stepNumber}: ${step.name}`;
}

type StepActionProps = {
  step: InstructionStep;
  stepNumber?: number;
  compact: boolean;
  isNext: boolean;
};

/** A result step: its Results button, and the delete any operator may use. */
function ResultStepActions({ step, stepNumber, isNext }: StepActionProps) {
  const { t } = useLingui();
  const {
    state: { records, disabled },
    actions: { onRecord, onDelete }
  } = useInstructions();
  const stepLabel = useStepLabel(step, stepNumber);
  const record = records.get(step.id);
  const variant = isNext ? "primary" : "outline";
  return (
    <>
      <Button
        variant={record ? "ghost" : variant}
        size="lg"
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
          variant="ghost"
          size="lg"
          icon={<LuTrash />}
          // The results wrote this record, not one operator: any
          // operator here may clear it to fire the unit again.
          isDisabled={disabled}
          onClick={() => onDelete(step)}
        />
      )}
    </>
  );
}

/** Update a recorded step's value. A Task has none to update. */
function UpdateStepAction({
  step,
  stepNumber,
  compact,
  isDisabled
}: Omit<StepActionProps, "isNext"> & { isDisabled: boolean }) {
  const { t } = useLingui();
  const {
    state: { records },
    actions: { onRecord }
  } = useInstructions();
  const stepLabel = useStepLabel(step, stepNumber);
  if (step.type === "Task") return null;
  if (!compact) {
    return (
      <Button
        variant="ghost"
        size="lg"
        isDisabled={isDisabled}
        onClick={() => onRecord(step)}
        aria-label={t`Update ${stepLabel}`}
      >
        <Trans>Update</Trans>
      </Button>
    );
  }
  const numericValue = records.get(step.id)?.numericValue;
  const outOfRange =
    numericValue != null && !measurementInRange(numericValue, step);
  return (
    <IconButton
      aria-label={t`Update ${stepLabel}`}
      variant="ghost"
      size="lg"
      icon={<LuCircleCheck />}
      isDisabled={isDisabled}
      onClick={() => onRecord(step)}
      className={outOfRange ? "text-red-500" : "text-emerald-500"}
    />
  );
}

/** A recorded step: update and delete, for the operator who recorded it. */
function RecordedStepActions({
  step,
  stepNumber,
  compact
}: Omit<StepActionProps, "isNext">) {
  const { t } = useLingui();
  const {
    state: { records, userId, disabled },
    actions: { onDelete }
  } = useInstructions();
  const stepLabel = useStepLabel(step, stepNumber);
  const record = records.get(step.id);
  const notMine = disabled || !record || record.createdBy !== userId;
  return (
    <>
      <UpdateStepAction
        step={step}
        stepNumber={stepNumber}
        compact={compact}
        isDisabled={notMine}
      />
      <IconButton
        aria-label={t`Delete ${stepLabel}`}
        variant="ghost"
        size="lg"
        icon={<LuTrash />}
        isDisabled={notMine}
        onClick={() => onDelete(step)}
      />
    </>
  );
}

/** Complete an unrecorded Task step. */
function CompleteStepAction({
  step,
  stepNumber,
  compact,
  isNext
}: StepActionProps) {
  const { t } = useLingui();
  const {
    state: { disabled, pendingStepIds },
    actions: { onComplete }
  } = useInstructions();
  const stepLabel = useStepLabel(step, stepNumber);
  const pending = pendingStepIds?.has(step.id) ?? false;
  const variant = isNext ? "primary" : "outline";
  return compact ? (
    <IconButton
      data-step-action
      aria-label={t`Complete ${stepLabel}`}
      variant={variant}
      size="lg"
      icon={<LuCheck />}
      isLoading={pending}
      isDisabled={disabled || pending}
      onClick={() => onComplete(step)}
    />
  ) : (
    <Button
      variant={variant}
      size="lg"
      leftIcon={<LuCheck />}
      isLoading={pending}
      isDisabled={disabled || pending}
      onClick={() => onComplete(step)}
      data-step-action
      aria-label={t`Complete ${stepLabel}`}
    >
      <Trans>Complete</Trans>
    </Button>
  );
}

/** Record an unrecorded step's value. */
function RecordStepAction({
  step,
  stepNumber,
  compact,
  isNext
}: StepActionProps) {
  const { t } = useLingui();
  const {
    state: { disabled },
    actions: { onRecord }
  } = useInstructions();
  const stepLabel = useStepLabel(step, stepNumber);
  const variant = isNext ? "primary" : "outline";
  return compact ? (
    <IconButton
      data-step-action
      aria-label={t`Record ${stepLabel}`}
      variant={variant}
      size="lg"
      icon={<LuCircleCheck />}
      isDisabled={disabled}
      onClick={() => onRecord(step)}
    />
  ) : (
    <Button
      variant={variant}
      size="lg"
      isDisabled={disabled}
      onClick={() => onRecord(step)}
      data-step-action
      aria-label={t`Record ${stepLabel}`}
    >
      <Trans>Record</Trans>
    </Button>
  );
}

/** Record / Complete a step, or update and delete its record. */
function StepActions({
  step,
  stepNumber,
  compact = false,
  isNext = false
}: Partial<StepActionProps> & Pick<StepActionProps, "step">) {
  const {
    state: { records }
  } = useInstructions();
  const props = { step, stepNumber, compact, isNext };
  if (recordsResults(step.inspectionSpec)) {
    return <ResultStepActions {...props} />;
  }
  if (records.get(step.id)) {
    return (
      <RecordedStepActions
        step={step}
        stepNumber={stepNumber}
        compact={compact}
      />
    );
  }
  return step.type === "Task" ? (
    <CompleteStepAction {...props} />
  ) : (
    <RecordStepAction {...props} />
  );
}

/**
 * The kit parts a step uses, issued with their kit at its own operation:
 * read only, as the assembly screen lists them.
 */
function StepKitParts({
  stepId,
  className
}: {
  stepId: string;
  className?: string;
}) {
  const {
    meta: { kitParts }
  } = useInstructions();
  const parts = kitParts?.get(stepId);
  if (!parts?.length) return null;
  return (
    <div className={cn("mt-2 flex flex-col gap-1.5", className)}>
      <h4 className="text-[0.625rem] font-semibold uppercase tracking-wider text-muted-foreground">
        <Trans>From kit</Trans>
      </h4>
      {parts.map((part) => (
        <AssemblyKitPartRow
          key={part.key}
          name={part.name}
          readableId={part.readableId}
          quantity={part.quantity}
          kitReadableId={part.kitReadableId}
          kitOperationOrder={part.kitOperationOrder}
          units={part.units}
        />
      ))}
    </div>
  );
}

/** The step's name; a button when the row selects the focus pane's step. */
function StepName({
  name,
  done,
  onSelect
}: {
  name: string;
  done: boolean;
  onSelect?: () => void;
}) {
  const tone = done ? "text-muted-foreground" : "text-foreground";
  if (!onSelect) {
    return <span className={cn("text-sm font-medium", tone)}>{name}</span>;
  }
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn("text-left text-sm font-medium", tone)}
    >
      {name}
    </button>
  );
}

/** Shows or hides the step's description. */
function StepDescriptionToggle({
  isOpen,
  onToggle,
  className
}: {
  isOpen: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const { t } = useLingui();
  return (
    <IconButton
      aria-expanded={isOpen}
      aria-label={isOpen ? t`Hide description` : t`Show description`}
      variant="ghost"
      size="lg"
      className={className}
      icon={isOpen ? <LuChevronDown /> : <LuChevronRight />}
      onClick={onToggle}
    />
  );
}

function stepRowClassName({
  isNext,
  selects,
  isSelected,
  className
}: {
  isNext: boolean;
  selects: boolean;
  isSelected: boolean;
  className?: string;
}) {
  return cn(
    "border-b px-4 py-4 lg:px-5",
    isNext && "bg-primary/[0.04]",
    selects && "md:cursor-pointer md:hover:bg-muted/50",
    isSelected &&
      "md:bg-muted/60 md:shadow-[inset_3px_0_0_hsl(var(--foreground))]",
    className
  );
}

/**
 * Whether the row opens with its description shown, and whether it can fold.
 * Open while there is work to do; a done step folds to its result. In an
 * image-heavy list (focusPane) a step with pictures opens only when it is
 * next, so a phone is not a wall of them; text stays open.
 */
function useStepDescription(
  step: InstructionStep,
  recorded: boolean,
  focusPane: boolean,
  isNext: boolean
) {
  const hasDescription = hasStepDescription(step.description);
  const foldsMedia = focusPane && stepHasMedia(step);
  const disclosure = useDisclosure({
    defaultIsOpen: hasDescription && !recorded && (!foldsMedia || isNext)
  });
  return {
    hasDescription,
    canFold: hasDescription && (recorded || foldsMedia),
    isOpen: disclosure.isOpen,
    onToggle: disclosure.onToggle
  };
}

/** One step of the operator's checklist: its mark, name, limits, record action and reference material. */
export function StepRow({
  step,
  stepNumber,
  variant = "default",
  className,
  children,
  isNext = false,
  focusPane = false,
  isSelected = false,
  onSelect
}: StepRowProps) {
  const {
    state: { records, recordIndex, userId },
    meta: { resolveImageUrl, renderMentions, renderMention, renderResults }
  } = useInstructions();
  const limits = useMeasurementLimits(step);

  const record = records.get(step.id);
  const description = useStepDescription(step, !!record, focusPane, isNext);

  const rowRef = useRef<HTMLDivElement>(null);
  const recordedByMe = !!record && record.createdBy === userId;
  useAdvanceOnRecord(rowRef, recordedByMe, recordIndex);

  // From md the focus pane shows the step's media and action, not the row.
  const paneHidden = cn(focusPane && "md:hidden");

  return (
    // The step's name is the row's keyboard control: this click only widens
    // its pointer target, and a role here would nest the row's own buttons.
    // react-doctor-disable-next-line react-doctor/click-events-have-key-events, react-doctor/no-static-element-interactions
    <div
      ref={rowRef}
      data-recorded={!!record}
      aria-current={isSelected ? "step" : undefined}
      // The whole row selects, except its own controls.
      onClick={
        onSelect
          ? (e) => {
              if (!(e.target as HTMLElement).closest("button,a,input,form"))
                onSelect();
            }
          : undefined
      }
      className={stepRowClassName({
        isNext,
        selects: !!onSelect,
        isSelected,
        className
      })}
    >
      <div className="flex w-full flex-wrap items-start gap-3 @md:flex-nowrap">
        <StepMark
          number={stepNumber}
          done={!!record}
          isNext={isNext}
          className="mt-0.5 size-7 text-xs"
        />
        <div className="flex min-w-0 flex-1 basis-0 flex-col gap-0.5 pt-1">
          <StepName name={step.name} done={!!record} onSelect={onSelect} />
          {step.type === "Measurement" && (
            <span className="text-xs text-muted-foreground">{limits}</span>
          )}
          {/* What was recorded, under the step it answers. */}
          {recordsResults(step.inspectionSpec)
            ? renderResults?.(step)
            : children}
          <StepKitParts stepId={step.id} className={paneHidden} />
          <div className={paneHidden}>
            <StepMedia
              description={step.description}
              slides={step.slides}
              showDescription={description.isOpen && description.hasDescription}
              resolveImageUrl={resolveImageUrl}
              renderMentions={renderMentions}
              renderMention={renderMention}
            />
          </div>
        </div>
        {/* Beside the step when the list is wide; under it, full width, when
            it is narrow (a phone, or the side panel), so the text keeps the
            row. Keyed to the list's width (`@container`), not the screen's.
            A focus-pane row leaves its action to the pane from md. */}
        <div
          className={cn(
            "flex w-full shrink-0 items-center justify-end gap-1 pl-10 [&>button:first-child]:flex-1 @md:w-auto @md:pl-0 @md:[&>button:first-child]:flex-none",
            paneHidden
          )}
        >
          <StepActions
            step={step}
            stepNumber={stepNumber}
            compact={variant === "compact"}
            isNext={isNext}
          />
          {description.canFold && (
            <StepDescriptionToggle
              isOpen={description.isOpen}
              onToggle={description.onToggle}
              className={paneHidden}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * One step, large: its name, limits and result, its action, then its
 * description and images at full size. The main pane of an image-heavy
 * procedure.
 */
export function StepFocus({
  step,
  stepNumber,
  isNext = false,
  children
}: {
  step: InstructionStep;
  stepNumber?: number;
  isNext?: boolean;
  /** The recorded value, shown under the name. */
  children?: ReactNode;
}) {
  const {
    state: { records },
    meta: { resolveImageUrl, renderMentions, renderMention, renderResults }
  } = useInstructions();
  const limits = useMeasurementLimits(step);
  const record = records.get(step.id);
  return (
    <article className="flex flex-col gap-5">
      <div className="flex items-start gap-4">
        <StepMark
          number={stepNumber}
          done={!!record}
          isNext={isNext}
          className="mt-0.5 size-9 text-sm"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-xl font-semibold leading-snug">{step.name}</h2>
          {step.type === "Measurement" && (
            <span className="text-sm text-muted-foreground">{limits}</span>
          )}
          {recordsResults(step.inspectionSpec)
            ? renderResults?.(step)
            : children}
          <StepKitParts stepId={step.id} />
          {/* Under the title, so a long name keeps the width. */}
          <div className="mt-2 flex items-center gap-1 [&>button:first-child]:min-w-40">
            <StepActions step={step} stepNumber={stepNumber} isNext={isNext} />
          </div>
        </div>
      </div>
      <StepMedia
        description={step.description}
        slides={step.slides}
        showDescription={hasStepDescription(step.description)}
        resolveImageUrl={resolveImageUrl}
        renderMentions={renderMentions}
        renderMention={renderMention}
      />
    </article>
  );
}
