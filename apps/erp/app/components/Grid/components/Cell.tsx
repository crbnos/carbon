// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { cn, Td } from "@carbon/react";
import type { Cell as CellType } from "@tanstack/react-table";
import { flexRender } from "@tanstack/react-table";
import { memo, useState } from "react";
import { LuPencil } from "react-icons/lu";
import type { EditableTableCellComponent } from "~/components/Editable";
import { getAccessorKey } from "~/components/Grid/utils";
import { CellContent } from "~/components/Table/components/CellContent";
import { getColumnLabel } from "~/components/Table/utils";
import { useMovingCellRef } from "~/hooks";

const logger = getLogger("erp", "cell");

type CellProps<T> = {
  cell: CellType<T, unknown>;
  columnIndex: number;
  editableComponents?: Record<string, EditableTableCellComponent<T>>;
  editedCells?: string[];
  isEditing: boolean;
  isSelected: boolean;
  onClick?: () => void;
  onUpdate?: (updates: Record<string, unknown>) => void;
};

const Cell = <T extends object>({
  cell,
  columnIndex,
  editableComponents,
  editedCells,
  isEditing,
  isSelected,
  onClick,
  onUpdate
}: CellProps<T>) => {
  const { ref, tabIndex, onFocus } = useMovingCellRef(isSelected);
  const [hasError, setHasError] = useState(false);
  const accessorKey = getAccessorKey(cell.column.columnDef);

  const wasEdited =
    !!editedCells && !!accessorKey && editedCells.includes(accessorKey);

  const hasEditableTableCellComponent =
    accessorKey !== undefined &&
    editableComponents &&
    accessorKey in editableComponents;

  const editableCell = hasEditableTableCellComponent
    ? editableComponents?.[accessorKey]
    : null;

  // Inline-editable cells render as plain text until clicked; surface a subtle
  // pencil on hover so users can tell the value is editable.
  const showEditAffordance = hasEditableTableCellComponent && !isSelected;

  return (
    <Td
      className={cn(
        "group/cell relative border-r border-border px-4 py-2 whitespace-nowrap text-sm outline-none",
        wasEdited && "bg-yellow-100 dark:bg-yellow-900",
        !hasEditableTableCellComponent && "bg-muted/50",
        hasError && "ring-inset ring-2 ring-red-500",
        // Only ring editable cells — a ring on a read-only cell wrongly signals
        // it can be edited.
        isSelected &&
          hasEditableTableCellComponent &&
          "!ring-inset !ring-2 !ring-ring",
        isSelected && hasEditableTableCellComponent && "!bg-background"
      )}
      ref={ref}
      data-row={cell.row.index}
      data-column={columnIndex}
      // The grid is an ARIA grid (Grid.tsx): say which cell is selected and
      // which ones cannot be edited.
      role="gridcell"
      aria-selected={isSelected}
      aria-readonly={hasEditableTableCellComponent ? undefined : true}
      tabIndex={tabIndex}
      onClick={onClick}
      onFocus={onFocus}
    >
      {isSelected && isEditing && hasEditableTableCellComponent ? (
        <div className="mx-[-0.65rem] my-[-0.25rem]">
          {hasEditableTableCellComponent
            ? flexRender(editableCell, {
                accessorKey,
                label: getColumnLabel(cell.column.columnDef),
                value: cell.renderValue(),
                row: cell.row.original,
                onUpdate: onUpdate
                  ? onUpdate
                  : () => logger.error("No update function provided"),
                onError: () => {
                  setHasError(true);
                }
              })
            : null}
        </div>
      ) : (
        <div ref={ref}>
          <CellContent cell={cell} />
          {showEditAffordance && (
            <LuPencil
              aria-hidden
              className="pointer-events-none absolute right-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/cell:opacity-60"
            />
          )}
        </div>
      )}
    </Td>
  );
};

const MemoizedCell = memo(
  Cell,
  (prev, next) =>
    next.isSelected === prev.isSelected &&
    next.isEditing === prev.isEditing &&
    next.cell.getValue() === prev.cell.getValue() &&
    next.cell.getContext() === prev.cell.getContext()
) as typeof Cell;

export default MemoizedCell;
