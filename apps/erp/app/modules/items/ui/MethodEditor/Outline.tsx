// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton
} from "@carbon/react";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import {
  LuArrowRightLeft,
  LuChevronRight,
  LuCopy,
  LuEllipsisVertical,
  LuGripVertical,
  LuHammer,
  LuListChecks,
  LuPackage,
  LuPlus,
  LuSlidersHorizontal,
  LuTrash
} from "react-icons/lu";
import { useItems } from "~/stores";
import type { MethodNewRowEntity } from "../../items.models";
import { METHOD_ROOT_TABLES, type MethodRefusal } from "../../items.utils";
import type { NewRowTarget } from "./AddRowDialog";
import type { RowMark } from "./apply-changes";
import {
  useMethodEditor,
  useMethodEditorApi,
  useMethodEditorPanels
} from "./context";
import {
  buildOutline,
  dropChange,
  duplicateStepChanges,
  type OutlineOperation,
  type OutlineRow
} from "./outline";
import {
  OperationFields,
  ParameterFields,
  PartFields,
  StepFields,
  ToolFields
} from "./RowFields";

const MARK_VARIANT = {
  added: "green",
  changed: "blue",
  moved: "purple",
  deleted: "red"
} as const;

const SENSOR_OPTIONS = {
  activationConstraint: { distance: 4 }
};
const KEYBOARD_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

type OutlineActions = {
  isDisabled: boolean;
  onAdd: (target: NewRowTarget) => void;
  onMoveToOperation: (key: string) => void;
};

/**
 * The whole method as one list: operations in order, each opening into its
 * fields and its steps, tools, parameters and parts. Every edit, drag and
 * delete goes to the editor's changes; nothing is saved until review.
 */
