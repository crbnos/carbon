// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, ToggleGroup, ToggleGroupItem } from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { memo, useCallback, useRef, useState } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuPlus,
  LuTriangleAlert
} from "react-icons/lu";
import { useSearchParams } from "react-router";
import { nextSelection, useSelection } from "./selection";
import {
  useChildren,
  useLabels,
  useMethodEditor,
  useOperationNumber,
  useRow,
  useRowChange,
  useRowIssues
} from "./state/hooks";
import type { RowKey } from "./state/model";
import { WhereUsed } from "./WhereUsed";

/** The columns of every row: name, work center, labor, unsaved change. Columns drop as the pane narrows. */
const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-x-3 @min-[40rem]:grid-cols-[minmax(0,1fr)_8rem_8.5rem_8.5rem]";
const WIDE = "hidden @min-[40rem]:block";
const EMPTY_OPEN = new Set<RowKey>();

const VIEW = "view";
const WHERE_USED = "where-used";
type ListView = "operations" | typeof WHERE_USED;

/** The list pane's view lives in the URL (`?view=where-used`), beside the selection. */
function useListView() {
  const [params, setParams] = useSearchParams();
  const view: ListView =
    params.get(VIEW) === WHERE_USED ? WHERE_USED : "operations";
  const setView = useCallback(
    (next: ListView) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next === WHERE_USED) out.set(VIEW, WHERE_USED);
          else out.delete(VIEW);
          return out;
        },
        { replace: true, preventScrollReset: true }
      ),
    [setParams]
  );
  return [view, setView] as const;
}

function ViewSwitch({
  view,
  onChange
}: {
  view: ListView;
  onChange: (view: ListView) => void;
}) {
  const { t } = useLingui();
  return (
    <ToggleGroup
      type="single"
      size="sm"
      value={view}
      // An empty value is a click on the pressed item: the view stays.
      onValueChange={(next) => next && onChange(next as ListView)}
      aria-label={t`List view`}
      className="shrink-0"
    >
      <ToggleGroupItem value="operations">
        <Trans>Operations</Trans>
      </ToggleGroupItem>
      <ToggleGroupItem value={WHERE_USED}>
        <Trans>Where used</Trans>
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

type RowHandlers = {
  onSelect: (key: RowKey, event: MouseEvent) => void;
  select: (keys: readonly RowKey[]) => void;
  onToggle: (key: RowKey) => void;
};

/**
 * Operations with their numbered steps, then the method's parts. Each
 * operation hangs one rail from its chevron through its steps to its add row.
 * Selection is in the URL; arrows move it, ←/→ fold an operation.
 */
export function MethodTree({
  isDisabled,
  onAddOperation,
  onAddMaterial,
  toolbar
}: {
  isDisabled: boolean;
  onAddOperation: () => void;
  onAddMaterial: () => void;
  toolbar: ReactNode;
}) {
  const { keys, selected, select } = useSelection();
  const operations = useChildren(null, "operation");
  const [closed, setClosed] = useState<ReadonlySet<RowKey>>(EMPTY_OPEN);
  // The handlers read the selection when they run, so rows keep their props.
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const selectRef = useRef(select);
  selectRef.current = select;
  const treeRef = useRef<HTMLDivElement>(null);

  const handlers = useRef<RowHandlers>({
    select: (next) => selectRef.current(next),
    onSelect: (key, event) =>
      selectRef.current(
        nextSelection(
          keysRef.current,
          key,
          event.metaKey || event.ctrlKey || event.shiftKey
        )
      ),
    onToggle: (key) =>
      setClosed((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      })
  }).current;

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const rows = treeRef.current
        ? [...treeRef.current.querySelectorAll<HTMLElement>("[data-tree-row]")]
        : [];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      if (at === -1) return;
      const key = rows[at]!.dataset.treeRow as RowKey;
      const move = (to: number) => {
        const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
        if (!row) return;
        row.focus();
        select([row.dataset.treeRow as RowKey]);
      };
      const isOperation = key.startsWith("operation:");
      switch (event.key) {
        case "ArrowDown":
          move(at + 1);
          break;
        case "ArrowUp":
          move(at - 1);
          break;
        case "Home":
          move(0);
          break;
        case "End":
          move(rows.length - 1);
          break;
        case "ArrowLeft":
        case "ArrowRight":
          if (!isOperation) return;
          if (closed.has(key) === (event.key === "ArrowRight"))
            handlers.onToggle(key);
          break;
        case "Enter":
          document.getElementById(INSPECTOR_ID)?.focus();
          break;
        default:
          return;
      }
      event.preventDefault();
    },
    [closed, handlers, select]
  );

  const tabStop = keys[0] ?? operations[0] ?? null;
  const [view, setView] = useListView();

  if (view === WHERE_USED) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-3 py-2">
          {toolbar}
          <ViewSwitch view={view} onChange={setView} />
        </div>
        <WhereUsed isDisabled={isDisabled} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 py-2">
        {toolbar}
        <ViewSwitch view={view} onChange={setView} />
        <button
          type="button"
          disabled={isDisabled}
          onClick={onAddOperation}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-accent disabled:opacity-50"
        >
          <LuPlus className="size-4" />
          <Trans>Add operation</Trans>
        </button>
      </div>
      <div
        className={cn(
          COLUMNS,
          "h-8 shrink-0 border-y border-border bg-muted/40 px-3 text-xs font-medium text-muted-foreground"
        )}
      >
        <span className="pl-7">
          <Trans>Operation, then its numbered steps</Trans>
        </span>
        <span className={WIDE}>
          <Trans>Work center</Trans>
        </span>
        <span className={cn(WIDE, "text-right")}>
          <Trans>Labor</Trans>
        </span>
        <span>
          <Trans>Unsaved change</Trans>
        </span>
      </div>
      <div
        ref={treeRef}
        role="tree"
        aria-multiselectable
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-auto pb-6"
      >
        {operations.map((opKey) => (
          <Operation
            key={opKey}
            opKey={opKey}
            open={!closed.has(opKey)}
            selected={selected}
            tabStop={tabStop}
            isDisabled={isDisabled}
            handlers={handlers}
          />
        ))}
        <Materials
          operations={operations}
          selected={selected}
          tabStop={tabStop}
          isDisabled={isDisabled}
          onAdd={onAddMaterial}
          handlers={handlers}
        />
      </div>
    </div>
  );
}

