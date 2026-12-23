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
import { LuPackage, LuWrench } from "react-icons/lu";
import {
  useLabels,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import {
  buildWhereUsed,
  cellDropKeys,
  type WhereUsedCell,
  type WhereUsedColumn,
  type WhereUsedRow
} from "./where-used";

const SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };

type CellData = {
  rowKey: string;
  column: WhereUsedColumn;
  cell?: WhereUsedCell;
};

const cellId = (rowKey: string, column: WhereUsedColumn) =>
  `${rowKey}|${column ?? ""}`;

/**
 * Every part and tool against the operations that use it, as the editor
 * holds them now. Drag a cell to another operation to move the lines it
 * stands for; the move is one undo step like any other.
 */
// Pinned like the item column, so the totals stay in view and the operation
// columns between them visibly scroll when the panel is narrow.
const TOTAL = "sticky right-0 z-10 border-l border-border bg-card text-right";

export function WhereUsed({ isDisabled }: { isDisabled: boolean }) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const model = useMethodEditor((s) => s.model);
  const head = useMethodEditor((s) => s.head);
  // The model changes in place: `version` renders the matrix again when it does.
  useMethodEditor((s) => s.version);
  const matrix = buildWhereUsed(model, head);
  const items = useLabels().items;
  const sensors = useSensors(
    useSensor(PointerSensor, SENSOR_OPTIONS),
    useSensor(KeyboardSensor)
  );

  // Parts on no operation are issued with the first one: they lead.
  const columns: { key: WhereUsedColumn; label: string }[] = [
    ...(matrix.hasNoOperation ? [{ key: null, label: t`No operation` }] : []),
    ...matrix.operations.map(({ key, order, description }) => ({
      key,
      label: description ? t`Op ${order} · ${description}` : t`Op ${order}`
    }))
  ];

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const from = active.data.current as CellData | undefined;
    const to = over?.data.current as CellData | undefined;
    if (!from?.cell || !to || from.rowKey !== to.rowKey) return;
    const keys = cellDropKeys(from.cell, from.column, to.column);
    if (keys.length > 0) store.getState().move(keys, { to: to.column });
  };

  if (matrix.rows.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        <Trans>No parts or tools on this method</Trans>
      </p>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto pb-6">
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragEnd={onDragEnd}
      >
        <Table>
          <Thead>
            <Tr>
              <Th className="sticky left-0 z-10 min-w-48 bg-card">
                <Trans>Part or tool</Trans>
              </Th>
              {columns.map((column) => (
                <Th key={column.key ?? ""} className="min-w-32">
                  <span className="line-clamp-2">{column.label}</span>
                </Th>
              ))}
              <Th className={TOTAL}>
                <Trans>Total</Trans>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {matrix.rows.map((row) => {
              const item = items[row.itemId];
              const kitId = row.via
                ? (items[row.via.kitItemId]?.readableIdWithRevision ?? "…")
                : null;
              const unit =
                row.unitOfMeasureCode ?? item?.unitOfMeasureCode ?? null;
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
                      key={column.key ?? ""}
                      row={row}
                      column={column.key}
                      unit={unit}
                      isDisabled={isDisabled}
                    />
                  ))}
                  <Td className={cn(TOTAL, "text-sm tabular-nums")}>
                    {row.total ?? "—"}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </DndContext>
    </div>
  );
}

function MatrixCell({
  row,
  column,
  unit,
  isDisabled
}: {
  row: WhereUsedRow;
  column: WhereUsedColumn;
  unit: string | null;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const cell = row.cells.get(column);
  const id = cellId(row.key, column);
  const data: CellData = { rowKey: row.key, column, cell };
  const movable = !isDisabled && !!cell && cell.sources.length > 0;
  const drop = useDroppable({ id, data });
  const drag = useDraggable({ id, data, disabled: !movable });
  const dropping = drop.isOver && drop.active?.data.current?.rowKey === row.key;

  return (
    <Td
      ref={drop.setNodeRef}
      // Its own space above and below: a card never touches the row's neighbours.
      className={cn("py-1.5 align-top", dropping && "bg-accent")}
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
            {unit ? ` ${unit}` : ""}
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
