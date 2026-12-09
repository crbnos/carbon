// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  Boolean,
  FormGroup,
  Input,
  Item,
  Number,
  Process,
  Select,
  StandardFactor,
  SupplierProcess,
  TextArea,
  Tool,
  UnitOfMeasure,
  WorkCenter
} from "~/components/Form";
import {
  methodOperationOrders,
  methodType,
  operationTypes,
  procedureStepType
} from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import { valuesEqual } from "../../../shared/shared.utils";
import {
  type MethodEntity,
  methodRowFieldsValidator
} from "../../items.models";
import type { MethodRow } from "../../items.utils";
import { useMethodEditor, useMethodEditorApi } from "./context";

export const options = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value }));

/**
 * Sets a field of a row in the editor's changes when it differs from what the
 * working copy holds, so a blur with nothing changed adds no change.
 */
function useSetField(entity: MethodEntity, lineageId: string) {
  const store = useMethodEditorApi();
  return (field: string, value: unknown) => {
    const { working, apply } = store.getState();
    const rows =
      entity === "operation" ||
      entity === "step" ||
      entity === "tool" ||
      entity === "parameter" ||
      entity === "material"
        ? working.doc.rows[entity]
        : [];
    const row = rows.find((r) => r.lineageId === lineageId);
    if (row && valuesEqual(row[field] ?? null, value ?? null)) return;
    apply([{ op: "update", entity, lineageId, fields: { [field]: value } }]);
  };
}

/**
 * A row's fields. The form is keyed by the editor's reset key, so undo,
 * discard and rebase show the restored values; between them, the fields
 * hold what the user typed.
 */
function RowForm({
  row,
  isDisabled,
  children
}: {
  row: MethodRow;
  isDisabled: boolean;
  children: ReactNode;
}) {
  const resetKey = useMethodEditor((s) => s.resetKey);
  return (
    <ValidatedForm
      key={`${row.lineageId}:${resetKey}`}
      validator={methodRowFieldsValidator}
      defaultValues={row}
      isDisabled={isDisabled}
      // Enter in a field must not post the form: the editor saves on review.
      onSubmit={(_, event) => event.preventDefault()}
      className="@container flex flex-col gap-4 py-3"
    >
      {children}
    </ValidatedForm>
  );
}

/** The fields of a row, as many columns as the pane is wide. */
function FieldGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 @md:grid-cols-2 @3xl:grid-cols-3">
      {children}
    </div>
  );
}

type FieldsProps = { row: MethodRow; isDisabled: boolean };

const text = (event: { currentTarget: { value: string } }) =>
  event.currentTarget.value;

export function OperationFields({ row, isDisabled }: FieldsProps) {
  const { t } = useLingui();
  const set = useSetField("operation", row.lineageId);
  const outside = row.operationType === "Outside Processing";
  const processId = (row.processId as string | null) ?? undefined;
  return (
    <RowForm row={row} isDisabled={isDisabled}>
      <FormGroup title={t`Operation`}>
        <Input
          name="description"
          label={t`Description`}
          onBlur={(e) => set("description", text(e))}
        />
        <Process
          name="processId"
          label={t`Process`}
          onChange={(value) => {
            set("processId", value?.value ?? null);
            // A new operation takes the process's name until it has its own.
            if (!row.description && value) {
              set(
                "description",
                typeof value.label === "string" ? value.label : ""
              );
            }
          }}
        />
        <Select
          name="operationType"
          label={t`Operation Type`}
          options={options(operationTypes)}
          onChange={(value) => set("operationType", value?.value ?? null)}
        />
      </FormGroup>
      {outside ? (
        <FormGroup title={t`Outside Processing`}>
          <SupplierProcess
            name="operationSupplierProcessId"
            label={t`Supplier`}
            processId={processId}
            onChange={(value) =>
              set("operationSupplierProcessId", value?.value ?? null)
            }
          />
          <Number
            name="operationUnitCost"
            label={t`Unit Cost`}
            minValue={0}
            onChange={(value) => set("operationUnitCost", value)}
          />
          <Number
            name="operationMinimumCost"
            label={t`Minimum Cost`}
            minValue={0}
            onChange={(value) => set("operationMinimumCost", value)}
          />
          <Number
            name="operationLeadTime"
            label={t`Lead Time`}
            minValue={0}
            onChange={(value) => set("operationLeadTime", value)}
          />
        </FormGroup>
      ) : (
        <FormGroup title={t`Work Center and Time`}>
          <WorkCenter
            name="workCenterId"
            label={t`Work Center`}
            processId={processId}
            onChange={(value) => set("workCenterId", value?.value ?? null)}
          />
          <Select
            name="operationOrder"
            label={t`Operation Order`}
            options={options(methodOperationOrders)}
            onChange={(value) => set("operationOrder", value?.value ?? null)}
          />
          {(
            [
              ["setupTime", "setupUnit", t`Setup Time`, t`Setup Unit`],
              ["laborTime", "laborUnit", t`Labor Time`, t`Labor Unit`],
              ["machineTime", "machineUnit", t`Machine Time`, t`Machine Unit`]
            ] as const
          ).map(([time, unit, timeLabel, unitLabel]) => (
            <div key={time} className="grid grid-cols-2 gap-2">
              <Number
                name={time}
                label={timeLabel}
                minValue={0}
                onChange={(value) => set(time, value)}
              />
              <StandardFactor
                name={unit}
                label={unitLabel}
                onChange={(value) => set(unit, value?.value ?? null)}
              />
            </div>
          ))}
        </FormGroup>
      )}
    </RowForm>
  );
}