/** The editor pane's id, so Enter in the tree can move the focus to it. */
export const INSPECTOR_ID = "method-inspector";

const text = (value: unknown) =>
  typeof value === "string" ? value : value == null ? "" : String(value);

type BranchProps = {
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  isDisabled: boolean;
  handlers: RowHandlers;
};

const Operation = memo(function Operation({
  opKey,
  open,
  selected,
  tabStop,
  isDisabled,
  handlers
}: BranchProps & { opKey: RowKey; open: boolean }) {
  const { t } = useLingui();
  const row = useRow(opKey);
  const steps = useChildren(opKey, "step");
  const labels = useLabels();
  const create = useMethodEditor((s) => s.create);
  const number = useOperationNumber(opKey);
  if (!row) return null;
  const v = row.values;
  const outside = v.operationType === "Outside Processing";
  const where = outside
    ? (labels.supplierProcesses[text(v.operationSupplierProcessId)] ??
      t`Outside supplier`)
    : (labels.workCenters[text(v.workCenterId)] ?? "");
  const labor =
    !outside && v.laborTime != null && Number(v.laborTime) > 0
      ? `${v.laborTime} ${text(v.laborUnit)}`
      : "—";

  return (
    <div role="group">
      <TreeRow
        rowKey={opKey}
        label={text(v.description)}
        selected={selected.has(opKey)}
        tabStop={tabStop === opKey}
        onSelect={handlers.onSelect}
        className="h-10 border-t border-border bg-muted/30"
        expanded={open}
      >
        {open && (
          <span
            aria-hidden
            className="absolute top-[calc(50%+11px)] bottom-0 left-[1.3rem] w-px bg-muted-foreground/30"
          />
        )}
        <span className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t`Hide steps` : t`Show steps`}
            onClick={() => handlers.onToggle(opKey)}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted"
          >
            {open ? (
              <LuChevronDown className="size-4" />
            ) : (
              <LuChevronRight className="size-4" />
            )}
          </button>
          <span className="shrink-0 rounded border border-border bg-card px-1.5 font-mono text-[11px] font-semibold text-muted-foreground">
            <Trans>Op {number}</Trans>
          </span>
          <span className="truncate font-semibold">{text(v.description)}</span>
          <span className="shrink-0 text-xs text-muted-foreground @max-[30rem]:hidden">
            <Plural value={steps.length} one="# step" other="# steps" />
          </span>
        </span>
        <span className={cn(WIDE, "truncate text-sm text-muted-foreground")}>
          {where}
        </span>
        <span
          title={labor}
          className={cn(WIDE, "truncate text-right text-sm tabular-nums")}
        >
          {labor}
        </span>
        <ChangeMark rowKey={opKey} />
      </TreeRow>
      {open && (
        <>
          {steps.map((stepKey, index) => (
            <Step
              key={stepKey}
              stepKey={stepKey}
              number={index + 1}
              selected={selected.has(stepKey)}
              tabStop={tabStop === stepKey}
              onSelect={handlers.onSelect}
            />
          ))}
          <button
            type="button"
            disabled={isDisabled}
            onClick={() => {
              const key = create({
                entity: "step",
                parent: opKey,
                fields: { name: t`New step`, type: "Task" }
              });
              if (key) handlers.select([key]);
            }}
            className="relative flex h-8 w-full items-center gap-2 pl-[2.6rem] text-left text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <span
              aria-hidden
              className="absolute top-0 bottom-1/2 left-[1.3rem] w-px bg-muted-foreground/30"
            />
            <span
              aria-hidden
              className="absolute top-1/2 left-3 grid size-5 -translate-y-1/2 place-items-center rounded-full border border-dashed border-muted-foreground/50 bg-card"
            >
              <LuPlus className="size-3" />
            </span>
            <Trans>
              Add step {steps.length + 1} to Op {number}
            </Trans>
          </button>
        </>
      )}
    </div>
  );
});

