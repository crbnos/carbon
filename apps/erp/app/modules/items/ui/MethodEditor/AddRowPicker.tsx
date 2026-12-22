// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Modal,
  ModalContent,
  ModalTitle
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useProcesses } from "~/components/Form/Process";
import { partFieldsOf } from "~/modules/items/items.utils";
import {
  ItemResults,
  PART_TYPES,
  type SearchedItem,
  TOOL_TYPES
} from "./ItemSearch";
import { useMethodEditorStore } from "./state/hooks";
import type { OperationOrder, RowKey } from "./state/model";

/** What the picker adds, and where. A material or tool under `parent` (an operation), or the whole method when null. */
export type AddRowTarget =
  | {
      entity: "operation";
      /** A correction, for one of its own operations; else `after`'s level, else the routing. */
      parent?: RowKey | null;
      after?: RowKey | null;
      /** "With Previous" adds one that runs with the operation before it. */
      operationOrder?: OperationOrder;
    }
  | { entity: "material"; parent: RowKey | null }
  | { entity: "tool"; parent: RowKey };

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
        className="overflow-hidden p-0"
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
  // The company's process list is a cached reference list every process picker shares.
  const processes = useProcesses();
  const add = (processId: string, name: string) => {
    const state = store.getState();
    state.addLabels({ processes: { [processId]: name } });
    // An operation goes on the level of the one it follows: the routing or a correction.
    const parent =
      target.parent ??
      (target.after ? (state.model.parent.get(target.after) ?? null) : null);
    const key = state.create({
      entity: "operation",
      parent,
      after: target.after,
      fields: {
        processId,
        description: name,
        operationType: "Process",
        ...(target.operationOrder && { operationOrder: target.operationOrder })
      }
    });
    if (key) onAdded(key);
  };
  return (
    <Command>
      <CommandInput
        aria-label={t`Process`}
        placeholder={t`Which process does this operation do?`}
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
      </CommandList>
    </Command>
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
  const add = (item: SearchedItem) => {
    const state = store.getState();
    const key =
      target.entity === "tool"
        ? state.create({
            entity: "tool",
            parent: target.parent,
            fields: { toolId: item.id, quantity: 1 }
          })
        : state.create({
            entity: "material",
            parent: target.parent,
            fields: {
              unitOfMeasureCode: "EA",
              ...partFieldsOf(item, state.root.type),
              quantity: 1
            }
          });
    if (key) onAdded(key);
  };
  return (
    <ItemResults
      title={target.entity === "tool" ? t`Tool` : t`Item`}
      types={target.entity === "tool" ? TOOL_TYPES : PART_TYPES}
      onPick={add}
    />
  );
}