export function StepFields({ row, isDisabled }: FieldsProps) {
  const { t } = useLingui();
  const set = useSetField("step", row.lineageId);
  return (
    <RowForm row={row} isDisabled={isDisabled}>
      <FieldGrid>
        <Input
          name="name"
          label={t`Name`}
          onBlur={(e) => set("name", text(e))}
        />
        <Select
          name="type"
          label={t`Type`}
          options={options(procedureStepType)}
          onChange={(value) => set("type", value?.value ?? null)}
        />
        <Boolean
          name="required"
          label={t`Required`}
          onChange={(value) => set("required", value)}
        />
        {row.type === "Measurement" && (
          <>
            <UnitOfMeasure
              name="unitOfMeasureCode"
              label={t`Unit of Measure`}
              onChange={(value) =>
                set("unitOfMeasureCode", value?.value ?? null)
              }
            />
            <Number
              name="minValue"
              label={t`Minimum`}
              onChange={(value) => set("minValue", value)}
            />
            <Number
              name="maxValue"
              label={t`Maximum`}
              onChange={(value) => set("maxValue", value)}
            />
          </>
        )}
        {row.type === "List" && (
          <Input
            name="listValues"
            label={t`Options`}
            helperText={t`Separate options with commas`}
            defaultValue={((row.listValues as string[] | null) ?? []).join(
              ", "
            )}
            onBlur={(e) =>
              set(
                "listValues",
                text(e)
                  .split(",")
                  .map((value) => value.trim())
                  .filter((value) => value.length > 0)
              )
            }
          />
        )}
        <div className="@md:col-span-2 @3xl:col-span-3">
          <TextArea
            name="description"
            label={t`Instructions`}
            onBlur={(e) => set("description", text(e))}
          />
        </div>
      </FieldGrid>
    </RowForm>
  );
}

export function ToolFields({ row, isDisabled }: FieldsProps) {
  const { t } = useLingui();
  const set = useSetField("tool", row.lineageId);
  return (
    <RowForm row={row} isDisabled={isDisabled}>
      <FieldGrid>
        <Tool
          name="toolId"
          label={t`Tool`}
          onChange={(value) => set("toolId", value?.value ?? null)}
        />
        <Number
          name="quantity"
          label={t`Quantity`}
          minValue={0}
          onChange={(value) => set("quantity", value)}
        />
      </FieldGrid>
    </RowForm>
  );
}

export function ParameterFields({ row, isDisabled }: FieldsProps) {
  const { t } = useLingui();
  const set = useSetField("parameter", row.lineageId);
  return (
    <RowForm row={row} isDisabled={isDisabled}>
      <FieldGrid>
        <Input name="key" label={t`Key`} onBlur={(e) => set("key", text(e))} />
        <Input
          name="value"
          label={t`Value`}
          onBlur={(e) => set("value", text(e))}
        />
      </FieldGrid>
    </RowForm>
  );
}

export function PartFields({ row, isDisabled }: FieldsProps) {
  const { t } = useLingui();
  const set = useSetField("material", row.lineageId);
  return (
    <RowForm row={row} isDisabled={isDisabled}>
      <FieldGrid>
        <Item
          name="itemId"
          label={t`Item`}
          type={((row.itemType as ItemType | null) ?? "Part") as ItemType}
          onChange={(value) => set("itemId", value?.value ?? null)}
          onTypeChange={(type) => set("itemType", type)}
        />
        <Select
          name="methodType"
          label={t`Method Type`}
          options={options(methodType)}
          onChange={(value) => set("methodType", value?.value ?? null)}
        />
        <Number
          name="quantity"
          label={t`Quantity per Parent`}
          minValue={0}
          onChange={(value) => set("quantity", value)}
        />
        <UnitOfMeasure
          name="unitOfMeasureCode"
          label={t`Unit of Measure`}
          onChange={(value) => set("unitOfMeasureCode", value?.value ?? null)}
        />
        <Boolean
          name="kit"
          label={t`Kit`}
          onChange={(value) => set("kit", value)}
        />
      </FieldGrid>
    </RowForm>
  );
}
