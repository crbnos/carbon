// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ClientOnly, cn, ToggleGroup, ToggleGroupItem } from "@carbon/react";
import {
  type Active,
  type Announcements,
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  type DragMoveEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import {
  LuChevronDown,
  LuChevronRight,
  LuGripVertical,
  LuHammer,
  LuPackage,
  LuPlus,
  LuTriangleAlert
} from "react-icons/lu";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { POINTER_SENSOR_OPTIONS } from "~/utils/drag-sensors";
import { path } from "~/utils/path";
import { MethodFlow } from "./MethodFlow";
import { nextSelection, useSelection } from "./selection";
import {
  useChildren,
  useLabels,
  useLinkQuantity,
  useListedRows,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useRow,
  useRowChange,
  useRowIssues
} from "./state/hooks";
import {
  afterForDrop,
  type DropAt,
  EMPTY_KEYS,
  groupKey,
  type MethodModel,
  type MovableEntity,
  type RowKey,
  type RowPlace,
  rowsListedUnder
} from "./state/model";
import { WhereUsed } from "./WhereUsed";

/**
 * One grid for the whole list: the name, then a part's or tool's place and
 * quantity, then the unsaved change. Every row lays its cells on these tracks
 * (`ROW`), so the side columns are as wide as their widest cell, and nothing
 * when no row fills them: the name takes the rest.
 */
const GRID = "grid grid-cols-[minmax(0,1fr)_auto_auto] content-start";
/** A row or a group of rows on the list's columns. */
const ROW = "col-span-full grid grid-cols-subgrid items-center";
/** A name with no place or quantity beside it takes that column too. */
const NAME = "col-span-2 min-w-0";
/** The unsaved change keeps its column whatever the row shows before it. */
const CHANGE = "col-start-3 pl-3";
/** A part's or tool's place and quantity: dropped on a narrow pane. */
const META =
  "flex items-center justify-end gap-3 pl-3 text-sm text-muted-foreground @max-[30rem]:hidden";
/** Each row's left: the drag grip's own space, clear of the selection bar and the rails. */
const GUTTER = "pl-5 pr-3";
/** An operation's rail, through its chevron, its steps and its add row. */
const RAIL = "absolute left-[1.8rem] w-px bg-muted-foreground/30";
/** A step's circle or a part's mark, centred on the rail. */
const NODE = "absolute top-1/2 left-5 grid size-5 -translate-y-1/2";
const EMPTY_OPEN = new Set<RowKey>();

const VIEW = "view";
const WHERE_USED = "where-used";
const FLOW = "flow";
type ListView = "operations" | typeof WHERE_USED | typeof FLOW;
const LIST_VIEWS: readonly string[] = [WHERE_USED, FLOW];

/** The list pane's view lives in the URL (`?view=where-used`, `?view=flow`), beside the selection. */
function useListView() {
  const [params, setParams] = useSearchParams();
  const raw = params.get(VIEW);
  const view: ListView =
    raw && LIST_VIEWS.includes(raw) ? (raw as ListView) : "operations";
  const setView = useCallback(
    (next: ListView) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next === "operations") out.delete(VIEW);
          else out.set(VIEW, next);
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
      <ToggleGroupItem value={FLOW}>
        <Trans>Flow</Trans>
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

type RowHandlers = {
  onSelect: (key: RowKey, event: MouseEvent) => void;
  select: (keys: readonly RowKey[]) => void;
  onToggle: (key: RowKey) => void;
};

/* ----------------------------------------------------------------------------
 * Drag and drop: an operation or step is dropped before or after a sibling, or
 * into a place (an operation, the end of its steps). A part or tool is dropped
 * on a step (linked to it), beside another (under the same step), on an
 * operation (under no step) or on the whole method. Each drop is one `move`
 * or `place`, so one change and one undo step.
 * -------------------------------------------------------------------------- */

const entityOf = (key: RowKey) =>
  key.slice(0, key.indexOf(":")) as MovableEntity;

type DragData = {
  entity: MovableEntity;
  label: string;
  /** The step a part or tool is listed under. */
  step: RowKey | null;
};

/** What a drop place takes: `between` the kinds it lists, beside its row; `into` the kinds it lists, each first or last. */
type DropTarget =
  | {
      kind: "between";
      key: RowKey;
      takes: readonly MovableEntity[];
      /** The step a part or tool row is listed under: what is dropped beside it goes there too. */
      step: RowKey | null;
    }
  | {
      kind: "into";
      parent: RowKey | null;
      at: Partial<Record<MovableEntity, "first" | "last">>;
    };

/** Where the dragged row would land now: before or after the place, or into it. */
type DropSide = "before" | "after" | "into";
type DropState = { id: string; side: DropSide } | null;

const OPERATION_TAKES = ["operation"] as const;
const STEP_TAKES = ["step", "material", "tool"] as const;
const LINE_TAKES = ["material", "tool"] as const;
const METHOD_TAKES = ["material"] as const;

const accepts = (target: DropTarget, entity: MovableEntity) =>
  target.kind === "between"
    ? target.takes.includes(entity)
    : target.at[entity] !== undefined;

/** Only places that take the dragged kind, and only under the pointer: a gap is no drop. */
const collide: CollisionDetection = (args) => {
  const entity = (args.active.data.current as DragData | undefined)?.entity;
  if (!entity) return [];
  return pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter((container) => {
      const target = container.data.current as DropTarget | undefined;
      return target !== undefined && accepts(target, entity);
    })
  });
};

