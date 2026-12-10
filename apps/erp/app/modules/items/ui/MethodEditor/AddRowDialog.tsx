// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useState } from "react";
import {
  Input,
  Item,
  Number,
  Process,
  Select,
  Submit,
  Tool,
  UnitOfMeasure
} from "~/components/Form";
import {
  methodType,
  operationTypes,
  procedureStepType
} from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import { useItems } from "~/stores";
import {
  type MethodNewRowEntity,
  methodNewRowValidators
} from "../../items.models";
import { canWriteField } from "../../items.utils";
import { markKey } from "./apply-changes";
import { useMethodEditor, useMethodEditorApi } from "./context";
import { options } from "./RowFields";

/** What to add, and the operation it goes on (none for a part issued to the whole method). */
export type NewRowTarget = {
  entity: MethodNewRowEntity;
  operationLineageId?: string;
};

const DEFAULTS: Record<MethodNewRowEntity, Record<string, unknown>> = {
  operation: { operationType: "Process" },
  step: { type: "Task" },
  tool: { quantity: 1 },
  parameter: {},
  material: {
    itemType: "Part",
    methodType: "Pull from Inventory",
    quantity: 1
  }
};

/**
 * Asks for a new row's required fields, then adds it to the editor's changes
 * with a lineage of its own, so later changes in the same draft can name it.
 * The dialog stays mounted and opens on a target.
 */
export function AddRowDialog({
  target,
  onClose
}: {
  target: NewRowTarget | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const rootType = useMethodEditor((s) => s.root.type);
  const entity = target?.entity ?? "operation";
  const [itemType, setItemType] = useState<ItemType>("Part");
  const [items] = useItems();
  // A picked part brings its own unit; the user may still change it.
  const [unitOfMeasureCode, setUnitOfMeasureCode] = useState<string>();
  const [processName, setProcessName] = useState("");

  const titles: Record<MethodNewRowEntity, string> = {
    operation: t`Add Operation`,
    step: t`Add Step`,
    tool: t`Add Tool`,
    parameter: t`Add Parameter`,
    material: t`Add Part`
  };

  return (
    <Modal
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <ValidatedForm
          key={`${entity}:${target?.operationLineageId ?? ""}`}
          validator={methodNewRowValidators[entity]}
          defaultValues={DEFAULTS[entity]}
          onSubmit={(data, event) => {
            // The row joins the draft; the method is saved on review.
            event.preventDefault();
            const fields: Record<string, unknown> = { ...data };
            if (entity === "operation" && !fields.description) {
              fields.description = processName;
            }
            // A quote or job part line keeps its item's name as it was then.
            if (
              entity === "material" &&
              canWriteField(rootType, "material", "description")
            ) {
              fields.description =
                items.find((i) => i.id === fields.itemId)?.name ?? "";
            }
            const lineageId = `lin_${nanoid()}`;
            store.getState().apply([
              {
                op: "create",
                entity,
                ref: lineageId,
                lineageId,
                ...(target?.operationLineageId && {
                  parent: { lineageId: target.operationLineageId }
                }),
                fields
              }
            ]);
            store.getState().select([markKey(entity, lineageId)]);
            onClose();
          }}
        >
          <ModalHeader>
            <ModalTitle>{titles[entity]}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <div className="flex flex-col gap-4">
              {entity === "operation" && (
                <>
                  <Process
                    name="processId"
                    label={t`Process`}
                    onChange={(value) =>
                      setProcessName(
                        typeof value?.label === "string" ? value.label : ""
                      )
                    }
                  />
                  <Input
                    name="description"
                    label={t`Description`}
                    placeholder={processName}
                  />
                  <Select
                    name="operationType"
                    label={t`Operation Type`}
                    options={options(operationTypes)}
                  />
                </>
              )}
              {entity === "step" && (
                <>
                  <Input name="name" label={t`Name`} />
                  <Select
                    name="type"
                    label={t`Type`}
                    options={options(procedureStepType)}
                  />
                </>
              )}
              {entity === "tool" && (
                <>
                  <Tool name="toolId" label={t`Tool`} />
                  <Number name="quantity" label={t`Quantity`} minValue={0} />
                </>
              )}
              {entity === "parameter" && (
                <>
                  <Input name="key" label={t`Key`} />
                  <Input name="value" label={t`Value`} />
                </>
              )}
              {entity === "material" && (
                <>
                  <Item
                    name="itemId"
                    label={t`Item`}
                    type={itemType}
                    onTypeChange={(type) => setItemType(type as ItemType)}
                    onChange={(option) =>
                      setUnitOfMeasureCode(
                        items.find((i) => i.id === option?.value)
                          ?.unitOfMeasureCode ?? undefined
                      )
                    }
                  />
                  <Select
                    name="methodType"
                    label={t`Method Type`}
                    options={options(methodType)}
                  />
                  <Number
                    name="quantity"
                    label={t`Quantity per Parent`}
                    minValue={0}
                  />
                  <UnitOfMeasure
                    name="unitOfMeasureCode"
                    label={t`Unit of Measure`}
                    value={unitOfMeasureCode}
                    onChange={(option) =>
                      setUnitOfMeasureCode(option?.value ?? undefined)
                    }
                  />
                </>
              )}
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" type="button" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit>
              <Trans>Add</Trans>
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
