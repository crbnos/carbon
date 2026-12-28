// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Button,
  FormControl,
  FormLabel,
  Select as Picker,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useListFormatter } from "@react-aria/i18n";
import { type ReactNode, useMemo, useState } from "react";
import { LuExternalLink, LuHammer, LuPlus } from "react-icons/lu";
import { Link } from "react-router";
import {
  AssemblyInstruction,
  Boolean,
  InspectionDocument,
  Input,
  Location,
  Number,
  Procedure,
  Process,
  Select,
  StandardFactor,
  StorageUnit,
  SupplierProcess,
  Tags,
  UnitOfMeasure,
  WorkCenter
} from "~/components/Form";
import { useProcesses, useProcessTypes } from "~/components/Form/Process";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import { useWorkCenters } from "~/components/Form/WorkCenter";
import { useUser } from "~/hooks";
import {
  canWriteField,
  type MethodLabels,
  isKitByItem,
  partFieldsOf,
  workCenterRunsProcess
} from "~/modules/items/items.utils";
import type { getProceduresList } from "~/modules/production/production.service";
import {
  methodType,
  operationTypes,
  standardFactorType
} from "~/modules/shared/shared.models";
import { path } from "~/utils/path";
import { useAddRow } from "./AddRowPicker";
import { stepNumber } from "./corrections";
import { options, text } from "./field-values";
import {
  Field,
  RichTextField,
  Section,
  TitleField,
  useRowForm
} from "./InspectorForm";
import { MaterialDescriptionRule } from "./InspectorRules";
import { SequenceControl } from "./InspectorSequence";
import { PART_TYPES, TOOL_TYPES } from "./item-types";
import { ItemSearchButton } from "./ItemSearch";
import { buildMaterialsList, type MaterialRow } from "./materials-list";
import { useWorkCenterProcesses } from "./MethodWarnings";
import { useSelection } from "./selection";
import {
  useChildren,
  useLabels,
  useLevel,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useParent,
  useRow
} from "./state/hooks";
import {
  onlyWorkCenterFor,
  operationTypeFor,
  type RowKey
} from "./state/model";
import {
  isKitSource,
  useConsumptionLabel,
  useSourceLabel
} from "./useConsumptionLabel";

type Picked = { value: string; label: string | ReactNode } | null;
const id = (picked: Picked) => picked?.value ?? null;

/** Names a picked value in the store's labels, so the tree can show it. */
function useAddLabel() {
  const store = useMethodEditorStore();
  return (map: Exclude<keyof MethodLabels, "items">, picked: Picked) => {
    if (picked && typeof picked.label === "string")
      store.getState().addLabels({
        [map]: { [picked.value]: picked.label }
      } as Partial<MethodLabels>);
  };
}

const NO_TAGS: { name: string }[] = [];

