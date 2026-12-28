// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { LuPlus, LuTriangleAlert, LuX } from "react-icons/lu";
import { useShallow } from "zustand/react/shallow";
import { Number as NumberField, TextArea } from "~/components/Form";
import { isWaitingId } from "~/modules/items/items.utils";
import {
  correctionTriggers,
  earlierOperations,
  likelyEarlierOperation,
  resultKey,
  returnSteps,
  stepNumber,
  stepResultsOf,
  uniqueCorrectionName
} from "./corrections";
import { text } from "./field-values";
import { Field, Section, TitleField, useRowForm } from "./InspectorForm";
import { RETURN_ICON } from "./return-icon";
import { useSelection } from "./selection";
import {
  useAddOperation,
  useChildren,
  useCorrectionNumber,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useRow,
  useTriggers
} from "./state/hooks";
import {
  type CorrectionValues,
  EMPTY_KEYS,
  groupKey,
  isGone,
  nextCorrectionOrder,
  operationLabel,
  type RowKey,
  rowValues,
  type StepResult
} from "./state/model";

type ReturnTo = CorrectionValues["returnTo"];

/** A step result in words: a List option as it is, "Failed", "Below 2.5". */
export function useResultText() {
  const { t } = useLingui();
  return (result: StepResult, step: Readonly<Record<string, unknown>>) => {
    if (result.measurementCondition === "Below Minimum") {
      const min = text(step.minValue);
      return min ? t`Below ${min}` : t`Below minimum`;
    }
    if (result.measurementCondition === "Above Maximum") {
      const max = text(step.maxValue);
      return max ? t`Above ${max}` : t`Above maximum`;
    }
    if (step.type === "Inspection") return t`Failed`;
    return result.listValue ?? "";
  };
}

/** Where a unit goes once the correction is done, in a few words: "Then re-inspect", "Back to Op 3 · Step 2". */
export function ReturnText({
  returnTo,
  target,
  step
}: {
  returnTo: unknown;
  target: RowKey | null;
  step: RowKey | null;
}) {
  const number = useOperationNumber(target);
  const at = useMethodEditor((s) => (step ? stepNumber(s.model, step) : null));
  if (returnTo === "Continue") return <Trans>Then continue</Trans>;
  if (returnTo === "Earlier Operation")
    return !number ? (
      <Trans>Back to an earlier operation</Trans>
    ) : at ? (
      <Trans>
        Back to Op {number} · Step {at}
      </Trans>
    ) : (
      <Trans>Back to Op {number}</Trans>
    );
  return at ? (
    <Trans>Then re-inspect from step {at}</Trans>
  ) : (
    <Trans>Then re-inspect</Trans>
  );
}

/**
 * A correction's own fields: its name, what it asks of the operator, where
 * the unit goes when it is done, how often a unit may run it, and the step
 * results that start it. Each is one undo step, saved with the method.
 */
export function CorrectionFields() {
  const { t } = useLingui();
  const { row, set, isDisabled } = useRowForm();
  const v = row.values as unknown as CorrectionValues;
  return (
    <>
      <TitleField
        name="name"
        label={t`Correction name`}
        placeholder={t`Untitled correction`}
      />
      <Section>
        <Field name="description" label={t`Description`}>
          <TextArea
            name="description"
            label={t`Description`}
            placeholder={t`What went wrong, and what the rework fixes`}
            onBlur={(e) => {
              const value = e.currentTarget.value.trim();
              if (value !== text(v.description))
                set({ description: value || null });
            }}
          />
        </Field>
      </Section>

      <ReturnToSection />
      <MaxAttemptsSection />
      <TriggeredBy correction={row.key} isDisabled={isDisabled} />
      <OwnRows correction={row.key} isDisabled={isDisabled} />
    </>
  );
}