function sideOf(event: DragMoveEvent | DragEndEvent): DropState {
  const { over, active } = event;
  if (!over) return null;
  const target = over.data.current as DropTarget;
  const entity = (active.data.current as DragData).entity;
  // Onto a step, or beside a row of another kind or a tool (tools have no order).
  if (
    target.kind === "into" ||
    entityOf(target.key) !== entity ||
    entity === "tool"
  )
    return { id: String(over.id), side: "into" };
  const rect = active.rect.current.translated;
  const middle = rect ? rect.top + rect.height / 2 : over.rect.top;
  return {
    id: String(over.id),
    side: middle < over.rect.top + over.rect.height / 2 ? "before" : "after"
  };
}

const DropContext = createContext<DropState>(null);
/** False while the method is read only. */
const DragContext = createContext(false);

function useDropSide(id: string): DropSide | null {
  const drop = useContext(DropContext);
  return drop?.id === id ? drop.side : null;
}

/** The line or ring that shows where a dragged row would land. */
function DropMark({ side }: { side: DropSide | null }) {
  if (side === null) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute z-10",
        side === "into"
          ? "inset-0 rounded-sm ring-2 ring-inset ring-primary"
          : cn(
              "inset-x-0 h-0.5 bg-primary",
              side === "before" ? "top-0" : "bottom-0"
            )
      )}
    />
  );
}

/** A drop place for one element: its ref, and where the dragged row would land on it. */
function useDropPlace(id: string, target: DropTarget) {
  const canDrag = useContext(DragContext);
  const { setNodeRef } = useDroppable({ id, data: target, disabled: !canDrag });
  return { ref: setNodeRef, side: useDropSide(id) };
}

/** Where a dropped part or tool goes: its operation, the step it is listed under, its place among the parts. */
function placeOf(
  model: MethodModel,
  key: RowKey,
  from: RowKey | null,
  target: DropTarget,
  side: DropSide
): RowPlace {
  if (target.kind === "into")
    return { to: target.parent, step: null, from, after: false };
  const to = model.parent.get(target.key) ?? null;
  if (entityOf(target.key) === "step")
    return { to, step: target.key, from, after: false };
  const after =
    side !== "into" && entityOf(key) === "material"
      ? afterForDrop(
          model.children.get(groupKey(to, "material")) ?? EMPTY_KEYS,
          key,
          { side, of: target.key }
        )
      : false;
  return { to, step: target.step, from, after };
}

const intoOperation = (opKey: RowKey): DropTarget => ({
  kind: "into",
  parent: opKey,
  at: { step: "first", material: "last", tool: "last" }
});