export function OperationFields() {
  const { t } = useLingui();
  const { row, set, reload } = useRowForm();
  const addLabel = useAddLabel();
  const itemId = useMethodEditor((s) => s.head.root.itemId);
  const workCenters = useWorkCenterProcesses();
  // The pickers' options label with a ReactNode: the names come from their lists.
  const { options: workCenterNames } = useWorkCenters({});
  const processNames = useProcesses(text(row.values.processId) || null);
  const processTypes = useProcessTypes();
  const procedures = useLoaderQuery<
    Awaited<ReturnType<typeof getProceduresList>>
  >(path.to.api.procedures);
  const procedureNames = useMemo(
    () =>
      (procedures.data?.data ?? []).map((p) => ({
        value: p.id!,
        // The name alone, as the saved method's labels give it.
        label: p.name ?? ""
      })),
    [procedures.data]
  );
  const named = (
    list: readonly { value: string; label: string }[],
    picked: Picked
  ): Picked => {
    const value = id(picked);
    return (value && list.find((option) => option.value === value)) || null;
  };
  const tags = useLoaderQuery<{ data: { name: string }[] | null }>(
    path.to.api.tags("operation")
  );
  const v = row.values;
  const type = v.operationType;
  const outside = type === "Outside Processing";
  const processId = text(v.processId) || undefined;
  return (
    <>
      <div className="flex flex-col gap-2">
        <TitleField
          name="description"
          label={t`Operation name`}
          placeholder={t`Untitled operation`}
          rule={{ type: "text" }}
        />
        <SequenceControl operation={row.key} />
      </div>

      <Section>
        <Field
          name="processId"
          label={t`Process`}
          rule={{
            type: "text",
            helperText: t`the unique identifier for the process. you can get this from the URL when editing a process`
          }}
        >
          <Process
            name="processId"
            label={t`Process`}
            onChange={(picked) => {
              const process = named(processNames, picked);
              addLabel("processes", process);
              // A new operation takes the process's name until it has its own.
              const name =
                !v.description && typeof process?.label === "string"
                  ? process.label
                  : null;
              const processId = id(picked);
              // The operation takes the new process's type, as a new one does.
              const operationType =
                operationTypeFor(processId, processTypes) ?? type;
              const changeType = operationType !== type;
              const workCenterId = text(v.workCenterId) || null;
              // A work center that does not run the new process goes in the
              // same change: the picker would show it empty, yet it would save.
              const clearWorkCenter = !workCenterRunsProcess(
                workCenterId,
                processId,
                (wc) => workCenters.get(wc)
              );
              // With none left, the one work center that runs it is the choice.
              const suggested =
                operationType !== "Outside Processing" &&
                (!workCenterId || clearWorkCenter)
                  ? onlyWorkCenterFor(processId, workCenters)
                  : null;
              if (suggested)
                addLabel(
                  "workCenters",
                  named(workCenterNames, { value: suggested, label: "" })
                );
              const changeWorkCenter = clearWorkCenter || suggested !== null;
              set({
                processId,
                ...(name !== null && { description: name }),
                ...(changeType && { operationType }),
                ...(changeWorkCenter && { workCenterId: suggested })
              });
              if (name !== null || changeType || changeWorkCenter) reload();
            }}
          />
        </Field>
        {!outside && (
          <Field
            name="workCenterId"
            label={t`Work center`}
            rule={{
              type: "text",
              helperText: t`the unique identifier for the work center. you can get this from the URL when editing a work center`
            }}
          >
            <WorkCenter
              name="workCenterId"
              label={t`Work center`}
              processId={processId}
              onChange={(picked) => {
                addLabel("workCenters", named(workCenterNames, picked));
                set({ workCenterId: id(picked) });
              }}
            />
          </Field>
        )}
        <Field
          name="operationType"
          label={t`Operation type`}
          rule={{ type: "enum", listOptions: operationTypes }}
        >
          <Select
            name="operationType"
            label={t`Type`}
            options={options(operationTypes)}
            onChange={(picked) => set({ operationType: id(picked) })}
          />
        </Field>
        {type === "Process" && (
          <Field
            name="procedureId"
            label={t`Procedure`}
            rule={{
              type: "text",
              helperText: t`the unique identifier for the procedure. you can get this from the URL when editing a procedure`
            }}
          >
            <Procedure
              name="procedureId"
              label={t`Procedure`}
              processId={processId}
              onChange={(picked) => {
                addLabel("procedures", named(procedureNames, picked));
                set({ procedureId: id(picked) });
              }}
            />
          </Field>
        )}
        {type === "Assembly" && (
          <Field name="assemblyInstructionId" label={t`Assembly instruction`}>
            <AssemblyInstruction
              name="assemblyInstructionId"
              label={t`Instruction`}
              itemId={itemId}
              onChange={(picked) => set({ assemblyInstructionId: id(picked) })}
            />
          </Field>
        )}
        {type === "Inspection" && (
          <Field name="inspectionDocumentId" label={t`Inspection plan`}>
            <InspectionDocument
              name="inspectionDocumentId"
              label={t`Inspection plan`}
              itemId={itemId}
              onChange={(picked) => set({ inspectionDocumentId: id(picked) })}
            />
          </Field>
        )}
        <Field name="tags" label={t`Tags`}>
          <Tags
            name="tags"
            label={t`Tags`}
            table="operation"
            availableTags={tags.data?.data ?? NO_TAGS}
            onChange={(value) => set({ tags: value })}
          />
        </Field>
      </Section>

      {outside ? (
        <Section
          title={t`Outside processing`}
          description={t`A supplier does this operation. Cost and lead time come from the supplier.`}
        >
          <Field name="operationSupplierProcessId" label={t`Supplier`}>
            <SupplierProcess
              name="operationSupplierProcessId"
              label={t`Supplier`}
              processId={processId}
              onChange={(picked) => {
                addLabel("supplierProcesses", picked);
                set({ operationSupplierProcessId: id(picked) });
              }}
            />
          </Field>
          <Field name="operationUnitCost" label={t`Unit cost`}>
            <Number
              name="operationUnitCost"
              label={t`Unit cost`}
              minValue={0}
              onChange={(value) => set({ operationUnitCost: value })}
            />
          </Field>
          <Field name="operationMinimumCost" label={t`Minimum cost`}>
            <Number
              name="operationMinimumCost"
              label={t`Minimum cost`}
              minValue={0}
              onChange={(value) => set({ operationMinimumCost: value })}
            />
          </Field>
          <Field name="operationLeadTime" label={t`Lead time`}>
            <Number
              name="operationLeadTime"
              label={t`Lead time (days)`}
              minValue={0}
              onChange={(value) => set({ operationLeadTime: value })}
            />
          </Field>
        </Section>
      ) : (
        <TimeFields />
      )}

      {!outside && !v.procedureId && (
        <Section title={t`Work instruction`} grid={false}>
          <RichTextField
            name="workInstruction"
            label={t`Work instruction`}
            placeholder={t`What the operator does, step by step. Type @ to name a tool or part.`}
          />
        </Section>
      )}

      <OperationSteps operation={row.key} />
      <OperationParts operation={row.key} />
      <OperationTools operation={row.key} />
    </>
  );
}