/** Where the unit goes once the correction is done, and the operation and step it goes back to. */
function ReturnToSection() {
  const { t } = useLingui();
  const { row, set, isDisabled } = useRowForm();
  const store = useMethodEditorStore();
  const v = row.values as unknown as CorrectionValues;
  const target = v.targetOperation;
  const pick = (returnTo: ReturnTo) => {
    if (returnTo === v.returnTo) return;
    // Only a correction that goes back names an operation, and its step is in it.
    set(
      returnTo === "Earlier Operation"
        ? {
            returnTo,
            targetOperation:
              target ?? likelyEarlierOperation(store.getState().model, row.key),
            targetStep: null
          }
        : { returnTo, targetOperation: null, targetStep: null }
    );
  };
  return (
    <Section
      title={t`When it is done`}
      description={t`Where the unit goes after its last correction operation.`}
      grid={false}
    >
      <ToggleGroup
        type="single"
        size="sm"
        value={v.returnTo}
        disabled={isDisabled}
        onValueChange={(next) => next && pick(next as ReturnTo)}
        aria-label={t`When it is done`}
        // Wraps in a narrow pane rather than pushing "Continue" out of it.
        className="w-full flex-wrap justify-start"
      >
        <ToggleGroupItem
          value="Re-inspect"
          className="gap-1.5 whitespace-nowrap"
        >
          {RETURN_ICON["Re-inspect"]}
          <Trans>Re-inspect</Trans>
        </ToggleGroupItem>
        <ToggleGroupItem
          value="Earlier Operation"
          className="gap-1.5 whitespace-nowrap"
        >
          {RETURN_ICON["Earlier Operation"]}
          <Trans>Earlier operation</Trans>
        </ToggleGroupItem>
        <ToggleGroupItem value="Continue" className="gap-1.5 whitespace-nowrap">
          {RETURN_ICON.Continue}
          <Trans>Continue</Trans>
        </ToggleGroupItem>
      </ToggleGroup>
      <p className="text-xs text-muted-foreground text-pretty">
        {v.returnTo === "Re-inspect" ? (
          <Trans>
            The unit runs the operation that found the problem again, with every
            step blank, and is checked again.
          </Trans>
        ) : v.returnTo === "Continue" ? (
          <Trans>
            The unit goes on to the operation after the one that found the
            problem.
          </Trans>
        ) : (
          <Trans>
            The unit runs this operation and every one after it again, through
            the one that found the problem.
          </Trans>
        )}
      </p>
      {v.returnTo === "Earlier Operation" && <EarlierOperationSelect />}
      <ReturnStepSelect />
    </Section>
  );
}