/** The list's drag and drop: drops become moves in the store. */
function TreeDnd({
  isDisabled,
  children
}: {
  isDisabled: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const sensors = useSensors(useSensor(PointerSensor, POINTER_SENSOR_OPTIONS));
  const [dragging, setDragging] = useState<DragData | null>(null);
  const [drop, setDrop] = useState<DropState>(null);

  const track = (event: DragMoveEvent) => {
    const next = sideOf(event);
    setDrop((current) =>
      current?.id === next?.id && current?.side === next?.side ? current : next
    );
  };

  const end = (event: DragEndEvent) => {
    const side = sideOf(event);
    setDragging(null);
    setDrop(null);
    if (!side || !event.over) return;
    const key = event.active.id as RowKey;
    const entity = entityOf(key);
    const target = event.over.data.current as DropTarget;
    const { model } = store.getState();
    if (entity === "material" || entity === "tool") {
      const from = (event.active.data.current as DragData).step;
      store.getState().place(key, placeOf(model, key, from, target, side.side));
      return;
    }
    let parent: RowKey | null;
    let at: DropAt;
    if (target.kind === "into") {
      parent = target.parent;
      at = target.at[entity] ?? "last";
    } else {
      parent = model.parent.get(target.key) ?? null;
      at = side.side === "into" ? "last" : { side: side.side, of: target.key };
    }
    const siblings = model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
    const after = afterForDrop(siblings, key, at);
    if (after === false) return;
    store.getState().move([key], { to: parent, after });
  };

  const accessibility = useMemo(() => {
    const labelOf = (active: Active) =>
      (active.data.current as DragData | undefined)?.label ?? "";
    const announcements: Announcements = {
      onDragStart: ({ active }) => {
        const label = labelOf(active);
        return t`Moving ${label}`;
      },
      onDragOver: () => undefined,
      onDragEnd: () => undefined,
      onDragCancel: ({ active }) => {
        const label = labelOf(active);
        return t`${label} stays where it was`;
      }
    };
    return { announcements };
  }, [t]);

  return (
    <DragContext.Provider value={!isDisabled}>
      <DropContext.Provider value={drop}>
        <DndContext
          sensors={sensors}
          collisionDetection={collide}
          accessibility={accessibility}
          onDragStart={(event: DragStartEvent) =>
            setDragging((event.active.data.current as DragData) ?? null)
          }
          onDragMove={track}
          onDragOver={track}
          onDragEnd={end}
          onDragCancel={() => {
            setDragging(null);
            setDrop(null);
          }}
        >
          {children}
          <ClientOnly fallback={null}>
            {() =>
              createPortal(
                <DragOverlay dropAnimation={null}>
                  {dragging && (
                    <div className="flex h-9 w-fit max-w-80 cursor-grabbing items-center gap-2 rounded-md border border-border bg-card px-3 text-sm font-medium shadow-lg">
                      <LuGripVertical
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{dragging.label}</span>
                    </div>
                  )}
                </DragOverlay>,
                document.body
              )
            }
          </ClientOnly>
        </DndContext>
      </DropContext.Provider>
    </DragContext.Provider>
  );
}

/**
 * Operations with their numbered steps, each part and tool under the step
 * that uses it (or its operation, when no step does), then the parts issued
 * to the whole method. Each operation hangs one rail from its chevron through
 * its rows to its add row. Selection is in the URL; arrows move it, ←/→ fold an operation,
 * Alt+↑/↓ move a row among its siblings. Rows drag to a new place.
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
  const store = useMethodEditorStore();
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

  /** Alt+↑/↓: one place up or down among the row's siblings, keeping the focus on it. */
  const nudge = useCallback(
    (key: RowKey, by: -1 | 1) => {
      const entity = entityOf(key);
      if (isDisabled || entity === "tool") return;
      const { model } = store.getState();
      const parent = model.parent.get(key) ?? null;
      const siblings =
        model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
      // A part moves among the parts listed with it, under its step or operation.
      const shown =
        entity === "material" && parent
          ? ([null, ...(model.children.get(groupKey(parent, "step")) ?? [])]
              .map((step) => rowsListedUnder(model, parent, step, "material"))
              .find((rows) => rows.includes(key)) ?? siblings)
          : siblings;
      const neighbour = shown[shown.indexOf(key) + by];
      if (!neighbour) return;
      const after = afterForDrop(siblings, key, {
        side: by < 0 ? "before" : "after",
        of: neighbour
      });
      if (after === false) return;
      store.getState().move([key], { to: parent, after });
      requestAnimationFrame(() =>
        treeRef.current
          ?.querySelector<HTMLElement>(`[data-tree-row="${key}"]`)
          ?.focus()
      );
    },
    [isDisabled, store]
  );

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
          if (event.altKey) nudge(key, 1);
          else move(at + 1);
          break;
        case "ArrowUp":
          if (event.altKey) nudge(key, -1);
          else move(at - 1);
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
    [closed, handlers, nudge, select]
  );

  const tabStop = keys[0] ?? operations[0] ?? null;
  const [view, setView] = useListView();
  const navigate = useNavigate();
  const location = useLocation();
  const root = useMethodEditor((s) => s.root);
  const selectOne = useCallback((key: RowKey) => select([key]), [select]);

  if (view === FLOW) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-3 py-2">
          {toolbar}
          <ViewSwitch view={view} onChange={setView} />
        </div>
        <MethodFlow
          onSelect={selectOne}
          onOpenChild={(childMethodId) =>
            navigate(
              `${path.to.method(root.type, childMethodId)}?${new URLSearchParams(
                { view: FLOW, from: `${location.pathname}${location.search}` }
              )}`
            )
          }
        />
      </div>
    );
  }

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
      <TreeDnd isDisabled={isDisabled}>
        <div className={cn(GRID, "min-h-0 flex-1 overflow-auto pb-6")}>
          <div
            ref={treeRef}
            role="tree"
            aria-multiselectable
            onKeyDown={onKeyDown}
            className={cn(ROW, "content-start")}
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
            <WholeMethod
              selected={selected}
              tabStop={tabStop}
              isDisabled={isDisabled}
              onAdd={onAddMaterial}
              onSelect={handlers.onSelect}
            />
          </div>
        </div>
      </TreeDnd>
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
  const group = useDropPlace(
    `drop:group:${opKey}`,
    useMemo<DropTarget>(
      () => ({
        kind: "between",
        key: opKey,
        takes: OPERATION_TAKES,
        step: null
      }),
      [opKey]
    )
  );
  const end = useDropPlace(
    `drop:steps-end:${opKey}`,
    useMemo<DropTarget>(
      () => ({ kind: "into", parent: opKey, at: { step: "last" } }),
      [opKey]
    )
  );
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
      : null;
  const name = text(v.description);

  return (
    <div role="group" ref={group.ref} className={cn(ROW, "relative")}>
      <DropMark side={group.side} />
      <TreeRow
        rowKey={opKey}
        label={text(v.description)}
        selected={selected.has(opKey)}
        tabStop={tabStop === opKey}
        onSelect={handlers.onSelect}
        className="min-h-14 border-t border-border bg-muted/30 py-2"
        expanded={open}
      >
        {open && (
          // Starts under the chevron, which is centred on the row.
          <span
            aria-hidden
            className={cn(RAIL, "top-[calc(50%+0.625rem)] bottom-0")}
          />
        )}
        <span className={cn(NAME, "flex items-center gap-2")}>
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
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2 leading-6">
              <span className="shrink-0 rounded border border-border bg-card px-1.5 font-mono text-[11px] font-semibold text-muted-foreground">
                <Trans>Op {number}</Trans>
              </span>
              <span className="truncate font-semibold" title={name}>
                {name}
              </span>
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {where && (
                <>
                  <span className="truncate" title={where}>
                    {where}
                  </span>
                  <span aria-hidden>·</span>
                </>
              )}
              {labor && (
                <>
                  <span className="shrink-0 tabular-nums">{labor}</span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span className="shrink-0">
                <Plural value={steps.length} one="# step" other="# steps" />
              </span>
            </span>
          </span>
        </span>
        <ChangeMark rowKey={opKey} />
      </TreeRow>
      {open && (
        <>
          <Listed
            opKey={opKey}
            step={null}
            selected={selected}
            tabStop={tabStop}
            onSelect={handlers.onSelect}
          />
          {steps.map((stepKey, index) => (
            <Step
              key={stepKey}
              opKey={opKey}
              stepKey={stepKey}
              number={index + 1}
              selected={selected}
              tabStop={tabStop}
              onSelect={handlers.onSelect}
            />
          ))}
          <button
            ref={end.ref}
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
            className="relative col-span-full flex h-8 w-full items-center gap-2 pl-[3.1rem] text-left text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <DropMark side={end.side} />
            <span aria-hidden className={cn(RAIL, "top-0 bottom-1/2")} />
            <span
              aria-hidden
              className={cn(
                NODE,
                "place-items-center rounded-full border border-dashed border-muted-foreground/50 bg-card"
              )}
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
  opKey,
  stepKey,
  number,
  selected,
  tabStop,
  onSelect
}: {
  opKey: RowKey;
  stepKey: RowKey;
  number: number;
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  onSelect: RowHandlers["onSelect"];
}) {
  const row = useRow(stepKey);
  if (!row) return null;
  const name = text(row.values.name);
  const isSelected = selected.has(stepKey);
  return (
    <>
      <TreeRow
        rowKey={stepKey}
        label={name}
        selected={isSelected}
        tabStop={tabStop === stepKey}
        onSelect={onSelect}
        className="h-9"
        takes={STEP_TAKES}
      >
        <span aria-hidden className={cn(RAIL, "top-0 bottom-0")} />
        <span
          aria-hidden
          className={cn(
            NODE,
            "place-items-center rounded-full border font-mono text-[10.5px] font-semibold",
            isSelected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/40 bg-card text-muted-foreground"
          )}
        >
          {number}
        </span>
        <span className={cn(NAME, "flex items-center gap-2 pl-[1.9rem]")}>
          <span className="truncate" title={name}>
            {name}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground @max-[30rem]:hidden">
            · {text(row.values.type)}
          </span>
        </span>
        <ChangeMark rowKey={stepKey} />
      </TreeRow>
      <Listed
        opKey={opKey}
        step={stepKey}
        selected={selected}
        tabStop={tabStop}
        onSelect={onSelect}
      />
    </>
  );
});

/** Where a part or tool row sits: under a step, under its operation, or on the whole method. */
type LinePlace = "step" | "operation" | "method";

/** An operation's parts, then its tools, listed under one step or under the operation itself (`step` null). */
function Listed({
  opKey,
  step,
  selected,
  tabStop,
  onSelect
}: {
  opKey: RowKey;
  step: RowKey | null;
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  onSelect: RowHandlers["onSelect"];
}) {
  const materials = useListedRows(opKey, step, "material");
  const tools = useListedRows(opKey, step, "tool");
  const place: LinePlace = step ? "step" : "operation";
  return (
    <>
      {materials.map((key) => (
        <Material
          key={key}
          materialKey={key}
          step={step}
          place={place}
          selected={selected.has(key)}
          tabStop={tabStop === key}
          onSelect={onSelect}
        />
      ))}
      {tools.map((key) => (
        <Tool
          key={key}
          toolKey={key}
          step={step}
          place={place}
          selected={selected.has(key)}
          tabStop={tabStop === key}
          onSelect={onSelect}
        />
      ))}
    </>
  );
}

/** The parts issued to the whole method, on no operation, and where new parts are added. */
function WholeMethod({
  selected,
  tabStop,
  isDisabled,
  onAdd,
  onSelect
}: {
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  isDisabled: boolean;
  onAdd: () => void;
  onSelect: RowHandlers["onSelect"];
}) {
  const unplaced = useChildren(null, "material");
  const heading = useDropPlace(
    "drop:materials",
    useMemo<DropTarget>(
      () => ({ kind: "into", parent: null, at: { material: "last" } }),
      []
    )
  );
  return (
    <section className={cn(ROW, "mt-4 border-t border-border pt-2")}>
      <div
        ref={heading.ref}
        className={cn(
          GUTTER,
          "relative col-span-full flex items-center gap-2 pb-1"
        )}
      >
        <DropMark side={heading.side} />
        <h3 className="text-sm font-semibold">
          <Trans>Whole method</Trans>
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
          step={null}
          place="method"
          selected={selected.has(key)}
          tabStop={tabStop === key}
          onSelect={onSelect}
        />
      ))}
    </section>
  );
}