const Step = memo(function Step({
  stepKey,
  number,
  selected,
  tabStop,
  onSelect
}: {
  stepKey: RowKey;
  number: number;
  selected: boolean;
  tabStop: boolean;
  onSelect: RowHandlers["onSelect"];
}) {
  const row = useRow(stepKey);
  if (!row) return null;
  return (
    <TreeRow
      rowKey={stepKey}
      label={text(row.values.name)}
      selected={selected}
      tabStop={tabStop}
      onSelect={onSelect}
      className="h-9"
    >
      <span
        aria-hidden
        className="absolute top-0 bottom-0 left-[1.3rem] w-px bg-muted-foreground/30"
      />
      <span
        aria-hidden
        className={cn(
          "absolute top-1/2 left-3 grid size-5 -translate-y-1/2 place-items-center rounded-full border font-mono text-[10.5px] font-semibold",
          selected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/40 bg-card text-muted-foreground"
        )}
      >
        {number}
      </span>
      <span className="flex min-w-0 items-center gap-2 pl-[1.9rem]">
        <span className="truncate">{text(row.values.name)}</span>
        <span className="shrink-0 text-xs text-muted-foreground @max-[30rem]:hidden">
          · {text(row.values.type)}
        </span>
      </span>
      <span className={WIDE} />
      <span className={WIDE} />
      <ChangeMark rowKey={stepKey} />
    </TreeRow>
  );
});

/** The method's parts: those issued to the whole method, then each operation's. */
function Materials({
  operations,
  selected,
  tabStop,
  isDisabled,
  onAdd,
  handlers
}: Omit<BranchProps, "handlers"> & {
  operations: readonly RowKey[];
  onAdd: () => void;
  handlers: RowHandlers;
}) {
  const unplaced = useChildren(null, "material");
  return (
    <section className="mt-4">
      <div className="flex items-center gap-2 px-3 pb-2">
        <h3 className="text-sm font-semibold">
          <Trans>Materials</Trans>
        </h3>
        <span className="flex-1" />
        <button
          type="button"
          disabled={isDisabled}
          onClick={onAdd}
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-sm hover:bg-accent disabled:opacity-50"
        >
          <LuPlus className="size-4" />
          <Trans>Add material</Trans>
        </button>
      </div>
      {unplaced.map((key) => (
        <Material
          key={key}
          materialKey={key}
          at={null}
          selected={selected.has(key)}
          tabStop={tabStop === key}
          onSelect={handlers.onSelect}
        />
      ))}
      {operations.map((opKey) => (
        <OperationMaterials
          key={opKey}
          opKey={opKey}
          selected={selected}
          tabStop={tabStop}
          onSelect={handlers.onSelect}
        />
      ))}
    </section>
  );
}

function OperationMaterials({
  opKey,
  selected,
  tabStop,
  onSelect
}: {
  opKey: RowKey;
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  onSelect: RowHandlers["onSelect"];
}) {
  const materials = useChildren(opKey, "material");
  const at = useOperationNumber(opKey);
  return materials.map((key) => (
    <Material
      key={key}
      materialKey={key}
      at={at}
      selected={selected.has(key)}
      tabStop={tabStop === key}
      onSelect={onSelect}
    />
  ));
}