/** The operation a correction goes back to, and why the one chosen cannot stay. */
function EarlierOperationSelect() {
  const { t } = useLingui();
  const { row, set, isDisabled } = useRowForm();
  const target = (row.values as unknown as CorrectionValues).targetOperation;
  const options = useMethodEditor(
    useShallow((s) => earlierOperations(s.model, row.key))
  );
  const targetGone = useMethodEditor((s) =>
    target ? !s.model.rows.has(target) || isGone(s.model, target) : false
  );
  const targetLate = !!target && !targetGone && !options.includes(target);
  return (
    <div className="flex flex-col gap-1">
      <Select
        value={target ?? ""}
        disabled={isDisabled}
        onValueChange={(next) =>
          set({
            targetOperation: (next || null) as RowKey | null,
            targetStep: null
          })
        }
      >
        <SelectTrigger
          aria-label={t`Operation to go back to`}
          className={cn(
            (!target || targetGone || targetLate) && "border-destructive"
          )}
        >
          <SelectValue placeholder={t`Choose the operation to go back to`} />
        </SelectTrigger>
        <SelectContent>
          {options.map((operation) => (
            <SelectItem key={operation} value={operation}>
              <OperationName operation={operation} />
            </SelectItem>
          ))}
          {targetLate && target && (
            <SelectItem value={target} disabled>
              <OperationName operation={target} />
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      {(!target || targetGone || targetLate) && (
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <LuTriangleAlert aria-hidden className="size-3.5 shrink-0" />
          {!target ? (
            <Trans>Choose the operation to go back to.</Trans>
          ) : targetGone ? (
            <Trans>That operation is deleted. Choose another.</Trans>
          ) : (
            <Trans>
              It must come before every operation whose result starts this
              correction.
            </Trans>
          )}
        </p>
      )}
    </div>
  );
}

/** The step the repeated operation starts at, and why the one chosen cannot stay. */
function ReturnStepSelect() {
  const { t } = useLingui();
  const { row, set, isDisabled } = useRowForm();
  const step = (row.values as unknown as CorrectionValues).targetStep;
  const options = useMethodEditor(
    useShallow((s) => returnSteps(s.model, row.key))
  );
  const gone = useMethodEditor(
    (s) => !!step && (!s.model.rows.has(step) || isGone(s.model, step))
  );
  const off = useMethodEditor(
    (s) => !!step && !gone && stepNumber(s.model, step) === null
  );
  // A deleted step is no step: the operation starts at its first.
  const chosen = gone ? null : step;
  const misplaced = !!chosen && !off && !options.includes(chosen);
  if (!chosen && options.length < 2) return null;
  const FIRST = "first";
  return (
    <div className="flex flex-col gap-1">
      <Select
        value={chosen ?? FIRST}
        disabled={isDisabled}
        onValueChange={(next) => {
          if (next)
            set({ targetStep: next === FIRST ? null : (next as RowKey) });
        }}
      >
        <SelectTrigger
          aria-label={t`Step to start at`}
          className={cn(misplaced && "border-destructive")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={FIRST}>
            <Trans>From the first step</Trans>
          </SelectItem>
          {options
            // The first step is the choice above, unless it was named itself.
            .filter((key, i) => i > 0 || key === chosen)
            .map((key) => (
              <SelectItem key={key} value={key}>
                <StepName step={key} />
              </SelectItem>
            ))}
          {chosen && !options.includes(chosen) && (
            <SelectItem value={chosen} disabled>
              <StepName step={chosen} />
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      {misplaced ? (
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <LuTriangleAlert aria-hidden className="size-3.5 shrink-0" />
          <Trans>
            The unit does not go back through this step. Choose another.
          </Trans>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground text-pretty">
          {off ? (
            <Trans>
              This step is off, so the operation starts at its first step.
            </Trans>
          ) : chosen ? (
            <Trans>
              This step and every step after it are done again. The steps before
              it are not repeated.
            </Trans>
          ) : (
            <Trans>Every step of the operation is done again.</Trans>
          )}
        </p>
      )}
    </div>
  );
}

function StepName({ step }: { step: RowKey }) {
  const row = useRow(step);
  const number = useMethodEditor((s) => stepNumber(s.model, step));
  const name = text(row?.values.name);
  return number ? (
    <Trans>
      Step {number} · {name}
    </Trans>
  ) : (
    name
  );
}

/** How many times one unit may run the correction. */
function MaxAttemptsSection() {
  const { t } = useLingui();
  const { row, set } = useRowForm();
  const v = row.values as unknown as CorrectionValues;
  return (
    <Section>
      <Field name="maxAttempts" label={t`Max per unit`}>
        <NumberField
          name="maxAttempts"
          label={t`Max per unit`}
          helperText={t`How many times one unit may run it. Empty: no limit.`}
          placeholder={t`No limit`}
          // Whole attempts: react-aria snaps a typed value to the step.
          step={1}
          // Controlled: the form's null default reads as 0 in the field, though the correction has no limit.
          value={typeof v.maxAttempts === "number" ? v.maxAttempts : Number.NaN}
          onChange={(value) =>
            set({
              maxAttempts:
                value === undefined ||
                value === null ||
                Number.isNaN(value) ||
                value < 1
                  ? null
                  : value
            })
          }
        />
      </Field>
    </Section>
  );
}

function OperationName({ operation }: { operation: RowKey }) {
  const row = useRow(operation);
  const number = useOperationNumber(operation);
  const name = text(row?.values.description);
  return name ? (
    <Trans>
      Op {number} · {name}
    </Trans>
  ) : (
    <Trans>Op {number}</Trans>
  );
}

/** The routing step results that start the correction, and adding another. */
function TriggeredBy({
  correction,
  isDisabled
}: {
  correction: RowKey;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { select } = useSelection();
  const resultText = useResultText();
  // Read on each render, not selected: a selector returning fresh objects
  // re-renders forever. The model is mutated in place; subscribing to
  // `version`, which moves with each change, renders this again.
  const model = useMethodEditor((s) => s.model);
  useMethodEditor((s) => s.version);
  const list = correctionTriggers(model, correction).map((t) => ({
    ...t,
    values: rowValues(model.rows.get(t.step)!, model.edits.get(t.step))
  }));
  return (
    <Section
      title={t`Started by`}
      description={t`The step results that send a unit through this correction.`}
      grid={false}
      action={<AddTrigger correction={correction} isDisabled={isDisabled} />}
    >
      {list.length === 0 ? (
        <p className="flex items-start gap-2 rounded-lg border border-dashed border-amber-500/40 bg-amber-500/5 px-3 py-2.5 text-sm text-muted-foreground text-pretty">
          <LuTriangleAlert
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-amber-600"
          />
          <Trans>
            No step result starts it yet. Map a List, Inspection or Measurement
            result to it here, or in that step.
          </Trans>
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {list.map(({ step, trigger, gone, values }) => (
            <li
              key={`${step}:${resultKey(trigger)}`}
              className="flex items-center gap-2 px-3 py-1.5 text-sm"
            >
              <button
                type="button"
                onClick={() => select([step])}
                // Wraps the result under the step in a narrow pane, so the name is never squeezed out.
                className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <StepPlace step={step} />
                <span className="min-w-0 max-w-full truncate">
                  {text(values.name)}
                </span>
                <span aria-hidden className="text-muted-foreground">
                  →
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-md border border-border px-1.5 text-xs font-medium",
                    gone && "line-through text-muted-foreground"
                  )}
                >
                  {resultText(trigger, values)}
                </span>
              </button>
              {gone && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  <Trans>Removed on save</Trans>
                </span>
              )}
              <IconButton
                className="shrink-0"
                aria-label={t`Stop this result starting the correction`}
                icon={<LuX />}
                variant="ghost"
                size="sm"
                isDisabled={isDisabled || isWaitingId(trigger.id)}
                onClick={() => store.getState().setTrigger(step, trigger, null)}
              />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** "Op 2 · Step 1": where a routing step is. */
function StepPlace({ step }: { step: RowKey }) {
  const operation = useMethodEditor((s) => s.model.parent.get(step) ?? null);
  const number = useOperationNumber(operation);
  const index = useMethodEditor((s) =>
    operation
      ? (
          s.model.children.get(groupKey(operation, "step")) ?? EMPTY_KEYS
        ).indexOf(step) + 1
      : 0
  );
  return (
    <span className="shrink-0 rounded border border-border px-1.5 font-mono text-[11px] text-muted-foreground">
      <Trans>
        Op {number} · {index}
      </Trans>
    </span>
  );
}

/** Every result of every routing step, by operation: one picked starts the correction. */
function AddTrigger({
  correction,
  isDisabled
}: {
  correction: RowKey;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const resultText = useResultText();
  // As in TriggeredBy: read on each render, rendered again by `version`.
  const m = useMethodEditor((s) => s.model);
  useMethodEditor((s) => s.version);
  const groups = (() => {
    const out: {
      step: RowKey;
      name: string;
      operation: string;
      values: Readonly<Record<string, unknown>>;
    }[] = [];
    for (const operation of m.children.get(groupKey(null, "operation")) ??
      EMPTY_KEYS) {
      if (isGone(m, operation)) continue;
      for (const step of m.children.get(groupKey(operation, "step")) ??
        EMPTY_KEYS) {
        const values = rowValues(m.rows.get(step)!, m.edits.get(step));
        if (stepResultsOf(values).length === 0) continue;
        out.push({
          step,
          name: text(values.name),
          operation: operationLabel(m, operation),
          values
        });
      }
    }
    return out;
  })();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="secondary"
          leftIcon={<LuPlus />}
          isDisabled={isDisabled || groups.length === 0}
        >
          <Trans>Add trigger</Trans>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-96 min-w-64 overflow-y-auto"
      >
        {groups.map(({ step, name, operation, values }, i) => (
          <DropdownMenuGroup key={step}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              <Trans>
                Op {operation} · {name}
              </Trans>
            </DropdownMenuLabel>
            <TriggerItems
              step={step}
              values={values}
              correction={correction}
              resultText={resultText}
              onPick={(result) =>
                store.getState().setTrigger(step, result, correction)
              }
            />
          </DropdownMenuGroup>
        ))}
        {groups.length === 0 && (
          <DropdownMenuItem disabled>
            {t`No List, Inspection or Measurement step`}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TriggerItems({
  step,
  values,
  correction,
  resultText,
  onPick
}: {
  step: RowKey;
  values: Readonly<Record<string, unknown>>;
  correction: RowKey;
  resultText: ReturnType<typeof useResultText>;
  onPick: (result: StepResult) => void;
}) {
  const triggers = useTriggers(step);
  return stepResultsOf(values).map((result) => {
    const mapped = triggers.find((t) => resultKey(t) === resultKey(result));
    return (
      <DropdownMenuItem
        key={resultKey(result)}
        disabled={mapped?.correction === correction}
        onClick={() => onPick(result)}
      >
        <span className="flex-1 truncate">{resultText(result, values)}</span>
        {mapped && <CorrectionChip correction={mapped.correction} />}
      </DropdownMenuItem>
    );
  });
}

/** "C2 · Rework": a correction by its number and name. */
export function CorrectionChip({ correction }: { correction: RowKey }) {
  const row = useRow(correction);
  const number = useCorrectionNumber(correction);
  const name = text(row?.values.name);
  return (
    <span className="ml-2 shrink-0 truncate text-xs text-muted-foreground">
      <Trans>
        C{number} · {name}
      </Trans>
    </span>
  );
}

/** The correction's own operations and parts are its rows in the list: a count, and adding one. */
function OwnRows({
  correction,
  isDisabled
}: {
  correction: RowKey;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const add = useAddOperation();
  const operations = useChildren(correction, "operation");
  const parts = useChildren(correction, "material");
  const { select } = useSelection();
  return (
    <Section
      title={t`Rework`}
      description={t`The correction's own operations, steps and parts, edited in the list like the routing's.`}
      grid={false}
      action={
        <Button
          variant="secondary"
          leftIcon={<LuPlus />}
          isDisabled={isDisabled}
          onClick={() => add?.({ parent: correction })}
        >
          <Trans>Add operation</Trans>
        </Button>
      }
    >
      {operations.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <Trans>No operations yet.</Trans>
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {operations.map((operation) => (
            <li key={operation}>
              <button
                type="button"
                onClick={() => select([operation])}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
              >
                <OperationName operation={operation} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {parts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          <Plural
            value={parts.length}
            one="# part on no operation"
            other="# parts on no operation"
          />
        </p>
      )}
    </Section>
  );
}

/**
 * A List, Inspection or Measurement step's results, each sent to a
 * correction or to none. "New correction…" makes one named for the step
 * and sends the result to it.
 */
export function StepResultMap({ step }: { step: RowKey }) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { row, isDisabled } = useRowForm();
  const resultText = useResultText();
  const triggers = useTriggers(step);
  const corrections = useChildren(null, "correction");
  const isRouting = useMethodEditor(
    (s) => s.root.type === "make" && s.model.rows.get(step)?.level === null
  );
  const results = stepResultsOf(row.values);
  if (!isRouting) return null;
  const NONE = "none";
  const NEW = "new";
  const onPick = (result: StepResult, value: string) => {
    // The select reports "" when the correction "New correction…" just made
    // joins its options: no choice of the user's, and it would clear that one.
    if (!value) return;
    const state = store.getState();
    if (value === NEW) {
      // Named for the step, not the result: other results may send to it too.
      const step = text(row.values.name);
      const name = uniqueCorrectionName(
        state.model,
        step ? t`${step} rework` : t`Rework`
      );
      state.createCorrectionFor(row.key, result, {
        name,
        description: null,
        returnTo: "Re-inspect",
        targetOperation: null,
        targetStep: null,
        maxAttempts: null,
        order: nextCorrectionOrder(state.model)
      });
      return;
    }
    state.setTrigger(
      row.key,
      result,
      value === NONE ? null : (value as RowKey)
    );
  };
  return (
    <Section
      title={t`When the result is…`}
      description={
        results.length === 0
          ? row.values.type === "Measurement"
            ? t`Set a lowest or highest allowed value to send an out-of-range result to a correction.`
            : t`Add options to send a result to a correction.`
          : t`Send a result to the correction the operator is asked to run.`
      }
      grid={false}
    >
      {results.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {results.map((result) => {
            const mapped = triggers.find(
              (t) => resultKey(t) === resultKey(result)
            );
            return (
              <li
                key={resultKey(result)}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)] items-center gap-3 px-3 py-1.5"
              >
                <span className="truncate text-sm font-medium">
                  {resultText(result, row.values)}
                </span>
                <Select
                  value={mapped?.correction ?? NONE}
                  // A trigger that waits has no id to change it by yet.
                  disabled={isDisabled || isWaitingId(mapped?.id)}
                  onValueChange={(value) => onPick(result, value)}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t`Correction for ${resultText(result, row.values)}`}
                    className={cn(!mapped && "text-muted-foreground")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t`No correction`}</SelectItem>
                    {corrections.map((correction) => (
                      <CorrectionOption
                        key={correction}
                        correction={correction}
                      />
                    ))}
                    <SelectSeparator />
                    <SelectItem value={NEW}>{t`New correction…`}</SelectItem>
                  </SelectContent>
                </Select>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function CorrectionOption({ correction }: { correction: RowKey }) {
  const gone = useMethodEditor((s) => isGone(s.model, correction));
  const row = useRow(correction);
  const number = useCorrectionNumber(correction);
  if (gone || !row) return null;
  const name = text(row.values.name);
  return (
    <SelectItem value={correction} disabled={isWaitingId(row.id)}>
      <Trans>
        C{number} · {name}
      </Trans>
    </SelectItem>
  );
}
