// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, Table, Tbody, Td, Th, Thead, Tr } from "@carbon/react";
import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { LuPackage, LuWrench } from "react-icons/lu";
import { METHOD_ROOT_TABLES } from "../../items.utils";
import { useMethodEditor, useMethodEditorApi } from "./context";
import { useItemNames } from "./Outline";
import {
  buildWhereUsed,
  cellDropChanges,
  NO_OPERATION,
  type WhereUsedCell,
  type WhereUsedRow
} from "./where-used";

const SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };

type CellData = { rowKey: string; column: string; cell?: WhereUsedCell };

/**
 * Every part and tool against the operations that use it. Drag a cell to
 * another operation to move the lines it stands for; the move joins the
 * editor's changes like any other.
 */
export function WhereUsedMatrix({ isDisabled }: { isDisabled: boolean }) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const working = useMethodEditor((s) => s.working);
  const rootType = useMethodEditor((s) => s.root.type);
  const matrix = useMemo(
    () =>
      buildWhereUsed(working, METHOD_ROOT_TABLES[rootType].materialOperation),
    [working, rootType]
  );
  const items = useItemNames();
  const sensors = useSensors(
    useSensor(PointerSensor, SENSOR_OPTIONS),
    useSensor(KeyboardSensor)
  );

  // Parts on no operation are issued with the first one: they lead.
  const columns = [
    ...(matrix.hasNoOperation
      ? [{ key: NO_OPERATION, label: t`No operation` }]
      : []),
    ...matrix.operations.map((op, index) => ({
      key: op.lineageId,
      label: `${index + 1} ${String(op.description ?? "")}`
    }))
  ];

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const from = active.data.current as CellData | undefined;
    const to = over?.data.current as CellData | undefined;
    if (!from?.cell || !to || from.rowKey !== to.rowKey) return;
    const changes = cellDropChanges(from.cell, from.column, to.column);
    if (changes.length > 0) store.getState().apply(changes);
  };

  if (matrix.rows.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        <Trans>No parts or tools on this method</Trans>
      </p>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragEnd={onDragEnd}
    >
      <Table>
        <Thead>
          <Tr>
            <Th className="sticky left-0 z-10 min-w-48 bg-card">
              <Trans>Part or Tool</Trans>
            </Th>
            {columns.map((column) => (
              <Th key={column.key} className="min-w-32">
                <span className="line-clamp-2">{column.label}</span>
              </Th>
            ))}
            <Th className="text-right">
              <Trans>Total</Trans>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {matrix.rows.map((row) => {
            const item = items.get(row.itemId);
            const kitId = row.via
              ? (items.get(row.via.kitItemId)?.readableIdWithRevision ?? "…")
              : null;
            return (
              <Tr key={row.key}>
                <Td
                  className={cn(
                    "sticky left-0 z-10 bg-card",
                    row.via && "pl-8"
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {row.entity === "tool" ? (
                      <LuWrench className="size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <LuPackage className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">
                        {item?.readableIdWithRevision ?? "…"}
                      </span>
                      {kitId ? (
                        <span className="truncate text-xs text-muted-foreground">
                          <Trans>via {kitId}</Trans>
                        </span>
                      ) : (
                        item?.name && (
                          <span className="truncate text-xs text-muted-foreground">
                            {item.name}
                          </span>
                        )
                      )}
                    </div>
                  </div>
                </Td>
                {columns.map((column) => (
                  <MatrixCell
                    key={column.key}
                    row={row}
                    column={column.key}
                    isDisabled={isDisabled}
                  />
                ))}
                <Td className="text-right text-sm tabular-nums">
                  {row.total ?? "—"}
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </DndContext>
  );
}

function MatrixCell({
  row,
  column,
  isDisabled
}: {
  row: WhereUsedRow;
  column: string;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const cell = row.cells.get(column);
  const id = `${row.key}|${column}`;
  const data: CellData = { rowKey: row.key, column, cell };
  const movable = !isDisabled && !!cell && cell.sources.length > 0;
  const drop = useDroppable({ id, data });
  const drag = useDraggable({ id, data, disabled: !movable });
  const dropping = drop.isOver && drop.active?.data.current?.rowKey === row.key;

  return (
    <Td
      ref={drop.setNodeRef}
      className={cn("align-top", dropping && "bg-accent")}
    >
      {cell && (
        <div
          ref={drag.setNodeRef}
          {...(movable ? { ...drag.attributes, ...drag.listeners } : {})}
          title={movable ? t`Drag to another operation` : undefined}
          className={cn(
            "flex max-w-48 flex-col items-start rounded-md bg-muted px-2 py-1",
            drag.isDragging && "opacity-50",
            movable && "cursor-grab touch-none"
          )}
        >
          <span className="text-sm tabular-nums">
            {cell.quantity}
            {row.unitOfMeasureCode ? ` ${row.unitOfMeasureCode}` : ""}
          </span>
          {cell.steps.length > 0 && (
            <span className="line-clamp-2 text-xs text-muted-foreground">
              {cell.steps.join(", ")}
            </span>
          )}
        </div>
      )}
    </Td>
  );
}
