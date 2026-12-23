// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Modal,
  ModalContent,
  ModalTitle,
  toast
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { createContext, type ReactNode, useContext, useState } from "react";
import { LuCirclePlus } from "react-icons/lu";
import { useProcesses, useProcessTypes } from "~/components/Form/Process";
import { newProcessValues } from "~/components/Form/processValues";
import { useWorkCenters } from "~/components/Form/WorkCenter";
import { useDrawerItem, usePermissions } from "~/hooks";
import {
  canWriteField,
  isKitByItem,
  partFieldsOf,
  workCenterRunsProcess
} from "~/modules/items/items.utils";
import ProcessForm from "~/modules/resources/ui/Processes/ProcessForm";
import { PART_TYPES, TOOL_TYPES } from "./item-types";
import { ItemResults, type SearchedItem } from "./ItemSearch";
import { useWorkCenterProcesses } from "./MethodWarnings";
import { useMethodEditor, useMethodEditorStore } from "./state/hooks";
import {
  newOperationFields,
  onlyWorkCenterFor,
  operationTypeFor,
  type OperationOrder,
  type RowKey
} from "./state/model";

/**
 * What the picker adds, and where. A material or tool under `parent` (an
 * operation), or the whole method when null. `linkTo`: a step of that
 * operation the new tool or part is linked to, in the same undo step.
 */
export type AddRowTarget =
  | {
      entity: "operation";
      /** A correction, for one of its own operations; else `after`'s level, else the routing. */
      parent?: RowKey | null;
      after?: RowKey | null;
      /** "With Previous" adds one that runs with the operation before it. */
      operationOrder?: OperationOrder;
    }
  | { entity: "material"; parent: RowKey | null; linkTo?: RowKey }
  | { entity: "tool"; parent: RowKey; linkTo?: RowKey };

/** Opens the add picker; the workspace provides it, so any panel can add a part or tool. */
export type OpenAddRow = (target: AddRowTarget) => void;

const AddRowContext = createContext<OpenAddRow | null>(null);

export function AddRowProvider({
  value,
  children
}: {
  value: OpenAddRow;
  children: ReactNode;
}) {
  return (
    <AddRowContext.Provider value={value}>{children}</AddRowContext.Provider>
  );
}

export function useAddRow(): OpenAddRow {
  const open = useContext(AddRowContext);
  if (!open) throw new Error("useAddRow needs an AddRowProvider");
  return open;
}

/**
 * A search palette that adds one row from the one choice it cannot be made
 * without: a process for an operation, an item for a material or tool. The
 * rest is edited in the inspector, which the new row opens in.
 */
export function AddRowPicker({
  target,
  onClose,
  onAdded
}: {
  target: AddRowTarget | null;
  onClose: () => void;
  onAdded: (key: RowKey) => void;
}) {
  const { t } = useLingui();
  const title =
    target?.entity === "operation"
      ? t`Add an operation`
      : target?.entity === "tool"
        ? t`Add a tool`
        : t`Add a material`;
  return (
    <Modal open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <ModalContent
        aria-describedby={undefined}
        // The close button sits in the search row, centred on it.
        className="overflow-hidden p-0 [&>button[type=button]]:top-0.5 [&>button[type=button]]:right-2 [&>button[type=button]]:p-3"
      >
        <ModalTitle className="sr-only">{title}</ModalTitle>
        {target?.entity === "operation" ? (
          <ProcessResults target={target} onAdded={onAdded} />
        ) : target ? (
          <ItemPick target={target} onAdded={onAdded} />
        ) : null}
      </ModalContent>
    </Modal>
  );
}