export function Outline(props: OutlineActions) {
  const store = useMethodEditorApi();
  const working = useMethodEditor((s) => s.working);
  const rootType = useMethodEditor((s) => s.root.type);
  const outline = useMemo(
    () => buildOutline(working, METHOD_ROOT_TABLES[rootType].materialOperation),
    [working, rootType]
  );
  const refusals = useMemo(() => {
    const byKey = new Map<string, MethodRefusal[]>();
    for (const refusal of working.refusals) {
      byKey.set(refusal.key, [...(byKey.get(refusal.key) ?? []), refusal]);
    }
    return byKey;
  }, [working.refusals]);
  const sensors = useSensors(
    useSensor(PointerSensor, SENSOR_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_OPTIONS)
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    const change = dropChange(outline, String(active.id), String(over.id));
    if (change) store.getState().apply([change]);
  };

  return (
    <div className="flex flex-col">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
      >
        <SortableContext
          items={outline.operations.map((op) => op.key)}
          strategy={verticalListSortingStrategy}
          disabled={props.isDisabled}
        >
          <ul className="flex flex-col gap-2">
            {outline.operations.map((operation, index) => (
              <OperationRow
                key={operation.key}
                operation={operation}
                index={index + 1}
                refusals={refusals}
                {...props}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      {outline.operations.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          <Trans>No operations yet. Add one to start the method.</Trans>
        </p>
      )}
      {outline.unassignedParts.length > 0 && (
        <section className="mt-4 flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            <Trans>Parts issued to the whole method</Trans>
          </h3>
          <ul className="flex flex-col gap-1">
            {outline.unassignedParts.map((part) => (
              <PartRow
                key={part.key}
                part={part}
                refusals={refusals}
                {...props}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function MarkBadge({ mark }: { mark?: RowMark }) {
  const { t } = useLingui();
  if (!mark) return null;
  const labels: Record<RowMark, string> = {
    added: t`New`,
    changed: t`Changed`,
    moved: t`Moved`,
    deleted: t`Deleted`
  };
  return (
    <Badge variant={MARK_VARIANT[mark]} className="shrink-0">
      {labels[mark]}
    </Badge>
  );
}

function RefusalText({ refusals }: { refusals?: MethodRefusal[] }) {
  if (!refusals?.length) return null;
  return (
    <ul className="px-3 pb-2 text-xs text-red-600 dark:text-red-400">
      {refusals.map((refusal) => (
        <li key={`${refusal.code}:${refusal.message}`}>{refusal.message}</li>
      ))}
    </ul>
  );
}

/** Opens and closes a row; the open rows are the user's own UI state. */
function useOpenRows() {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return [open, toggle] as const;
}

type RowShellProps = {
  row: OutlineRow;
  title: ReactNode;
  subtitle?: ReactNode;
  badges?: ReactNode;
  isOpen: boolean;
  onToggle: () => void;
  menu: ReactNode;
  refusals?: MethodRefusal[];
  sortable?: ReturnType<typeof useSortable>;
  /** Shown under the title whether the row is open or not. */
  summary?: ReactNode;
  children?: ReactNode;
  className?: string;
};

function RowShell({
  row,
  title,
  subtitle,
  badges,
  isOpen,
  onToggle,
  menu,
  refusals,
  sortable,
  summary,
  children,
  className
}: RowShellProps) {
  const { t } = useLingui();
  const deleted = row.mark === "deleted";
  return (
    <li
      ref={sortable?.setNodeRef}
      style={
        sortable && {
          transform: CSS.Translate.toString(sortable.transform),
          transition: sortable.transition
        }
      }
      className={cn(
        "@container rounded-lg border border-border bg-card",
        sortable?.isDragging && "relative z-10 opacity-80 shadow-md",
        refusals?.length && "border-red-500/40",
        className
      )}
    >
      <div className="flex min-h-10 items-center gap-2 px-2">
        {sortable ? (
          <button
            type="button"
            className="shrink-0 cursor-grab touch-none text-muted-foreground disabled:cursor-default disabled:opacity-40"
            aria-label={t`Drag to reorder`}
            {...sortable.attributes}
            {...sortable.listeners}
          >
            <LuGripVertical className="size-4" />
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isOpen}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left"
        >
          <LuChevronRight
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              isOpen && "rotate-90"
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              className={cn(
                "w-full truncate text-sm font-medium",
                deleted && "text-muted-foreground line-through"
              )}
            >
              {title}
            </span>
            {subtitle && (
              <span className="w-full truncate text-xs text-muted-foreground">
                {subtitle}
              </span>
            )}
          </span>
        </button>
        <MarkBadge mark={row.mark} />
        <span className="flex shrink-0 items-center justify-end gap-1">
          {badges}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              aria-label={t`More`}
              icon={<LuEllipsisVertical />}
              variant="ghost"
              isDisabled={deleted}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[200px]">
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {summary && !deleted && <div className="px-3 pb-2">{summary}</div>}
      <RefusalText refusals={refusals} />
      {isOpen && !deleted && (
        <div className="border-t border-border px-3">{children}</div>
      )}
    </li>
  );
}

function DeleteItem({
  entity,
  row,
  isDisabled
}: {
  entity: string;
  row: OutlineRow;
  isDisabled: boolean;
}) {
  const store = useMethodEditorApi();
  return (
    <DropdownMenuItem
      destructive
      disabled={isDisabled}
      onClick={() =>
        store.getState().apply([
          {
            op: "delete",
            entity: entity as "operation",
            lineageId: row.row.lineageId
          }
        ])
      }
    >
      <DropdownMenuIcon icon={<LuTrash />} />
      <Trans>Delete</Trans>
    </DropdownMenuItem>
  );
}

const hours = (value: unknown) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function OperationRow({
  operation,
  index,
  refusals,
  isDisabled,
  onAdd,
  onMoveToOperation
}: OutlineActions & {
  operation: OutlineOperation;
  index: number;
  refusals: Map<string, MethodRefusal[]>;
}) {
  const { t } = useLingui();
  const { operation: OperationPanel, operationSummary: OperationSummary } =
    useMethodEditorPanels();
  const sortable = useSortable({ id: operation.key, disabled: isDisabled });
  const [open, toggle] = useOpenRows();
  const { row } = operation;
  const lineageId = row.lineageId;
  const add = (entity: MethodNewRowEntity) => () =>
    onAdd({ entity, operationLineageId: lineageId });
  const times = (
    [
      ["setupTime", "setupUnit"],
      ["laborTime", "laborUnit"],
      ["machineTime", "machineUnit"]
    ] as const
  ).filter(([time]) => hours(row[time]) > 0);
  const live = (rows: OutlineRow[]) =>
    rows.filter((r) => r.mark !== "deleted").length;

  return (
    <RowShell
      row={operation}
      sortable={sortable}
      summary={
        OperationSummary && operation.mark !== "added" ? (
          <OperationSummary row={row} />
        ) : null
      }
      isOpen={open.has(operation.key)}
      onToggle={() => toggle(operation.key)}
      refusals={refusals.get(lineageId)}
      title={
        <>
          {/* The number orders the rows; the row is named by its description. */}
          <span aria-hidden className="mr-2 tabular-nums text-muted-foreground">
            {index}
          </span>
          <span>{(row.description as string) || t`Untitled operation`}</span>
        </>
      }
      subtitle={row.operationType as string}
      badges={
        <>
          {/* The title keeps the room on a narrow pane; the fields repeat the times. */}
          <span className="hidden gap-1 @lg:flex">
            {times.map(([time, unit]) => (
              <Badge key={time} variant="secondary">
                {String(row[time])} {String(row[unit] ?? "")}
              </Badge>
            ))}
          </span>
          {operation.steps.length > 0 && (
            <Badge variant="secondary">
              <LuListChecks className="mr-1 size-3" />
              {live(operation.steps)}
            </Badge>
          )}
          {operation.parts.length > 0 && (
            <Badge variant="secondary">
              <LuPackage className="mr-1 size-3" />
              {live(operation.parts)}
            </Badge>
          )}
        </>
      }
      menu={
        <>
          <DropdownMenuItem disabled={isDisabled} onClick={add("step")}>
            <DropdownMenuIcon icon={<LuListChecks />} />
            <Trans>Add Step</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isDisabled} onClick={add("tool")}>
            <DropdownMenuIcon icon={<LuHammer />} />
            <Trans>Add Tool</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isDisabled} onClick={add("parameter")}>
            <DropdownMenuIcon icon={<LuSlidersHorizontal />} />
            <Trans>Add Parameter</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isDisabled} onClick={add("material")}>
            <DropdownMenuIcon icon={<LuPackage />} />
            <Trans>Add Part</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DeleteItem
            entity="operation"
            row={operation}
            isDisabled={isDisabled}
          />
        </>
      }
    >
      <OperationFields row={row} isDisabled={isDisabled} />
      <ChildList
        title={t`Steps`}
        addLabel={t`Add Step`}
        onAdd={isDisabled ? undefined : add("step")}
        empty={operation.steps.length === 0}
      >
        <SortableContext
          items={operation.steps.map((s) => s.key)}
          strategy={verticalListSortingStrategy}
          disabled={isDisabled}
        >
          {operation.steps.map((step) => (
            <StepRow
              key={step.key}
              step={step}
              refusals={refusals}
              isDisabled={isDisabled}
              onAdd={onAdd}
              onMoveToOperation={onMoveToOperation}
            />
          ))}
        </SortableContext>
      </ChildList>
      <ChildList
        title={t`Tools`}
        addLabel={t`Add Tool`}
        onAdd={isDisabled ? undefined : add("tool")}
        empty={operation.tools.length === 0}
      >
        {operation.tools.map((tool) => (
          <LeafRow
            key={tool.key}
            entity="tool"
            row={tool}
            refusals={refusals}
            isDisabled={isDisabled}
          />
        ))}
      </ChildList>
      <ChildList
        title={t`Parameters`}
        addLabel={t`Add Parameter`}
        onAdd={isDisabled ? undefined : add("parameter")}
        empty={operation.parameters.length === 0}
      >
        {operation.parameters.map((parameter) => (
          <LeafRow
            key={parameter.key}
            entity="parameter"
            row={parameter}
            refusals={refusals}
            isDisabled={isDisabled}
          />
        ))}
      </ChildList>
      <ChildList
        title={t`Parts`}
        addLabel={t`Add Part`}
        onAdd={isDisabled ? undefined : add("material")}
        empty={operation.parts.length === 0}
      >
        {operation.parts.map((part) => (
          <PartRow
            key={part.key}
            part={part}
            refusals={refusals}
            isDisabled={isDisabled}
            onAdd={onAdd}
            onMoveToOperation={onMoveToOperation}
          />
        ))}
      </ChildList>
      {OperationPanel && operation.mark !== "added" && (
        <OperationPanel row={row} />
      )}
    </RowShell>
  );
}

function ChildList({
  title,
  addLabel,
  onAdd,
  empty,
  children
}: {
  title: string;
  addLabel: string;
  onAdd?: () => void;
  empty: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1 pb-3">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
        {onAdd && (
          <IconButton
            aria-label={addLabel}
            icon={<LuPlus />}
            variant="ghost"
            size="sm"
            onClick={onAdd}
          />
        )}
      </div>
      {empty ? (
        <p className="text-xs text-muted-foreground">
          <Trans>None</Trans>
        </p>
      ) : (
        <ul className="flex flex-col gap-1">{children}</ul>
      )}
    </section>
  );
}

function StepRow({
  step,
  refusals,
  isDisabled,
  onMoveToOperation
}: OutlineActions & {
  step: OutlineRow;
  refusals: Map<string, MethodRefusal[]>;
}) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const { step: StepPanel } = useMethodEditorPanels();
  const sortable = useSortable({ id: step.key, disabled: isDisabled });
  const [open, toggle] = useOpenRows();
  return (
    <RowShell
      row={step}
      sortable={sortable}
      isOpen={open.has(step.key)}
      onToggle={() => toggle(step.key)}
      refusals={refusals.get(step.row.lineageId)}
      title={(step.row.name as string) || t`Untitled step`}
      badges={
        step.row.type ? (
          <Badge variant="secondary">{String(step.row.type)}</Badge>
        ) : null
      }
      menu={
        <>
          <DropdownMenuItem
            disabled={isDisabled}
            onClick={() => onMoveToOperation(step.key)}
          >
            <DropdownMenuIcon icon={<LuArrowRightLeft />} />
            <Trans>Move to Operation</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isDisabled}
            onClick={() => {
              const { working, apply } = store.getState();
              apply(
                duplicateStepChanges(
                  working,
                  step.row.lineageId,
                  (name) => t`${name} (copy)`,
                  () => `lin_${nanoid()}`
                )
              );
            }}
          >
            <DropdownMenuIcon icon={<LuCopy />} />
            <Trans>Duplicate</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DeleteItem entity="step" row={step} isDisabled={isDisabled} />
        </>
      }
    >
      <StepFields row={step.row} isDisabled={isDisabled} />
      {StepPanel && step.mark !== "added" && <StepPanel row={step.row} />}
    </RowShell>
  );
}

/** Names of the items the method's rows name, from the company's item list. */
export function useItemNames() {
  const [items] = useItems();
  return useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
}

function LeafRow({
  entity,
  row,
  refusals,
  isDisabled
}: {
  entity: "tool" | "parameter";
  row: OutlineRow;
  refusals: Map<string, MethodRefusal[]>;
  isDisabled: boolean;
}) {
  const items = useItemNames();
  const [open, toggle] = useOpenRows();
  const tool = entity === "tool" ? items.get(row.row.toolId as string) : null;
  return (
    <RowShell
      row={row}
      isOpen={open.has(row.key)}
      onToggle={() => toggle(row.key)}
      refusals={refusals.get(row.row.lineageId)}
      title={
        entity === "tool"
          ? (tool?.readableIdWithRevision ?? "…")
          : String(row.row.key ?? "")
      }
      subtitle={entity === "tool" ? tool?.name : String(row.row.value ?? "")}
      badges={
        entity === "tool" ? (
          <Badge variant="secondary">{String(row.row.quantity ?? "")}</Badge>
        ) : null
      }
      menu={<DeleteItem entity={entity} row={row} isDisabled={isDisabled} />}
    >
      {entity === "tool" ? (
        <ToolFields row={row.row} isDisabled={isDisabled} />
      ) : (
        <ParameterFields row={row.row} isDisabled={isDisabled} />
      )}
    </RowShell>
  );
}

function PartRow({
  part,
  refusals,
  isDisabled,
  onMoveToOperation
}: OutlineActions & {
  part: OutlineRow;
  refusals: Map<string, MethodRefusal[]>;
}) {
  const items = useItemNames();
  const [open, toggle] = useOpenRows();
  const item = items.get(part.row.itemId as string);
  return (
    <RowShell
      row={part}
      isOpen={open.has(part.key)}
      onToggle={() => toggle(part.key)}
      refusals={refusals.get(part.row.lineageId)}
      title={item?.readableIdWithRevision ?? "…"}
      subtitle={item?.name}
      badges={
        <>
          {part.row.kit === true && (
            <Badge variant="secondary">
              <Trans>Kit</Trans>
            </Badge>
          )}
          <Badge variant="secondary">
            {String(part.row.quantity ?? "")}{" "}
            {String(part.row.unitOfMeasureCode ?? "")}
          </Badge>
        </>
      }
      menu={
        <>
          <DropdownMenuItem
            disabled={isDisabled}
            onClick={() => onMoveToOperation(part.key)}
          >
            <DropdownMenuIcon icon={<LuArrowRightLeft />} />
            <Trans>Move to Operation</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DeleteItem entity="material" row={part} isDisabled={isDisabled} />
        </>
      }
    >
      <PartFields row={part.row} isDisabled={isDisabled} />
    </RowShell>
  );
}
