// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import { Button } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { LuMonitorPlay, LuPlus } from "react-icons/lu";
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
import { useUser } from "~/hooks";
import {
  methodOperationOrders,
  methodType,
  operationTypes
} from "~/modules/shared/shared.models";
import { path } from "~/utils/path";
import {
  canWriteField,
  type MethodLabels,
  partFieldsOf
} from "../../items.utils";
import {
  Field,
  VisibleField,
  options,
  RichTextField,
  Section,
  text,
  useRowForm
} from "./InspectorForm";
import { ItemSearchButton, PART_TYPES, TOOL_TYPES } from "./ItemSearch";
import { useSelection } from "./selection";
import { useShopFloorView } from "./selection";
import {
  useChildren,
  useMethodEditor,
  useMethodEditorStore,
  useRow
} from "./state/hooks";
import type { RowKey } from "./state/model";
import { useReportTyping } from "./state/typing";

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

export function OperationFields({
  onPreview
}: {
  onPreview: (operation: RowKey) => void;
}) {
  const { t } = useLingui();
  const { row, set, reload } = useRowForm();
  const typing = useReportTyping(row.key);
  const addLabel = useAddLabel();
  const itemId = useMethodEditor((s) => s.head.root.itemId);
  const tags = useLoaderQuery<{ data: { name: string }[] | null }>(
    path.to.api.tags("operation")
  );
  const v = row.values;
  const type = v.operationType;
  const outside = type === "Outside Processing";
  const processId = text(v.processId) || undefined;
  return (
    <>
      <Section title={t`About this operation`}>
        <Field
          name="description"
          label={t`Description`}
          className="@md:col-span-2"
        >
          <Input
            name="description"
            label={t`Description`}
            onChange={(e) => typing.type("description", e.currentTarget.value)}
            onBlur={(e) => {
              set({ description: e.currentTarget.value });
              typing.done();
            }}
          />
        </Field>
        <VisibleField className="@md:col-span-2" />
        <Field name="processId" label={t`Process`}>
          <Process
            name="processId"
            label={t`Process · type of work`}
            onChange={(picked) => {
              addLabel("processes", picked);
              // A new operation takes the process's name until it has its own.
              const name =
                !v.description && typeof picked?.label === "string"
                  ? picked.label
                  : null;
              set({
                processId: id(picked),
                ...(name !== null && { description: name })
              });
              if (name !== null) reload();
            }}
          />
        </Field>
        {!outside && (
          <Field name="workCenterId" label={t`Work center`}>
            <WorkCenter
              name="workCenterId"
              label={t`Work center · where it is done`}
              processId={processId}
              onChange={(picked) => {
                addLabel("workCenters", picked);
                set({ workCenterId: id(picked) });
              }}
            />
          </Field>
        )}
        <Field name="operationType" label={t`Operation type`}>
          <Select
            name="operationType"
            label={t`Operation type`}
            options={options(operationTypes)}
            onChange={(picked) => set({ operationType: id(picked) })}
          />
        </Field>
        <Field name="operationOrder" label={t`Runs`}>
          <Select
            name="operationOrder"
            label={t`Runs`}
            options={options(methodOperationOrders)}
            onChange={(picked) => set({ operationOrder: id(picked) })}
          />
        </Field>
        {type === "Process" && (
          <Field name="procedureId" label={t`Procedure`}>
            <Procedure
              name="procedureId"
              label={t`Procedure`}
              processId={processId}
              onChange={(picked) => {
                addLabel("procedures", picked);
                set({ procedureId: id(picked) });
              }}
            />
          </Field>
        )}
        {type === "Assembly" && (
          <Field name="assemblyInstructionId" label={t`Assembly instruction`}>
            <AssemblyInstruction
              name="assemblyInstructionId"
              label={t`Assembly instruction`}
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
        <Section
          title={t`Time`}
          description={t`Setup is once per job. Labor and machine time are per the unit you pick.`}
        >
          {(
            [
              ["setupTime", "setupUnit", t`Setup per job`, t`Setup unit`],
              ["laborTime", "laborUnit", t`Labor`, t`Labor unit`],
              ["machineTime", "machineUnit", t`Machine`, t`Machine unit`]
            ] as const
          ).map(([time, unit, timeLabel, unitLabel]) => (
            <div key={time} className="grid grid-cols-2 gap-2 @md:col-span-2">
              <Field name={time} label={timeLabel}>
                <Number
                  name={time}
                  label={timeLabel}
                  minValue={0}
                  onChange={(value) => set({ [time]: value })}
                />
              </Field>
              <Field name={unit} label={unitLabel}>
                <StandardFactor
                  name={unit}
                  label={unitLabel}
                  onChange={(picked) => set({ [unit]: id(picked) })}
                />
              </Field>
            </div>
          ))}
        </Section>
      )}

      <OperationSteps operation={row.key} />

      {!outside && !v.procedureId && (
        <Section title={t`Work instruction`} grid={false}>
          <RichTextField
            name="workInstruction"
            label={t`Work instruction`}
            placeholder={t`What the operator does, step by step. Type @ to name a tool or part.`}
          />
        </Section>
      )}

      <PreviewCard
        title={t`See it as an operator`}
        description={t`Show the shop floor screen beside the editor, with sample data. It follows what you type.`}
        onPreview={() => onPreview(row.key)}
      />
    </>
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
    <Section title={t`Steps`} grid={false}>
      {steps.length > 0 ? (
        <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {steps.map((step, i) => (
            <StepItem
              key={step}
              step={step}
              number={i + 1}
              onSelect={() => select([step])}
            />
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>No steps yet. Steps are what the operator checks off.</Trans>
        </p>
      )}
      <div>
        <Button
          variant="secondary"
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
      </div>
    </Section>
  );
}

function StepItem({
  step,
  number,
  onSelect
}: {
  step: RowKey;
  number: number;
  onSelect: () => void;
}) {
  const row = useRow(step);
  if (!row) return null;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
      >
        <span className="grid size-5 shrink-0 place-items-center rounded-full border border-border font-mono text-[11px] text-muted-foreground tabular-nums">
          {number}
        </span>
        <span className="min-w-0 flex-1 truncate">{text(row.values.name)}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {text(row.values.type)}
        </span>
      </button>
    </li>
  );
}

export function PreviewCard({
  title,
  description,
  onPreview
}: {
  title: string;
  description: string;
  onPreview: () => void;
}) {
  // The preview is already beside the editor.
  const [previewing] = useShopFloorView();
  if (previewing) return null;
  return (
    <section className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-xs text-muted-foreground text-pretty">
          {description}
        </p>
      </div>
      <Button
        variant="secondary"
        leftIcon={<LuMonitorPlay />}
        onClick={onPreview}
      >
        <Trans>Preview</Trans>
      </Button>
    </section>
  );
}

export function PartFields() {
  const { t } = useLingui();
  const { row, set, reload, isDisabled } = useRowForm();
  const rootType = useMethodEditor((s) => s.root.type);
  return (
    <Section title={t`Part`}>
      <Field name="itemId" label={t`Item`} className="@md:col-span-2">
        <ItemSearchButton
          value={(row.values.itemId as string | null) ?? null}
          label={t`Item`}
          types={PART_TYPES}
          isDisabled={isDisabled}
          onPick={(item) => {
            // A new item brings its type, name and unit, in one undoable change.
            set(partFieldsOf(item, rootType));
            reload();
          }}
        />
      </Field>
      <Field name="quantity" label={t`Quantity per parent`}>
        <Number
          name="quantity"
          label={t`Quantity per parent`}
          minValue={0}
          onChange={(value) => set({ quantity: value })}
        />
      </Field>
      <Field name="unitOfMeasureCode" label={t`Unit of measure`}>
        <UnitOfMeasure
          name="unitOfMeasureCode"
          label={t`Unit of measure`}
          onChange={(picked) => set({ unitOfMeasureCode: id(picked) })}
        />
      </Field>
      <Field name="methodType" label={t`Method type`}>
        <Select
          name="methodType"
          label={t`Method type`}
          options={options(methodType)}
          onChange={(picked) => set({ methodType: id(picked) })}
        />
      </Field>
      <Field name="kit" label={t`Kit`}>
        <Boolean
          name="kit"
          label={t`Kit`}
          onChange={(value) => set({ kit: value })}
        />
      </Field>
      {canWriteField(rootType, "material", "storageUnitIds") && <PullFrom />}
    </Section>
  );
}

/** The bin a part is pulled from, one per location; the location only chooses which bin is shown. */
function PullFrom() {
  const { t } = useLingui();
  const { row, set } = useRowForm();
  const { defaults } = useUser();
  const [locationId, setLocationId] = useState(
    defaults.locationId ?? undefined
  );
  const bins = (row.values.storageUnitIds ?? {}) as Record<string, string>;
  return (
    <>
      <Location
        name="locationId"
        label={t`Pull from location`}
        value={locationId}
        onChange={(picked) => setLocationId(picked?.value as string)}
      />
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
    <Section title={t`Tool`}>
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
    <Section title={t`Parameter`}>
      <Field name="key" label={t`Key`}>
        <Input
          name="key"
          label={t`Key`}
          onBlur={(e) => set({ key: e.currentTarget.value })}
        />
      </Field>
      <Field name="value" label={t`Value`}>
        <Input
          name="value"
          label={t`Value`}
          onBlur={(e) => set({ value: e.currentTarget.value })}
        />
      </Field>
    </Section>
  );
}