const Material = memo(function Material({
  materialKey,
  at,
  selected,
  tabStop,
  onSelect
}: {
  materialKey: RowKey;
  at: string | null;
  selected: boolean;
  tabStop: boolean;
  onSelect: RowHandlers["onSelect"];
}) {
  const { t } = useLingui();
  const row = useRow(materialKey);
  const labels = useLabels();
  if (!row) return null;
  const item = labels.items[text(row.values.itemId)];
  return (
    <TreeRow
      rowKey={materialKey}
      label={item?.readableIdWithRevision ?? t`Choose a part`}
      selected={selected}
      tabStop={tabStop}
      onSelect={onSelect}
      className="h-9 border-t border-border"
    >
      <span className="flex min-w-0 items-center gap-2 pl-1">
        <span className="shrink-0 font-mono text-xs">
          {item?.readableIdWithRevision ?? t`Choose a part`}
        </span>
        <span className="truncate text-sm text-muted-foreground">
          {item?.name}
        </span>
      </span>
      <span className={cn(WIDE, "truncate text-sm text-muted-foreground")}>
        {at === null ? t`Whole method` : t`Op ${at}`}
      </span>
      <span className={cn(WIDE, "text-right text-sm tabular-nums")}>
        {text(row.values.quantity)} {text(row.values.unitOfMeasureCode)}
      </span>
      <ChangeMark rowKey={materialKey} />
    </TreeRow>
  );
});

/**
 * A focusable row. The row selects on click; its own buttons keep their
 * clicks. Only one row is in the tab order.
 */
function TreeRow({
  rowKey,
  label,
  selected,
  tabStop,
  onSelect,
  expanded,
  className,
  children
}: {
  rowKey: RowKey;
  /** The row's name alone, so it can be found by name: the cells around it say more. */
  label: string;
  selected: boolean;
  tabStop: boolean;
  onSelect: RowHandlers["onSelect"];
  expanded?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the tree container handles the keys for every row
    <div
      role="treeitem"
      aria-label={label}
      aria-selected={selected}
      aria-expanded={expanded}
      data-tree-row={rowKey}
      tabIndex={tabStop ? 0 : -1}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        onSelect(rowKey, event);
      }}
      className={cn(
        COLUMNS,
        "relative cursor-pointer px-3 outline-none select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        selected &&
          "bg-accent before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-primary",
        className
      )}
    >
      {children}
    </div>
  );
}

/** What changed in a row, in words, in the colour of its key chip. */
function ChangeMark({ rowKey }: { rowKey: RowKey }) {
  const change = useRowChange(rowKey);
  const issues = useRowIssues(rowKey);
  const edited = useMethodEditor((s) => s.model.edits.get(rowKey)?.size ?? 0);
  const movedFrom = useMethodEditor((s) => {
    const base = s.model.rows.get(rowKey)?.baseParent;
    return base ? text(s.model.rows.get(base)?.data.order) : null;
  });
  const blocked = issues.refusals.length > 0;
  return (
    <span className="flex min-w-0 flex-col text-xs font-medium leading-tight">
      {change.isNew ? (
        <Mark tone="text-emerald-600">
          <Trans>New</Trans>
        </Mark>
      ) : change.moved ? (
        <Mark tone="text-amber-600">
          {movedFrom ? (
            <Trans>Moved from Op {movedFrom}</Trans>
          ) : (
            <Trans>Moved</Trans>
          )}
        </Mark>
      ) : change.edited ? (
        <Mark tone="text-blue-600">
          <Plural value={edited} one="# field edited" other="# fields edited" />
        </Mark>
      ) : null}
      {blocked && (
        <span className="flex items-center gap-1 text-destructive">
          <LuTriangleAlert className="size-3.5 shrink-0" />
          <Trans>Can't be saved</Trans>
        </span>
      )}
    </span>
  );
}

function Mark({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={cn("flex items-center gap-1.5 truncate", tone)}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** The list collapsed to a slice: operation numbers that select, with a dot on each that has unsaved changes. */
export function TreeSlice() {
  const operations = useChildren(null, "operation");
  const { primary, select } = useSelection();
  const current = useMethodEditor((s) =>
    primary === null || primary.startsWith("operation:")
      ? primary
      : (s.model.parent.get(primary) ?? null)
  );
  return operations.map((opKey) => (
    <SliceOperation
      key={opKey}
      opKey={opKey}
      current={opKey === current}
      onSelect={() => select([opKey])}
    />
  ));
}

function SliceOperation({
  opKey,
  current,
  onSelect
}: {
  opKey: RowKey;
  current: boolean;
  onSelect: () => void;
}) {
  const row = useRow(opKey);
  const change = useRowChange(opKey);
  const order = useOperationNumber(opKey);
  if (!row) return null;
  const changed = change.isNew || change.edited || change.moved;
  return (
    <button
      type="button"
      onClick={onSelect}
      title={`${order} · ${text(row.values.description)}`}
      className={cn(
        "relative h-7 w-9 shrink-0 rounded-md font-mono text-[11px] font-semibold",
        current
          ? "bg-primary text-primary-foreground"
          : "text-muted-foreground hover:bg-card"
      )}
    >
      {order}
      {changed && (
        <span
          aria-hidden
          className="absolute top-1 right-1 size-1.5 rounded-full bg-blue-600"
        />
      )}
    </button>
  );
}