function ProcessResults({
  target,
  onAdded
}: {
  target: Extract<AddRowTarget, { entity: "operation" }>;
  onAdded: (key: RowKey) => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const permissions = usePermissions();
  const canCreate = permissions.has(Permissions.Resources.Processes.Create);
  const create = useDrawerItem<string>();
  const [query, setQuery] = useState("");
  // The company's process list is a cached reference list every process picker shares.
  const processes = useProcesses();
  const processTypes = useProcessTypes();
  const workCenterProcesses = useWorkCenterProcesses();
  const { options: workCenters } = useWorkCenters({});
  const add = (processId: string, name: string) => {
    const state = store.getState();
    state.addLabels({ processes: { [processId]: name } });
    // An operation goes on the level of the one it follows: the routing or a correction.
    const parent =
      target.parent ??
      (target.after ? (state.model.parent.get(target.after) ?? null) : null);
    // It starts as the operation before it: its work center and time units.
    const followed = newOperationFields(state.model, parent, target.after);
    const before =
      typeof followed.workCenterId === "string" ? followed.workCenterId : null;
    // Its work center stays only if it runs the process picked.
    const kept =
      before &&
      workCenterRunsProcess(before, processId, (wc) =>
        workCenterProcesses.get(wc)
      )
        ? before
        : null;
    const workCenterId =
      kept ?? onlyWorkCenterFor(processId, workCenterProcesses);
    const workCenter = workCenters.find((wc) => wc.value === workCenterId);
    if (workCenter)
      state.addLabels({
        workCenters: { [workCenter.value]: workCenter.label }
      });
    const { workCenterId: _followedWorkCenter, ...units } = followed;
    const key = state.create({
      entity: "operation",
      parent,
      after: target.after,
      fields: {
        ...units,
        processId,
        ...(workCenterId && { workCenterId }),
        description: name,
        // Its type is its process's: an Inspection process makes an Inspection operation.
        operationType: operationTypeFor(processId, processTypes) ?? "Process",
        ...(target.operationOrder && { operationOrder: target.operationOrder })
      }
    });
    if (key) onAdded(key);
  };
  const name = query.trim();
  return (
    <>
      <Command>
        <CommandInput
          aria-label={t`Process`}
          placeholder={t`Which process does this operation do?`}
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          <CommandEmpty>{t`No process matches`}</CommandEmpty>
          <CommandGroup>
            {processes.map((p) => (
              <CommandItem
                key={p.value}
                value={`${p.label} ${p.value}`}
                onSelect={() => add(p.value, p.label)}
              >
                {p.label}
              </CommandItem>
            ))}
          </CommandGroup>
          {canCreate && (
            <CommandGroup>
              {/* Its value holds the search, so the list's filter always keeps it. */}
              <CommandItem
                value={`+ ${name}`}
                onSelect={() => create.open(name)}
              >
                <LuCirclePlus className="mr-2 size-4" aria-hidden />
                {name ? t`Create process "${name}"` : t`Create process`}
              </CommandItem>
            </CommandGroup>
          )}
        </CommandList>
      </Command>
      {create.item !== null && (
        <ProcessForm
          key={create.key}
          open={create.isOpen}
          type="modal"
          onClose={() => {
            create.close();
            create.afterClose();
          }}
          initialValues={newProcessValues(create.item)}
        />
      )}
    </>
  );
}

function ItemPick({
  target,
  onAdded
}: {
  target: Exclude<AddRowTarget, { entity: "operation" }>;
  onAdded: (key: RowKey) => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const rootItemId = useMethodEditor((s) => s.head.root.itemId);
  const add = (item: SearchedItem) => {
    const { root, head } = store.getState();
    if (item.id === head.root.itemId) {
      toast.error(t`A method cannot use the item it makes.`);
      return;
    }
    if (target.entity === "tool") {
      const key = store.getState().create(
        {
          entity: "tool",
          parent: target.parent,
          fields: { toolId: item.id, quantity: 1 }
        },
        target.linkTo
      );
      if (key) onAdded(key);
      return;
    }
    // The item's default source, so the line shows the Source it saves with.
    const methodType = canWriteField(root.type, "material", "methodType")
      ? item.defaultMethodType
      : null;
    const key = store.getState().create(
      {
        entity: "material",
        parent: target.parent,
        fields: {
          unitOfMeasureCode: "EA",
          ...partFieldsOf(item, root.type),
          ...(methodType && { methodType }),
          // A part flagged Loose Kit is a kit on the line without asking again.
          ...(isKitByItem(item, methodType) && { kit: true }),
          quantity: 1
        }
      },
      target.linkTo
    );
    if (key) onAdded(key);
  };
  return (
    <ItemResults
      title={target.entity === "tool" ? t`Tool` : t`Item`}
      types={target.entity === "tool" ? TOOL_TYPES : PART_TYPES}
      excludeIds={[rootItemId]}
      onPick={add}
    />
  );
}