/** A part's or tool's mark and name, indented for where it is listed. */
function LineName({
  place,
  icon,
  id,
  name
}: {
  place: LinePlace;
  icon: ReactNode;
  id: string;
  name: string | undefined;
}) {
  return (
    <>
      {place !== "method" && (
        <span aria-hidden className={cn(RAIL, "top-0 bottom-0")} />
      )}
      {place === "operation" && (
        <span
          aria-hidden
          className={cn(
            NODE,
            "place-items-center rounded-md border border-muted-foreground/40 bg-card text-muted-foreground"
          )}
        >
          {icon}
        </span>
      )}
      <span
        className={cn(
          "flex min-w-0 items-center gap-2",
          place !== "method" && "pl-[1.9rem]"
        )}
      >
        {place !== "operation" && (
          <span aria-hidden className="text-muted-foreground">
            {icon}
          </span>
        )}
        <span className="shrink-0 font-mono text-xs">{id}</span>
        <span className="truncate text-sm text-muted-foreground" title={name}>
          {name}
        </span>
      </span>
    </>
  );
}

const PART_ICON = <LuPackage className="size-3.5 shrink-0" />;
const TOOL_ICON = <LuHammer className="size-3.5 shrink-0" />;

const Material = memo(function Material({
  materialKey,
  step,
  place,
  selected,
  tabStop,
  onSelect
}: {
  materialKey: RowKey;
  step: RowKey | null;
  place: LinePlace;
  selected: boolean;
  tabStop: boolean;
  onSelect: RowHandlers["onSelect"];
}) {
  const { t } = useLingui();
  const row = useRow(materialKey);
  const labels = useLabels();
  const linked = useLinkQuantity(step, materialKey);
  if (!row) return null;
  const item = labels.items[text(row.values.itemId)];
  const id = item?.readableIdWithRevision ?? t`Choose a part`;
  return (
    <TreeRow
      rowKey={materialKey}
      label={id}
      selected={selected}
      tabStop={tabStop}
      onSelect={onSelect}
      className="h-8"
      takes={place === "method" ? METHOD_TAKES : LINE_TAKES}
      listedUnder={step}
    >
      <LineName place={place} icon={PART_ICON} id={id} name={item?.name} />
      <span className={META}>
        <span className="min-w-12 text-right tabular-nums text-foreground">
          {text(linked ?? row.values.quantity)}{" "}
          {text(row.values.unitOfMeasureCode)}
        </span>
      </span>
      <ChangeMark rowKey={materialKey} />
    </TreeRow>
  );
});