const TOTAL_UNITS: readonly string[] = ["Total Hours", "Total Minutes"];

/**
 * The units a time row offers: setup only totals (once per job), labor and
 * machine only rates per unit. A unit the row already holds outside its
 * list keeps the whole list, so the value still shows.
 */
function unitHint(
  unit: "setupUnit" | "laborUnit" | "machineUnit",
  value: unknown
): "Fixed" | "Per Unit" | undefined {
  const fixed = unit === "setupUnit";
  if (
    typeof value === "string" &&
    value &&
    TOTAL_UNITS.includes(value) !== fixed
  )
    return undefined;
  return fixed ? "Fixed" : "Per Unit";
}

/**
 * Setup, labor and machine time as one small table: each row a time and the
 * unit it is counted in. Setup is once per job; the others per the unit.
 */
function TimeFields() {
  const { t } = useLingui();
  const { row, set } = useRowForm();
  const rows = [
    ["setupTime", "setupUnit", t`Setup`, t`Setup unit`],
    ["laborTime", "laborUnit", t`Labor`, t`Labor unit`],
    ["machineTime", "machineUnit", t`Machine`, t`Machine unit`]
  ] as const;
  return (
    <Section
      title={t`Time`}
      description={t`Setup is once per job. Labor and machine time are per the unit beside them.`}
      grid={false}
    >
      <div
        role="group"
        aria-label={t`Time`}
        // The row names the time; each control keeps its own label for screen readers.
        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-x-2 [&_label]:sr-only gap-y-2 @md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1.4fr)] @md:gap-x-3"
      >
        {rows.map(([time, unit, timeLabel, unitLabel]) => (
          <div key={time} className="contents">
            <span className="col-span-2 self-center text-xs font-medium text-muted-foreground @md:col-span-1">
              {timeLabel}
            </span>
            <Field
              name={time}
              label={timeLabel}
              rule={{ type: "numeric" }}
              ruleInline
            >
              <Number
                name={time}
                label={timeLabel}
                minValue={0}
                onChange={(value) => set({ [time]: value })}
              />
            </Field>
            <Field
              name={unit}
              label={unitLabel}
              rule={{ type: "enum", listOptions: standardFactorType }}
              ruleInline
            >
              <StandardFactor
                name={unit}
                label={unitLabel}
                hint={unitHint(unit, row.values[unit])}
                onChange={(picked) => set({ [unit]: id(picked) })}
              />
            </Field>
          </div>
        ))}
      </div>
    </Section>
  );
}