const Tool = memo(function Tool({
  toolKey,
  step,
  place,
  selected,
  tabStop,
  onSelect
}: {
  toolKey: RowKey;
  step: RowKey | null;
  place: LinePlace;
  selected: boolean;
  tabStop: boolean;
  onSelect: RowHandlers["onSelect"];
}) {
  const { t } = useLingui();
  const row = useRow(toolKey);
  const labels = useLabels();
  if (!row) return null;
  const item = labels.items[text(row.values.toolId)];
  const id = item?.readableIdWithRevision ?? t`Choose a tool`;
  return (
    <TreeRow
      rowKey={toolKey}
      label={id}
      selected={selected}
      tabStop={tabStop}
      onSelect={onSelect}
      className="h-8"
      takes={LINE_TAKES}
      listedUnder={step}
    >
      <LineName place={place} icon={TOOL_ICON} id={id} name={item?.name} />
      <span className={META}>
        <span className="min-w-12 text-right tabular-nums text-foreground">
          {text(row.values.quantity)}
        </span>
      </span>
      <ChangeMark rowKey={toolKey} />
    </TreeRow>
  );
});

/**
 * A focusable row that drags. The row selects on click; its own buttons keep
 * their clicks. Only one row is in the tab order. An operation's row takes
 * steps, parts and tools dropped on it; any other row, the kinds it `takes`
 * beside it. The grip sits in the row's own gutter, left of every rail.
 */
function TreeRow({
  rowKey,
  label,
  selected,
  tabStop,
  onSelect,
  expanded,
  takes,
  listedUnder = null,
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
  /** The kinds dropped beside this row; none for an operation's row, which takes them into it. */
  takes?: readonly MovableEntity[];
  /** The step a part or tool row is listed under. */
  listedUnder?: RowKey | null;
  className?: string;
  children: ReactNode;
}) {
  const canDrag = useContext(DragContext);
  const data = useMemo<DragData>(
    () => ({ entity: entityOf(rowKey), label, step: listedUnder }),
    [rowKey, label, listedUnder]
  );
  const {
    setNodeRef: setDragRef,
    setActivatorNodeRef,
    listeners,
    isDragging
  } = useDraggable({ id: rowKey, data, disabled: !canDrag });
  const target = useMemo<DropTarget>(
    () =>
      takes
        ? { kind: "between", key: rowKey, takes, step: listedUnder }
        : intoOperation(rowKey),
    [takes, rowKey, listedUnder]
  );
  const { ref: setDropRef, side } = useDropPlace(`drop:row:${rowKey}`, target);
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      setDragRef(node);
      setDropRef(node);
    },
    [setDragRef, setDropRef]
  );
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the tree container handles the keys for every row
    <div
      ref={setRef}
      role="treeitem"
      aria-label={label}
      aria-selected={selected}
      aria-expanded={expanded}
      data-tree-row={rowKey}
      tabIndex={tabStop ? 0 : -1}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest("button, [data-drag-handle]")) return;
        onSelect(rowKey, event);
      }}
      className={cn(
        ROW,
        GUTTER,
        "group/row relative outline-none select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        "cursor-pointer",
        selected &&
          "bg-accent before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-primary",
        isDragging && "opacity-50",
        className
      )}
    >
      {canDrag && (
        // Only the grip drags, so a click or a text selection on the row never
        // moves it. Pointer only: the keyboard moves a row with Alt+↑/↓.
        <span
          ref={setActivatorNodeRef}
          {...listeners}
          data-drag-handle
          aria-hidden
          className={cn(
            "absolute inset-y-0 left-[3px] flex w-4 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:bg-muted hover:text-foreground active:cursor-grabbing",
            isDragging && "cursor-grabbing opacity-100"
          )}
        >
          <LuGripVertical className="size-3" />
        </span>
      )}
      <DropMark side={side} />
      {children}
    </div>
  );
}

/** What changed in a row, in words, in the colour of its key chip. */
function ChangeMark({ rowKey }: { rowKey: RowKey }) {
  const change = useRowChange(rowKey);
  const issues = useRowIssues(rowKey);
  const edited = useMethodEditor((s) => s.model.edits.get(rowKey)?.size ?? 0);
  // A row reordered within its own operation is only Moved.
  const movedFrom = useMethodEditor((s) => {
    const base = s.model.rows.get(rowKey)?.baseParent;
    return base && base !== s.model.parent.get(rowKey)
      ? text(s.model.rows.get(base)?.data.order)
      : null;
  });
  const blocked = issues.refusals.length > 0;
  // Nothing to say takes no room: the column is as wide as its widest mark.
  if (!change.isNew && !change.moved && !change.edited && !blocked) return null;
  return (
    <span
      className={cn(
        CHANGE,
        "flex min-w-0 flex-col text-xs font-medium leading-tight"
      )}
    >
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