/** The operation's steps as a compact list; a click selects one. */
function OperationSteps({ operation }: { operation: RowKey }) {
  const { t } = useLingui();
  const { isDisabled } = useRowForm();
  const steps = useChildren(operation, "step");
  const store = useMethodEditorStore();
  const { select } = useSelection();
  return (
    <Section
      title={
        <>
          <Trans>Steps</Trans>
          {steps.length > 0 && (
            <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
              {steps.length}
            </span>
          )}
        </>
      }
      action={
        <Button
          variant="ghost"
          size="sm"
          leftIcon={<LuPlus />}
          isDisabled={isDisabled}
          onClick={() => {
            const key = store.getState().create({
              entity: "step",
              parent: operation,
              fields: { name: t`New step`, type: "Task" }
            });
            if (key) select([key]);
          }}
        >
          <Trans>Add step</Trans>
        </Button>
      }
      grid={false}
    >
      {steps.length > 0 ? (
        <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {steps.map((step) => (
            <StepItem key={step} step={step} onSelect={() => select([step])} />
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>No steps yet. Steps are what the operator checks off.</Trans>
        </p>
      )}
    </Section>
  );
}

function StepItem({ step, onSelect }: { step: RowKey; onSelect: () => void }) {
  const row = useRow(step);
  const number = useMethodEditor((s) => stepNumber(s.model, step));
  if (!row) return null;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
      >
        <span className="grid size-5 shrink-0 place-items-center rounded-full border border-border font-mono text-[11px] text-muted-foreground tabular-nums">
          {number ?? "–"}
        </span>
        <span className="min-w-0 flex-1 truncate">{text(row.values.name)}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {text(row.values.type)}
        </span>
      </button>
    </li>
  );
}

/** The operation's parts as a compact list; a click selects one. */
function OperationParts({ operation }: { operation: RowKey }) {
  const { t } = useLingui();
  const { isDisabled } = useRowForm();
  const parts = useChildren(operation, "material");
  const addRow = useAddRow();
  return (
    <ChildList
      title={t`Parts`}
      rows={parts}
      itemField="itemId"
      empty={t`No parts yet. A part here is consumed at this operation.`}
      action={
        <Button
          variant="ghost"
          size="sm"
          leftIcon={<LuPlus />}
          isDisabled={isDisabled}
          onClick={() => addRow({ entity: "material", parent: operation })}
        >
          <Trans>Add part</Trans>
        </Button>
      }
    />
  );
}

/** The operation's tools as a compact list; a click selects one. */
function OperationTools({ operation }: { operation: RowKey }) {
  const { t } = useLingui();
  const { isDisabled } = useRowForm();
  const tools = useChildren(operation, "tool");
  const addRow = useAddRow();
  return (
    <ChildList
      title={t`Tools`}
      rows={tools}
      itemField="toolId"
      empty={t`No tools yet. A tool linked to no step shows on every step.`}
      action={
        <Button
          variant="ghost"
          size="sm"
          leftIcon={<LuHammer />}
          isDisabled={isDisabled}
          onClick={() => addRow({ entity: "tool", parent: operation })}
        >
          <Trans>Add tool</Trans>
        </Button>
      }
    />
  );
}

function ChildList({
  title,
  rows,
  itemField,
  empty,
  action
}: {
  title: string;
  rows: readonly RowKey[];
  itemField: "itemId" | "toolId";
  empty: string;
  action: ReactNode;
}) {
  const { select } = useSelection();
  return (
    <Section
      title={
        <>
          {title}
          {rows.length > 0 && (
            <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
              {rows.length}
            </span>
          )}
        </>
      }
      action={action}
      grid={false}
    >
      {rows.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {rows.map((key) => (
            <ChildItem
              key={key}
              rowKey={key}
              itemField={itemField}
              onSelect={() => select([key])}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{empty}</p>
      )}
    </Section>
  );
}

function ChildItem({
  rowKey,
  itemField,
  onSelect
}: {
  rowKey: RowKey;
  itemField: "itemId" | "toolId";
  onSelect: () => void;
}) {
  const row = useRow(rowKey);
  const item = useLabels().items[text(row?.values[itemField])];
  if (!row) return null;
  const description = text(row.values.description);
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
      >
        <span className="min-w-0 flex-1 truncate">
          {item?.readableIdWithRevision ?? (description || "…")}
          <span className="ml-2 text-muted-foreground">
            {description || item?.name}
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          ×{text(row.values.quantity ?? 1)}
        </span>
      </button>
    </li>
  );
}

export function PartFields() {
  const { t } = useLingui();
  const { row, set, reload, isDisabled } = useRowForm();
  const rootType = useMethodEditor((s) => s.root.type);
  // A method never uses the item it makes.
  const rootItemId = useMethodEditor((s) => s.head.root.itemId);
  const rootItemIds = useMemo(() => [rootItemId], [rootItemId]);
  const { defaults } = useUser();
  // Pull From and the Source fact show the bin of the same location.
  const [locationId, setLocationId] = useState(
    defaults.locationId ?? undefined
  );
  const unitOfMeasures = useUnitOfMeasure();
  const units = useMemo(
    () => unitOfMeasures.map((unit) => unit.value),
    [unitOfMeasures]
  );
  const material = useMaterialRow(row.key);
  const made = row.values.methodType === "Make to Order";
  const item = useLabels().items[text(row.values.itemId)];
  const kitByItem = isKitByItem(item, row.values.methodType);
  return (
    <>
      {material && (
        <ConsumptionFacts material={material} locationId={locationId} />
      )}
      <Section>
        <Field
          name="itemId"
          label={t`Item`}
          rule={{
            type: "text",
            helperText: t`the unique item identifier of the item (not the part number). you can get the item id from the key icon in the properties panel.`
          }}
        >
          <ItemSearchButton
            value={(row.values.itemId as string | null) ?? null}
            label={t`Item`}
            types={PART_TYPES}
            excludeIds={rootItemIds}
            isDisabled={isDisabled}
            onPick={(item) => {
              // A new item brings its type, name and unit, in one undoable
              // change, and makes the line a kit when the part is flagged one.
              set({
                ...partFieldsOf(item, rootType),
                ...(isKitByItem(item, row.values.methodType) && { kit: true })
              });
              reload();
            }}
          />
        </Field>
        <Field
          name="quantity"
          label={t`Quantity per parent`}
          rule={{ type: "numeric" }}
        >
          <Number
            name="quantity"
            label={t`Quantity per parent`}
            minValue={0}
            onChange={(value) => set({ quantity: value })}
          />
        </Field>
        <Field
          name="unitOfMeasureCode"
          label={t`Unit of measure`}
          rule={{ type: "enum", listOptions: units }}
        >
          <UnitOfMeasure
            name="unitOfMeasureCode"
            label={t`Unit of measure`}
            onChange={(picked) => set({ unitOfMeasureCode: id(picked) })}
          />
        </Field>
        <Field
          name="methodType"
          label={t`Source`}
          rule={{ type: "enum", listOptions: methodType }}
        >
          <Select
            name="methodType"
            label={t`Source`}
            options={options(methodType)}
            onChange={(picked) => {
              const methodType = id(picked);
              const kit = isKitByItem(item, methodType) && !row.values.kit;
              set({ methodType, ...(kit && { kit: true }) });
              if (kit) reload();
            }}
          />
        </Field>
        {made && (
          <Field name="kit" label={t`Kit`}>
            <Boolean
              name="kit"
              label={t`Kit`}
              // The part's Loose Kit flag decides: the line asks only for a part with no flag.
              isDisabled={kitByItem && !!row.values.kit}
              helperText={
                kitByItem
                  ? t`This part is a loose kit, so its parts are issued into this job and used at this method's steps.`
                  : t`Issue its parts into this job and use them at this method's steps, instead of building it as a sub-assembly.`
              }
              onChange={(value) => set({ kit: value })}
            />
          </Field>
        )}
        {made && !!row.values.kit && !row.id && (
          // A kit's parts are read from its saved line's method.
          <p className="text-xs text-muted-foreground text-pretty">
            <Trans>
              Its parts show, and can be placed at steps, once this line is
              saved.
            </Trans>
          </p>
        )}
        {made && (
          <OwnMethod
            childMethodId={material?.childMethodId ?? null}
            kit={!!row.values.kit}
          />
        )}
        <PartOperation />
        {canWriteField(rootType, "material", "storageUnitIds") && (
          <PullFrom locationId={locationId} onLocationChange={setLocationId} />
        )}
        <MaterialDescriptionRule row={row} />
      </Section>
    </>
  );
}

/**
 * A made part's or kit's own method, opened in the editor in a new tab, so
 * what it holds is defined without leaving this one. A new line links its
 * method when it is saved.
 */
function OwnMethod({
  childMethodId,
  kit
}: {
  childMethodId: string | null;
  kit: boolean;
}) {
  const rootType = useMethodEditor((s) => s.root.type);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <FormControl>
        <FormLabel>
          <Trans>Method</Trans>
        </FormLabel>
        {childMethodId ? (
          <div>
            <Button
              asChild
              variant="secondary"
              size="sm"
              rightIcon={<LuExternalLink />}
            >
              <Link
                to={path.to.method(rootType, childMethodId)}
                target="_blank"
                rel="noreferrer"
              >
                {kit ? (
                  <Trans>Open the kit's method</Trans>
                ) : (
                  <Trans>Open its method</Trans>
                )}
              </Link>
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            <Trans>Its method can be opened once this line is saved.</Trans>
          </p>
        )}
      </FormControl>
    </div>
  );
}

const NO_OPERATION = "none";

/** The operation that consumes the part: a change moves the line there. */
function PartOperation() {
  const { t } = useLingui();
  const { row, isDisabled } = useRowForm();
  const store = useMethodEditorStore();
  const parent = useParent(row.key);
  // A part moves on its own level: the routing's operations or its correction's.
  const level = useLevel(row.key);
  const operations = useChildren(level, "operation");
  const value =
    parent === null || parent === level ? NO_OPERATION : (parent as string);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <FormControl isDisabled={isDisabled}>
        <FormLabel>
          <Trans>Operation</Trans>
        </FormLabel>
        <Picker
          value={value}
          disabled={isDisabled}
          onValueChange={(to) =>
            store.getState().move([row.key], {
              to: to === NO_OPERATION ? null : (to as RowKey)
            })
          }
        >
          <SelectTrigger aria-label={t`Operation`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {operations.map((operation) => (
              <SelectItem key={operation} value={operation}>
                <OperationOption operation={operation} />
              </SelectItem>
            ))}
            <SelectItem value={NO_OPERATION}>
              <Trans>No operation</Trans>
            </SelectItem>
          </SelectContent>
        </Picker>
      </FormControl>
    </div>
  );
}

function OperationOption({ operation }: { operation: RowKey }) {
  const row = useRow(operation);
  const number = useOperationNumber(operation);
  const description = text(row?.values.description);
  return (
    <Trans>
      Op {number} · {description}
    </Trans>
  );
}

/**
 * The selected part line as the Matrix tab lists it: the same derivation,
 * so the panel and the tab agree. Null until the line is in the list.
 */
function useMaterialRow(key: RowKey): MaterialRow | null {
  const model = useMethodEditor((s) => s.model);
  // The model changes in place: `version` reads it again when it does.
  const version = useMethodEditor((s) => s.version);
  const kitContents = useMethodEditor((s) => s.head.kitContents);
  const childMethods = useMethodEditor((s) => s.head.childMethods);
  // The store's labels, not the head's: they hold items picked since the load.
  const labels = useLabels();
  return useMemo(() => {
    for (const group of buildMaterialsList(model, {
      kitContents,
      labels,
      childMethods
    }))
      for (const material of group.rows)
        if (material.key === key) return material;
    return null;
    // oxlint-disable-next-line react/exhaustive-deps -- version marks an in-place change of model
  }, [model, version, kitContents, labels, childMethods, key]);
}

/**
 * A make method line's bin at the Pull From location, as a list for
 * `useSourceLabel`; undefined for a quote or job line, which names one bin.
 */
function usePullFromBins(locationId: string | undefined): string[] | undefined {
  const { row } = useRowForm();
  const bins = row.values.storageUnitIds;
  if (!bins || typeof bins !== "object" || Array.isArray(bins))
    return undefined;
  const binId = locationId
    ? (bins as Record<string, string>)[locationId]
    : undefined;
  return binId ? [binId] : [];
}

/**
 * How the line is supplied, tracked and consumed, derived by
 * `materialConsumption`: read-only, as the floor will do it.
 */
function ConsumptionFacts({
  material,
  locationId
}: {
  material: MaterialRow;
  locationId: string | undefined;
}) {
  const { t } = useLingui();
  const consumptionLabel = useConsumptionLabel();
  const { row } = useRowForm();
  const labels = useLabels();
  const op = useOperationNumber(material.consumption.at?.operationId ?? null);
  const bins = usePullFromBins(locationId);
  const sourceLabel = useSourceLabel();
  const { source, tracking, consumption, at } = material.consumption;
  const looseKit = labels.items[material.itemId]?.looseKit ?? false;

  const sourceText = sourceLabel(source, bins);

  const trackingText = {
    Serial: t`Serial`,
    Batch: t`Batch`,
    "Non-Inventory": t`Non-Inventory`,
    Inventory: t`None`
  }[tracking];

  const consumedText = consumptionLabel(
    consumption.type,
    op,
    isKitSource(source)
  );

  return (
    <Section grid={false}>
      <dl className="flex flex-col gap-3 text-sm">
        <Fact label={t`Source`}>{sourceText}</Fact>
        <Fact label={t`Tracking`}>{trackingText}</Fact>
        <Fact label={t`Consumed`}>
          <span>
            {consumedText}
            {at?.byDefault && (
              <span className="text-muted-foreground">
                {" "}
                <Trans>(first operation, none set)</Trans>
              </span>
            )}
          </span>
          <p className="text-xs text-muted-foreground text-pretty">
            <ConsumptionSentence
              material={material}
              op={op}
              itemType={text(row.values.itemType)}
            />
          </p>
        </Fact>
      </dl>
      {looseKit && (
        <p className="text-xs text-muted-foreground">
          <Trans>Loose kit: a tote of parts</Trans>
        </p>
      )}
    </Section>
  );
}

/** A read-only property row, laid out as the form's property rows are. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 @md:grid @md:grid-cols-[8rem_minmax(0,1fr)] @md:gap-x-3">
      <dt className="text-xs font-medium text-muted-foreground @md:pt-0.5">
        {label}
      </dt>
      <dd className="flex min-w-0 flex-col gap-1">{children}</dd>
    </div>
  );
}

/** What the floor does with the line, in the words of the method materials spec. */
function ConsumptionSentence({
  material,
  op,
  itemType
}: {
  material: MaterialRow;
  /** The consuming operation's label; "" when the method has no operation. */
  op: string;
  itemType: string;
}) {
  const listFormatter = useListFormatter({ type: "conjunction" });
  const { consumption, tracking } = material.consumption;
  switch (consumption.type) {
    case "scan":
      if (!op) return <NoOperationSentence />;
      return tracking === "Serial" ? (
        <Trans>
          The operator scans the serial at Op {op}. Op {op} records no output
          until then.
        </Trans>
      ) : (
        <Trans>
          The operator scans the lot at Op {op}. Op {op} records no output until
          then.
        </Trans>
      );
    case "backflush": {
      if (!op) return <NoOperationSentence />;
      // A hidden step is not recorded, so it draws nothing.
      const numbers = material.steps.flatMap((use) =>
        use.number === null ? [] : [String(use.number)]
      );
      const count = numbers.length;
      const steps = listFormatter.format(numbers);
      return (
        <>
          <Trans>Carbon draws stock as Op {op} records units.</Trans>{" "}
          {count > 0 && (
            <>
              <Plural
                value={count}
                one={`Step ${steps} draws its share when it is recorded.`}
                other={`Steps ${steps} draw their shares when they are recorded.`}
              />{" "}
            </>
          )}
          <Trans>Job completion draws what is left.</Trans>
        </>
      );
    }
    case "made":
      return isKitSource(material.consumption.source) ? (
        <Trans>
          Its parts are issued into this job and used at this method's steps. No
          stock of the kit is drawn.
        </Trans>
      ) : (
        <Trans>Its own method makes it in this job. No stock is drawn.</Trans>
      );
    case "noStock":
      return (
        <Trans>Non-Inventory: Carbon marks it issued and moves no stock.</Trans>
      );
    case "notIssued":
      return <Trans>A {itemType} is not issued to a job.</Trans>;
  }
}

function NoOperationSentence() {
  return <Trans>Add an operation to say where it is consumed.</Trans>;
}

/** The bin a part is pulled from, one per location; the location only chooses which bin is shown. */
function PullFrom({
  locationId,
  onLocationChange
}: {
  locationId: string | undefined;
  onLocationChange: (locationId: string | undefined) => void;
}) {
  const { t } = useLingui();
  const { row, set } = useRowForm();
  const bins = (row.values.storageUnitIds ?? {}) as Record<string, string>;
  return (
    <>
      {/* No Field: the location is no column of the line, it only picks the
          bin shown. The wrapper is Field's, so the label sits beside it too. */}
      <div className="flex min-w-0 flex-col gap-1">
        <Location
          name="locationId"
          label={t`Pull from location`}
          value={locationId}
          onChange={(picked) => onLocationChange(picked?.value as string)}
        />
      </div>
      <Field name="storageUnitIds" label={t`Storage unit`}>
        <StorageUnit
          name="storageUnitId"
          label={t`Storage unit`}
          locationId={locationId}
          itemId={text(row.values.itemId) || undefined}
          value={locationId ? bins[locationId] : undefined}
          isOptional
          onChange={(picked) => {
            if (locationId)
              set({
                storageUnitIds: { ...bins, [locationId]: picked?.id ?? "" }
              });
          }}
        />
      </Field>
    </>
  );
}

export function ToolFields() {
  const { t } = useLingui();
  const { row, set, isDisabled } = useRowForm();
  return (
    <Section>
      <Field name="toolId" label={t`Tool`}>
        <ItemSearchButton
          value={(row.values.toolId as string | null) ?? null}
          label={t`Tool`}
          types={TOOL_TYPES}
          isDisabled={isDisabled}
          onPick={(item) => set({ toolId: item.id })}
        />
      </Field>
      <Field name="quantity" label={t`Quantity`}>
        <Number
          name="quantity"
          label={t`Quantity`}
          minValue={0}
          onChange={(value) => set({ quantity: value })}
        />
      </Field>
    </Section>
  );
}

export function ParameterFields() {
  const { t } = useLingui();
  const { set } = useRowForm();
  return (
    <Section>
      <Field name="key" label={t`Key`}>
        <Input
          name="key"
          label={t`Key`}
          onBlur={(e) => set({ key: e.currentTarget.value })}
        />
      </Field>
      <Field name="value" label={t`Value`} rule={{ type: "text" }}>
        <Input
          name="value"
          label={t`Value`}
          onBlur={(e) => set({ value: e.currentTarget.value })}
        />
      </Field>
    </Section>
  );
}
