// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  ClientOnly,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  Kbd,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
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
  useDraggable,
  useDroppable,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import {
  LuArrowDown,
  LuArrowRightLeft,
  LuChevronRight,
  LuCopy,
  LuCornerDownRight,
  LuEllipsis,
  LuEye,
  LuEyeOff,
  LuGitFork,
  LuGripVertical,
  LuHammer,
  LuPackage,
  LuPlus,
  LuTrash,
  LuTriangleAlert,
  LuWrench
} from "react-icons/lu";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useShallow } from "zustand/react/shallow";
import { useWorkCenters } from "~/components/Form/WorkCenter";
import { useQuantityFormatter } from "~/hooks";
import { canWriteField } from "~/modules/items/items.utils";
import { POINTER_SENSOR_OPTIONS } from "~/utils/drag-sensors";
import { path } from "~/utils/path";
import { BomView } from "./BomView";
import {
  correctionTriggers,
  runSteps,
  stepNumber,
  uniqueCorrectionName
} from "./corrections";
import { ReturnText, useResultText } from "./InspectorCorrection";
import {
  IssuedQuantity,
  MaterialFactsProvider,
  MaterialMarks,
  OffOperationFix,
  useMaterialFacts
} from "./MaterialFacts";
import type { KitPart, MaterialRow } from "./materials-list";
import { MethodFlow } from "./MethodFlow";
import { MethodWarningsButton, RowWarningMark } from "./MethodWarnings";
import { RETURN_ICON } from "./return-icon";
import { nextSelection, useSelection } from "./selection";
import {
  useChildren,
  useCorrectionNumber,
  useIsLocked,
  useLabels,
  useLevel,
  useLinkQuantity,
  useListedAll,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useOperationSequence,
  useOperationSequenceActions,
  useParent,
  useRow,
  useRowChange,
  useRowIssues,
  useRowWaiting
} from "./state/hooks";
import {
  afterForDrop,
  type CorrectionValues,
  type DropAt,
  EMPTY_KEYS,
  groupKey,
  isCorrectionKey,
  isLevelRoot,
  listedRows,
  type MethodModel,
  type MovableEntity,
  nextCorrectionOrder,
  type RowKey,
  type RowPlace,
  rowsListedUnder,
  rowValues,
  savedOperationLabel
} from "./state/model";
import { innermostHit } from "./tree-drop";
import { treeRowKeyAction } from "./tree-keys";
import { WaitingMark } from "./WaitingRequests";
import { WhereUsed } from "./WhereUsed";

/**
 * One grid for the whole list: the name, then the side columns. An operation
 * or step has its change there; a part or tool its change, place and quantity
 * (`SIDE`). Both end on the list's right edge. Every row lays its cells on these tracks
 * (`ROW`), so the side columns are as wide as their widest cell, and nothing
 * when no row fills them: the name takes the rest.
 */
const GRID = "grid grid-cols-[minmax(0,1fr)_auto_auto] content-start";
/** A row or a group of rows on the list's columns. */
const ROW = "col-span-full grid grid-cols-subgrid items-center";
/**
 * A one-line row: its texts, of several sizes, stand on one baseline, and the
 * line is centred in the row. An icon among them is centred on its own.
 */
const LINE = "content-center items-baseline";
/** A name with no place or quantity beside it takes that column too. */
const NAME = "col-span-2 min-w-0";
/** An operation's or step's change, against the right edge. */
const CHANGE = "col-start-3 pl-3";
/** A part's or tool's change, place and quantity, over both side columns: a mark on one row never moves another row's quantity off the edge. */
const SIDE = "col-start-2 col-span-2 flex min-w-0 items-baseline justify-end";
/** A part's or tool's place and quantity: dropped on a narrow pane. It steps left from the row's Copy, Delete and ⋯ while they show, so they never cover it. */
const META =
  "flex items-baseline justify-end gap-3 pl-3 text-sm text-muted-foreground @max-[30rem]:hidden transition-[padding] duration-150 ease-out motion-reduce:transition-none group-hover/row:pr-24 group-focus-within/row:pr-24";
/** A part on no operation starts right of its kit arrow's slot. */
const METHOD_LINE = "pl-4";
/** Each row's left: the drag grip's own space, clear of the selection bar and the rails. */
const GUTTER = "pl-5 pr-3";
/**
 * The rail: from under an operation's chevron it turns (`Jog`) into the first
 * row the operation holds, and runs straight from there
 * (`RAIL_STEP`) past each step and the lines a step lists. That level starts
 * on the left edge of the operation's chip, so chip, step numbers and part
 * marks share one line, and what a step lists starts under the step's name.
 */
const RAIL = "absolute left-[29.5px] w-px bg-muted-foreground/30";
const RAIL_STEP = "absolute left-[63.5px] w-px bg-muted-foreground/30";
/** A step's circle or an operation's part mark, centred on its rail and over the turn that ends at it. */
const NODE = "absolute top-1/2 left-[54px] z-[1] grid size-5 -translate-y-1/2";

/**
 * The rail's turn from under an operation's chevron to the side of the first
 * row's mark: straight down, a short 45° slant, straight in, so the slant
 * never stands alone. It is drawn over the rows, so a row's hover never hides
 * it. `to` is the first row's middle, where the mark is.
 */
function Jog({ to }: { to: number }) {
  const end = JOG_RISE + to;
  return (
    <svg
      aria-hidden
      width={25}
      height={end + 1}
      className="pointer-events-none absolute left-[29.5px] text-muted-foreground/30"
      style={{ top: -JOG_RISE }}
    >
      <path
        d={`M0.5 0V${end - 10}L10.5 ${end}H25`}
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
      />
    </svg>
  );
}
/** From the bottom of an operation's row up to just under its chevron. */
const JOG_RISE = 18;
/** The middle of a step's row (`h-9`), and of a part's or the add row (`h-8`). */
const STEP_MIDDLE = 18;
const LINE_MIDDLE = 16;
const EMPTY_OPEN = new Set<RowKey>();

const VIEW = "view";
const MATRIX = "matrix";
/** The Matrix tab's old names, which old links still carry. */
const OLD_MATRIX_VIEWS: readonly string[] = ["materials", "where-used"];
const BOM = "bom";
const FLOW = "flow";
type ListView = "operations" | typeof MATRIX | typeof BOM | typeof FLOW;
const LIST_VIEWS: readonly string[] = [MATRIX, BOM, FLOW];

/** The list pane's view lives in the URL (`?view=matrix`, `?view=bom`, `?view=flow`), beside the selection. */
function useListView() {
  const [params, setParams] = useSearchParams();
  const raw = params.get(VIEW);
  const view: ListView =
    raw && OLD_MATRIX_VIEWS.includes(raw)
      ? MATRIX
      : raw && LIST_VIEWS.includes(raw)
        ? (raw as ListView)
        : "operations";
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
      <ToggleGroupItem value={MATRIX}>
        <Trans>Matrix</Trans>
      </ToggleGroupItem>
      <ToggleGroupItem value={BOM}>
        <Trans>BOM</Trans>
      </ToggleGroupItem>
      <ToggleGroupItem value={FLOW}>
        <Trans>Flow</Trans>
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

type RowHandlers = {
  onSelect: (key: RowKey, event: MouseEvent | KeyboardEvent) => void;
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

/**
 * The level a row is on, from its key: "" for the routing, the correction's
 * id for a correction's own row (`operation:{correction}/{lineage}`). A row
 * drops only on its own level.
 */
const levelTag = (key: RowKey | null): string => {
  if (!key) return "";
  const rest = key.slice(key.indexOf(":") + 1);
  if (isCorrectionKey(key)) return rest;
  const slash = rest.indexOf("/");
  return slash < 0 ? "" : rest.slice(0, slash);
};
const targetLevel = (target: DropTarget) =>
  levelTag(target.kind === "into" ? target.parent : target.key);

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
/** How deep the dropped row lands: where the insertion line starts. */
type DropLevel = "operation" | "step" | "underStep" | "method";
/**
 * The insertion line: the gap the dropped row lands in, on one side of an
 * element (`row:{key}`, `group:{op}`, `end:{op}` or `materials`).
 */
type InsertionLine = {
  anchor: string;
  side: "before" | "after";
  level: DropLevel;
};
type DropState = {
  id: string;
  side: DropSide;
  line: InsertionLine | null;
  /** The operation a dragged part or tool lands in: its block is marked. */
  operation?: RowKey | null;
} | null;

const OPERATION_TAKES = ["operation"] as const;
const STEP_TAKES = ["step", "material", "tool"] as const;
const LINE_TAKES = ["material", "tool"] as const;
const METHOD_TAKES = ["material"] as const;

const accepts = (target: DropTarget, entity: MovableEntity) =>
  target.kind === "between"
    ? target.takes.includes(entity)
    : target.at[entity] !== undefined;

/**
 * Only places on the dragged row's level that take its kind, and only under
 * the pointer: the smallest one, so a row wins over its operation's block. A
 * part or tool over an operation's block but off any row that takes it goes
 * into that operation; any other gap is no drop. Boxes are read now, not at
 * drag start: the list scrolls while a row is dragged.
 */
const collide: CollisionDetection = ({
  active,
  droppableContainers,
  droppableRects,
  pointerCoordinates
}) => {
  const entity = (active.data.current as DragData | undefined)?.entity;
  if (!entity || !pointerCoordinates) return [];
  const level = levelTag(active.id as RowKey);
  const listed = entity === "material" || entity === "tool";
  const places = droppableContainers.flatMap((container) => {
    const target = container.data.current as DropTarget | undefined;
    if (!target || targetLevel(target) !== level) return [];
    const box =
      container.node.current?.getBoundingClientRect() ??
      droppableRects.get(container.id);
    if (!box) return [];
    if (accepts(target, entity)) return [{ id: container.id, box }];
    // An operation's block: the drop goes to its row, which takes parts.
    if (
      listed &&
      target.kind === "between" &&
      entityOf(target.key) === "operation" &&
      String(container.id).startsWith("drop:group:")
    )
      return [{ id: `drop:row:${target.key}`, box }];
    return [];
  });
  const hit = innermostHit(pointerCoordinates, places);
  return hit ? [{ id: hit.id }] : [];
};

function sideOf(event: DragMoveEvent | DragEndEvent): DropState {
  const { over, active } = event;
  if (!over) return null;
  const target = over.data.current as DropTarget;
  const entity = (active.data.current as DragData).entity;
  // Onto a step or an operation, or beside a row of another kind. Parts and
  // tools are one list, so either goes beside the other.
  const sameKind =
    target.kind === "between" &&
    (entityOf(target.key) === entity ||
      (isListed(target.key) && isListed(active.id as RowKey)));
  if (!sameKind) return { id: String(over.id), side: "into", line: null };
  const rect = active.rect.current.translated;
  const middle = rect ? rect.top + rect.height / 2 : over.rect.top;
  return {
    id: String(over.id),
    side: middle < over.rect.top + over.rect.height / 2 ? "before" : "after",
    line: null
  };
}

/**
 * Where the insertion line goes for a drop: the gap the row will be in once
 * dropped, at its depth. A step dropped after a step lands after that step's
 * parts and tools; a part or tool dropped on a step or an operation lands
 * last in its list.
 */
function lineOf(
  model: MethodModel,
  key: RowKey,
  target: DropTarget,
  side: DropSide
): InsertionLine | null {
  const entity = entityOf(key);
  const row = (k: RowKey) => `row:${k}`;
  /** The end of the list of parts and tools a dropped one joins. */
  const listEnd = (
    operation: RowKey,
    step: RowKey | null,
    level: DropLevel
  ): InsertionLine => {
    const last = lastOther(listedRows(model, operation, step), key);
    return { anchor: row(last ?? step ?? operation), side: "after", level };
  };
  if (target.kind === "into") {
    const parent = target.parent;
    if (isLevelRoot(parent)) {
      const last = lastOther(
        model.children.get(groupKey(parent, "material")) ?? EMPTY_KEYS,
        key
      );
      return last
        ? { anchor: row(last), side: "after", level: "method" }
        : { anchor: materialsAnchor(parent), side: "after", level: "method" };
    }
    if (entity === "step") {
      const steps = (model.children.get(groupKey(parent, "step")) ?? []).filter(
        (k) => k !== key
      );
      const first = target.at.step === "first" ? steps[0] : undefined;
      return first
        ? { anchor: row(first), side: "before", level: "step" }
        : { anchor: `end:${parent}`, side: "before", level: "step" };
    }
    return listEnd(parent!, null, "step");
  }
  const of = target.key;
  const ofEntity = entityOf(of);
  const operation = model.parent.get(of) ?? null;
  if (ofEntity === "operation")
    return {
      anchor: `group:${of}`,
      side: side === "before" ? "before" : "after",
      level: "operation"
    };
  if (ofEntity === "step") {
    if (entity === "step" && side === "before")
      return { anchor: row(of), side: "before", level: "step" };
    if (!operation) return null;
    if (entity !== "step") return listEnd(operation, of, "underStep");
    // After a step means after its parts and tools.
    const last = lastOther(
      [
        ...rowsListedUnder(model, operation, of, "material"),
        ...rowsListedUnder(model, operation, of, "tool")
      ],
      key
    );
    return { anchor: row(last ?? of), side: "after", level: "step" };
  }
  const level = target.step ? "underStep" : "step";
  if (side === "into")
    return operation ? listEnd(operation, target.step, level) : null;
  return {
    anchor: row(of),
    side: side === "before" ? "before" : "after",
    level
  };
}

/** The heading of a level's parts on no operation: the method's, or a correction's. */
const materialsAnchor = (level: RowKey | null) =>
  level ? `materials:${level}` : "materials";

const DropContext = createContext<DropState>(null);
/** False while the method is read only. */
const DragContext = createContext(false);

/** Where a line starts at each depth: under the content it would join. */
const LINE_START: Record<DropLevel, string> = {
  operation: "left-2",
  step: "left-[54px]",
  underStep: "left-[88px]",
  method: "left-9"
};

/**
 * The insertion line: drawn in the gap between two rows, where the dragged row
 * will land, and started at the depth it lands at, a ring marking its start.
 * Drawn by the element on whose edge the gap is.
 */
function DropLine({ anchor }: { anchor: string }) {
  const line = useContext(DropContext)?.line;
  if (!line || line.anchor !== anchor) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute right-2 z-20 flex h-0 items-center animate-in fade-in duration-100 motion-reduce:animate-none",
        LINE_START[line.level],
        line.side === "before" ? "top-0" : "bottom-0"
      )}
    >
      <span className="size-2 shrink-0 rounded-full border-2 border-primary bg-background" />
      <span className="h-0.5 flex-1 rounded-full bg-primary" />
    </span>
  );
}

/** A drop place for one element: its ref. */
function useDropPlace(id: string, target: DropTarget) {
  const canDrag = useContext(DragContext);
  const { setNodeRef } = useDroppable({ id, data: target, disabled: !canDrag });
  return { ref: setNodeRef };
}

const isListed = (key: RowKey) => {
  const entity = entityOf(key);
  return entity === "material" || entity === "tool";
};

/** The operation and step whose list a part or tool dropped on `target` joins. */
function destinationOf(
  model: MethodModel,
  target: DropTarget
): { to: RowKey | null; step: RowKey | null } {
  if (target.kind === "into") return { to: target.parent, step: null };
  const to = model.parent.get(target.key) ?? null;
  return {
    to,
    step: entityOf(target.key) === "step" ? target.key : target.step
  };
}

/** Where a dropped part or tool goes: its operation, the step it is listed under, its place among the parts. */
function placeOf(
  model: MethodModel,
  key: RowKey,
  from: RowKey | null,
  target: DropTarget,
  side: DropSide
): RowPlace {
  const to =
    target.kind === "into"
      ? target.parent
      : (model.parent.get(target.key) ?? null);
  const step =
    target.kind === "into"
      ? null
      : entityOf(target.key) === "step"
        ? target.key
        : target.step;
  if (entityOf(key) !== "material" || isLevelRoot(to))
    return { to, step, from, after: false };
  // Beside a part: that side of it. Onto a list: last among its parts, where
  // the drop line showed it.
  const beside =
    target.kind === "between" &&
    entityOf(target.key) === "material" &&
    side !== "into";
  const of = beside
    ? (target as { key: RowKey }).key
    : lastOther(rowsListedUnder(model, to!, step, "material"), key);
  if (!of) return { to, step, from, after: false };
  return {
    to,
    step,
    from,
    after: afterForDrop(
      model.children.get(groupKey(to, "material")) ?? EMPTY_KEYS,
      key,
      { side: beside && side === "before" ? "before" : "after", of }
    )
  };
}

/** The last of `rows` that is not `key`: what a dropped row lands after. */
const lastOther = (rows: readonly RowKey[], key: RowKey) =>
  rows.filter((k) => k !== key).at(-1) ?? null;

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
    const at = sideOf(event);
    const { model } = store.getState();
    const key = event.active.id as RowKey;
    const target = event.over?.data.current as DropTarget | undefined;
    const to = target && isListed(key) ? destinationOf(model, target).to : null;
    const next =
      at && target
        ? {
            ...at,
            line: lineOf(model, key, target, at.side),
            operation: to && entityOf(to) === "operation" ? to : null
          }
        : null;
    setDrop((current) =>
      current?.id === next?.id &&
      current?.side === next?.side &&
      current?.operation === next?.operation &&
      current?.line?.anchor === next?.line?.anchor &&
      current?.line?.side === next?.line?.side
        ? current
        : next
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
      const { to, step } = destinationOf(model, target);
      // The parts issued to the whole method (or correction) keep its part order.
      if (isLevelRoot(to)) {
        store
          .getState()
          .place(key, placeOf(model, key, from, target, side.side));
        return;
      }
      const at =
        target.kind === "between" &&
        isListed(target.key) &&
        side.side !== "into"
          ? { side: side.side, of: target.key }
          : ("last" as const);
      const stays = to === model.parent.get(key) && step === from;
      store
        .getState()
        .arrange(
          key,
          { operation: to!, step },
          at,
          stays ? null : { to, step, from, after: false }
        );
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
                    <div className="flex h-9 w-fit max-w-80 cursor-grabbing items-center gap-2 rounded-md border border-border bg-card px-3 text-sm font-medium shadow-lg animate-in fade-in zoom-in-95 duration-150 ease-out motion-reduce:animate-none">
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

/** The latest value, for a handler that reads it when it runs. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

/** The step of `parent` a part or tool is listed under (null: the operation itself), with that list. */
function listOf(model: MethodModel, parent: RowKey, key: RowKey) {
  const steps = model.children.get(groupKey(parent, "step")) ?? EMPTY_KEYS;
  for (const step of [null, ...steps]) {
    const shown = listedRows(model, parent, step);
    const at = shown.indexOf(key);
    if (at !== -1) return { step, shown, at };
  }
  return { step: null, shown: listedRows(model, parent, null), at: -1 };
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
  /** Opens the picker for an operation of the routing, or of a correction (`parent`). */
  onAddOperation: (parent?: RowKey) => void;
  /** Opens the picker for a part: of the selected row's operation, or of `parent` (null: the whole method). */
  onAddMaterial: (parent?: RowKey | null) => void;
  toolbar: ReactNode;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { keys, selected, select } = useSelection();
  const operations = useChildren(null, "operation");
  const [closed, setClosed] = useState<ReadonlySet<RowKey>>(EMPTY_OPEN);
  // The handlers read the selection when they run, so rows keep their props.
  const keysRef = useLatest(keys);
  const selectRef = useLatest(select);
  const treeRef = useRef<HTMLDivElement>(null);
  const commands = useRowCommands();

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
      if (isDisabled) return;
      const { model } = store.getState();
      const parent = model.parent.get(key) ?? null;
      // A part or tool moves in the list it is in, among parts and tools.
      if (isListed(key) && parent && !isCorrectionKey(parent)) {
        const { step, shown, at } = listOf(model, parent, key);
        const neighbour = shown[at + by];
        if (neighbour)
          store
            .getState()
            .arrange(
              key,
              { operation: parent, step },
              { side: by < 0 ? "before" : "after", of: neighbour },
              null
            );
        requestAnimationFrame(() =>
          treeRef.current
            ?.querySelector<HTMLElement>(`[data-tree-row="${key}"]`)
            ?.focus()
        );
        return;
      }
      const siblings =
        model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
      const neighbour = siblings[siblings.indexOf(key) + by];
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
      const isOperation =
        key.startsWith("operation:") || key.startsWith("correction:");
      // Delete and Copy act as the row's buttons do; a read-only method has none.
      const command = treeRowKeyAction(event);
      if (command) {
        if (isDisabled) return;
        event.preventDefault();
        if (command === "duplicate") {
          const under = rows[at]!.dataset.listedUnder as RowKey | undefined;
          const copy = commands.copy(key, under ?? null);
          // The keys go on with the copy, as the selection does.
          if (copy)
            requestAnimationFrame(() =>
              treeRef.current
                ?.querySelector<HTMLElement>(`[data-tree-row="${copy}"]`)
                ?.focus()
            );
          return;
        }
        // The selection when the focused row is in it, else the focused row.
        const selection = keysRef.current;
        const inSelection = selection.includes(key);
        commands.remove(inSelection ? selection : [key], inSelection);
        // The focus stays in the tree, on the row that takes the deleted one's place.
        requestAnimationFrame(() => {
          const left = treeRef.current
            ? [
                ...treeRef.current.querySelectorAll<HTMLElement>(
                  "[data-tree-row]"
                )
              ]
            : [];
          (left[Math.min(at, left.length - 1)] ?? treeRef.current)?.focus();
        });
        return;
      }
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
    [closed, handlers, nudge, select, isDisabled, commands, keysRef]
  );

  const tabStop = keys[0] ?? operations[0] ?? null;
  const [view, setView] = useListView();
  const navigate = useNavigate();
  const location = useLocation();
  const root = useMethodEditor((s) => s.root);
  const selectOne = useCallback((key: RowKey) => select([key]), [select]);
  // A Make part's own method, in the flow, with the way back to this view.
  const here = `${location.pathname}${location.search}`;
  const openChild = useCallback(
    (childMethodId: string) =>
      navigate(
        `${path.to.method(root.type, childMethodId)}?${new URLSearchParams({
          view: FLOW,
          from: here
        })}`
      ),
    [navigate, root.type, here]
  );

  if (view === FLOW) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* Over the canvas, so the flow shows through it as it is panned. */}
        <div className="absolute inset-x-0 top-0 z-10 flex h-12 items-center gap-2 border-b border-border/60 bg-card/60 pr-3 pl-3.5 backdrop-blur-md">
          {toolbar}
          <ViewSwitch view={view} onChange={setView} />
          <MethodWarningsButton isDisabled={isDisabled} />
        </div>
        <MethodFlow onSelect={selectOne} onOpenChild={openChild} underToolbar />
      </div>
    );
  }

  if (view === BOM) {
    return (
      <BomView
        header={
          <>
            {toolbar}
            <ViewSwitch view={view} onChange={setView} />
            <MethodWarningsButton isDisabled={isDisabled} />
          </>
        }
        onOpenChild={openChild}
      />
    );
  }

  if (view === MATRIX) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 py-2 pr-3 pl-3.5">
          {toolbar}
          <ViewSwitch view={view} onChange={setView} />
          <MethodWarningsButton isDisabled={isDisabled} />
        </div>
        <WhereUsed isDisabled={isDisabled} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="@container flex items-center gap-2 py-2 pr-3 pl-3.5">
        {toolbar}
        <ViewSwitch view={view} onChange={setView} />
        {/* Held at the right with the warnings, so it does not move when they come and go. */}
        <div className="ml-auto flex items-center gap-2">
          <MethodWarningsButton isDisabled={isDisabled} />
          <button
            type="button"
            disabled={isDisabled}
            onClick={() => onAddOperation()}
            aria-label={t`Add operation`}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-accent disabled:opacity-50"
          >
            <LuPlus className="size-4" />
            <span className="hidden @min-[38rem]:inline">
              <Trans>Add operation</Trans>
            </span>
          </button>
        </div>
      </div>
      <TreeDnd isDisabled={isDisabled}>
        <MaterialFactsProvider onOpenChild={openChild}>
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
                level={null}
                selected={selected}
                tabStop={tabStop}
                isDisabled={isDisabled}
                // No parent: the part goes on the operation selected (`materialParent`), else the whole method.
                onAdd={() => onAddMaterial()}
                onSelect={handlers.onSelect}
              />
              <Corrections
                closed={closed}
                selected={selected}
                tabStop={tabStop}
                isDisabled={isDisabled}
                handlers={handlers}
                onAddOperation={onAddOperation}
                onAddMaterial={onAddMaterial}
              />
            </div>
          </div>
        </MaterialFactsProvider>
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

/**
 * How many releases have changed the operation. A new operation has no number
 * until it is saved; one never changed since its first release reads v1.
 */
function OperationVersion({ value }: { value: unknown }) {
  const { t } = useLingui();
  if (typeof value !== "number") return null;
  return (
    <span
      className="shrink-0 font-mono text-[11px] leading-none text-muted-foreground"
      title={t`Version ${value} of this operation. It goes up by one in each release that changes the operation.`}
    >
      v{value}
    </span>
  );
}

type RowValues = NonNullable<ReturnType<typeof useRow>>["values"];

/** Where an operation runs: its outside supplier's process, or its work center. */
function useOperationPlace(values: RowValues) {
  const { t } = useLingui();
  const labels = useLabels();
  // A work center picked since the method was read has no label yet.
  const workCenters = useWorkCenters({});
  if (values.operationType === "Outside Processing")
    return (
      labels.supplierProcesses[text(values.operationSupplierProcessId)] ??
      t`Outside supplier`
    );
  const workCenterId = text(values.workCenterId);
  return (
    labels.workCenters[workCenterId] ??
    workCenters.options.find((option) => option.value === workCenterId)
      ?.label ??
    ""
  );
}

/** An inside operation's labor time, when it has one. */
const laborTimeOf = (values: RowValues) =>
  values.operationType !== "Outside Processing" &&
  values.laborTime != null &&
  Number(values.laborTime) > 0
    ? String(values.laborTime)
    : null;

const Operation = memo(function Operation({
  opKey,
  open,
  selected,
  tabStop,
  isDisabled,
  handlers
}: BranchProps & { opKey: RowKey; open: boolean }) {
  const row = useRow(opKey);
  const steps = useChildren(opKey, "step");
  const ownLines = useListedAll(opKey, null).length;
  const firstIsStep = ownLines === 0 && steps.length > 0;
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
  const dropInto = useContext(DropContext)?.operation === opKey;
  if (!row) return null;
  const v = row.values;
  // Off: left off jobs and quotes, but kept in the list with its number.
  const off = v.active === false;

  return (
    <div role="group" ref={group.ref} className={cn(ROW, "relative")}>
      <DropLine anchor={`group:${opKey}`} />
      {dropInto && (
        // The operation a dragged part or tool lands in.
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 bg-primary/5 ring-2 ring-primary/50 ring-inset animate-in fade-in duration-100 motion-reduce:animate-none"
        />
      )}
      <TreeRow
        rowKey={opKey}
        label={text(v.description)}
        selected={selected.has(opKey)}
        tabStop={tabStop === opKey}
        onSelect={handlers.onSelect}
        className="min-h-14 border-t border-border bg-muted/30 py-2"
        expanded={open}
      >
        {/* The text starts on the line the header's and toolbar's text start on. */}
        <span
          className={cn(
            NAME,
            "flex items-center gap-3.5",
            off && "text-muted-foreground"
          )}
        >
          <StepsToggle open={open} onToggle={() => handlers.onToggle(opKey)} />
          <span
            className={cn("flex min-w-0 flex-col gap-0.5", off && "opacity-60")}
          >
            <OperationTitle
              opKey={opKey}
              number={number}
              values={v}
              selected={selected.has(opKey)}
              off={off}
            />
            <OperationFacts opKey={opKey} values={v} stepCount={steps.length} />
          </span>
        </span>
        <ChangeMark rowKey={opKey} />
      </TreeRow>
      <StepsReveal open={open} jog={firstIsStep ? STEP_MIDDLE : LINE_MIDDLE}>
        <Listed
          opKey={opKey}
          step={null}
          selected={selected}
          tabStop={tabStop}
          onSelect={handlers.onSelect}
        />
        {steps.map((stepKey) => (
          <Step
            key={stepKey}
            opKey={opKey}
            stepKey={stepKey}
            operationOff={off}
            selected={selected}
            tabStop={tabStop}
            onSelect={handlers.onSelect}
          />
        ))}
        <AddStep
          opKey={opKey}
          number={number}
          isDisabled={isDisabled}
          select={handlers.select}
        />
      </StepsReveal>
    </div>
  );
});

/** The chevron that shows or hides an operation's steps. */
function StepsToggle({
  open,
  onToggle
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? t`Hide steps` : t`Show steps`}
      onClick={onToggle}
      className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted"
    >
      <LuChevronRight
        className={cn(
          "size-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
          open && "rotate-90"
        )}
      />
    </button>
  );
}

/** An operation's first line: its number, version, name and marks. */
function OperationTitle({
  opKey,
  number,
  values,
  selected,
  off
}: {
  opKey: RowKey;
  number: string;
  values: RowValues;
  selected: boolean;
  off: boolean;
}) {
  // A correction's own operation says which correction it is on.
  const correction = useCorrectionNumber(useLevel(opKey));
  const name = text(values.description);
  return (
    <span className="flex h-6 min-w-0 items-baseline gap-2 leading-6">
      <span
        className={cn(
          // Its margin keeps it from making the line, and the row, taller.
          "-my-0.5 shrink-0 rounded border px-1.5 font-mono text-[11px] font-semibold transition-colors duration-150",
          selected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-card text-muted-foreground"
        )}
      >
        {correction ? (
          <Trans>
            C{correction} · Op {number}
          </Trans>
        ) : (
          <Trans>Op {number}</Trans>
        )}
      </span>
      <OperationVersion value={values.operationVersion} />
      <span
        className={cn("truncate font-semibold", off && "line-through")}
        title={name}
      >
        {name}
      </span>
      {off && <OffBadge />}
      <RowWarningMark rowKey={opKey} />
    </span>
  );
}

/** An operation's second line: what it runs with, where, its labor time and its step count. */
function OperationFacts({
  opKey,
  values,
  stepCount
}: {
  opKey: RowKey;
  values: RowValues;
  stepCount: number;
}) {
  const sequence = useOperationSequence(opKey);
  const where = useOperationPlace(values);
  // The operations this one runs alongside, by their labels ("3b").
  const runsWith =
    sequence?.groupLabels
      .filter((label) => label !== sequence.label)
      .join(", ") ?? "";
  const laborTime = laborTimeOf(values);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {runsWith && (
        // Runs alongside: its lettered number says so, and this names its partners.
        <>
          <span className="flex shrink-0 items-center gap-1 text-foreground">
            <LuGitFork aria-hidden className="size-3.5" />
            <Trans>Runs with Op {runsWith}</Trans>
          </span>
          <span aria-hidden>·</span>
        </>
      )}
      {where && (
        <>
          <span className="truncate" title={where}>
            {where}
          </span>
          <span aria-hidden>·</span>
        </>
      )}
      {laborTime && (
        <>
          <LaborTime laborTime={laborTime} laborUnit={text(values.laborUnit)} />
          <span aria-hidden>·</span>
        </>
      )}
      <span className="shrink-0">
        <Plural value={stepCount} one="# step" other="# steps" />
      </span>
    </span>
  );
}

function LaborTime({
  laborTime,
  laborUnit
}: {
  laborTime: string;
  laborUnit: string;
}) {
  if (laborUnit)
    return (
      <span className="shrink-0 tabular-nums">
        {laborTime} {laborUnit}
      </span>
    );
  // A time with no unit says so, rather than a bare number.
  return (
    <span className="shrink-0 tabular-nums">
      <Trans>
        {laborTime}{" "}
        <span className="text-muted-foreground/70 italic">no unit</span>
      </Trans>
    </span>
  );
}

/** The row that adds a step at the end of an operation, where a step dropped last also lands. */
function AddStep({
  opKey,
  number,
  isDisabled,
  select
}: {
  opKey: RowKey;
  number: string;
  isDisabled: boolean;
  select: RowHandlers["select"];
}) {
  const { t } = useLingui();
  const create = useMethodEditor((s) => s.create);
  const running = useMethodEditor((s) => runSteps(s.model, opKey).length);
  const end = useDropPlace(
    `drop:steps-end:${opKey}`,
    useMemo<DropTarget>(
      () => ({ kind: "into", parent: opKey, at: { step: "last" } }),
      [opKey]
    )
  );
  return (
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
        if (key) select([key]);
      }}
      className="relative col-span-full flex h-8 w-full items-center gap-2 pl-[88px] text-left text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
    >
      <DropLine anchor={`end:${opKey}`} />
      <span
        aria-hidden
        data-rail
        className={cn(RAIL_STEP, "top-0 bottom-1/2")}
      />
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
        Add step {running + 1} to Op {number}
      </Trans>
    </button>
  );
}

/**
 * An operation's steps, opened and closed by the height of their one grid
 * track so the rows under them slide rather than jump. Nothing animates on
 * load or with reduced motion.
 */
function StepsReveal({
  open,
  jog,
  children
}: {
  open: boolean;
  /** An operation's rows: the rail turns in from its chevron to the first one, whose middle this is. */
  jog?: number;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="col-span-full grid grid-cols-subgrid"
          // Clipped only while it slides: open, the drop line and focus rings
          // on its edges must show.
          initial={{ gridTemplateRows: "0fr", opacity: 0, overflow: "hidden" }}
          animate={{
            gridTemplateRows: "1fr",
            opacity: 1,
            transitionEnd: { overflow: "visible" }
          }}
          exit={{ gridTemplateRows: "0fr", opacity: 0, overflow: "hidden" }}
          transition={
            reduce
              ? { duration: 0 }
              : { duration: 0.2, ease: [0.23, 1, 0.32, 1] }
          }
        >
          {/* No minimum height, so the track can close over the rows. */}
          <div
            className={cn(
              ROW,
              "min-h-0",
              // The turn ends at the first row's mark: that row's rail starts there.
              jog !== undefined &&
                "relative [&>:first-child_[data-rail]]:top-1/2"
            )}
          >
            {children}
            {jog !== undefined && <Jog to={jog} />}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const Step = memo(function Step({
  opKey,
  stepKey,
  operationOff,
  selected,
  tabStop,
  onSelect
}: {
  opKey: RowKey;
  stepKey: RowKey;
  /** A step of an operation that is off is off too. */
  operationOff: boolean;
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  onSelect: RowHandlers["onSelect"];
}) {
  const row = useRow(stepKey);
  const number = useMethodEditor((s) => stepNumber(s.model, stepKey));
  if (!row) return null;
  const name = text(row.values.name);
  const isSelected = selected.has(stepKey);
  const ownOff = row.values.active === false;
  const off = ownOff || operationOff;
  return (
    <>
      <TreeRow
        rowKey={stepKey}
        label={name}
        selected={isSelected}
        tabStop={tabStop === stepKey}
        onSelect={onSelect}
        className={cn(LINE, "h-9")}
        takes={STEP_TAKES}
      >
        <span
          aria-hidden
          data-rail
          className={cn(RAIL_STEP, "top-0 bottom-0")}
        />
        <span
          aria-hidden
          className={cn(
            NODE,
            // A whole-pixel size on its own line height: a fractional one is
            // snapped and leaves the digit high in the circle.
            "place-items-center rounded-full border font-mono text-[11px] leading-none font-semibold transition-colors duration-150",
            isSelected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/40 bg-card text-muted-foreground",
            // Its number and edge fade, not its fill: the rail must not show through.
            off &&
              (isSelected
                ? "text-primary-foreground/60"
                : "border-muted-foreground/25 text-muted-foreground/60")
          )}
        >
          {/* Off or removed: the floor does not run it, so it has no number. */}
          {number ?? "–"}
        </span>
        <span
          className={cn(
            NAME,
            "flex items-baseline gap-2 pl-[68px]",
            off && "text-muted-foreground"
          )}
        >
          <span
            className={cn("truncate", off && "line-through opacity-60")}
            title={name}
          >
            {name}
          </span>
          <span
            className={cn(
              "shrink-0 text-xs text-muted-foreground @max-[30rem]:hidden",
              off && "opacity-60"
            )}
          >
            · {text(row.values.type)}
          </span>
          {/* Its operation's badge already says a whole operation is off. */}
          {ownOff && <OffBadge />}
          <RowWarningMark rowKey={stepKey} />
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
      <StepKitUses stepKey={stepKey} onSelect={onSelect} />
    </>
  );
});

/**
 * The kit parts a step takes from a kit line: read-only here, set in the
 * step's panel. A click selects the kit.
 */
function StepKitUses({
  stepKey,
  onSelect
}: {
  stepKey: RowKey;
  onSelect: RowHandlers["onSelect"];
}) {
  const uses = useMaterialFacts()?.kitUses.get(stepKey);
  const labels = useLabels();
  const kits = useMethodEditor(
    useShallow((s) =>
      (uses ?? []).map((use) => {
        const row = s.model.rows.get(use.kit);
        return row
          ? text(rowValues(row, s.model.edits.get(use.kit)).itemId)
          : "";
      })
    )
  );
  const formatQuantity = useQuantityFormatter();
  if (!uses?.length) return null;
  return (
    <>
      {uses.map((use, i) => {
        const id = labels.items[use.itemId]?.readableIdWithRevision ?? "…";
        const kit = labels.items[kits[i]]?.readableIdWithRevision ?? "…";
        const quantity = formatQuantity(use.quantity);
        return (
          <SubLine
            key={`${use.kit}:${use.itemId}`}
            place="step"
            onClick={(event) => onSelect(use.kit, event)}
          >
            <LuCornerDownRight aria-hidden className="size-3.5 shrink-0" />
            <span className="shrink-0 font-mono text-foreground">{id}</span>
            <span className="shrink-0 tabular-nums">×{quantity}</span>
            <span className="truncate">
              <Trans>from kit {kit}</Trans>
            </span>
          </SubLine>
        );
      })}
    </>
  );
}

/** A read-only line under a part or step: a kit part, or a step's use of one. */
function SubLine({
  place,
  tone,
  onClick,
  children
}: {
  place: LinePlace;
  tone?: string;
  onClick?: (event: MouseEvent | KeyboardEvent) => void;
  children: ReactNode;
}) {
  // A shortcut to the kit row. The arrows reach that row in the tree, so this
  // line takes the focus from a click only, and is no stop of its own.
  const button = onClick && {
    role: "button",
    tabIndex: -1,
    onClick,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onClick(event);
    }
  };
  return (
    <div
      {...button}
      className={cn(
        ROW,
        GUTTER,
        "relative h-7 text-xs text-muted-foreground",
        onClick && "cursor-pointer hover:bg-accent",
        tone
      )}
    >
      {place !== "method" && (
        <span
          aria-hidden
          data-rail
          className={cn(RAIL_STEP, "top-0 bottom-0")}
        />
      )}
      <span
        className={cn(
          NAME,
          "flex min-w-0 items-center gap-1.5",
          // Under the part number of the line it belongs to.
          place === "method" ? "pl-[38px]" : "pl-[90px]"
        )}
      >
        {children}
      </span>
    </div>
  );
}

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
  const rows = useListedAll(opKey, step);
  const place: LinePlace = step ? "step" : "operation";
  return (
    <>
      {rows.map((key) =>
        entityOf(key) === "material" ? (
          <Material
            key={key}
            materialKey={key}
            step={step}
            place={place}
            selected={selected.has(key)}
            tabStop={tabStop === key}
            onSelect={onSelect}
          />
        ) : (
          <Tool
            key={key}
            toolKey={key}
            step={step}
            place={place}
            selected={selected.has(key)}
            tabStop={tabStop === key}
            onSelect={onSelect}
          />
        )
      )}
    </>
  );
}

/**
 * The parts issued to the whole method (or, with `level`, to a correction),
 * on no operation, and where new parts are added.
 */
function WholeMethod({
  level,
  selected,
  tabStop,
  isDisabled,
  onAdd,
  onSelect
}: {
  level: RowKey | null;
  selected: ReadonlySet<RowKey>;
  tabStop: RowKey | null;
  isDisabled: boolean;
  onAdd: () => void;
  onSelect: RowHandlers["onSelect"];
}) {
  const unplaced = useChildren(level, "material");
  const empty = unplaced.length === 0;
  const heading = useDropPlace(
    `drop:${materialsAnchor(level)}`,
    useMemo<DropTarget>(
      () => ({ kind: "into", parent: level, at: { material: "last" } }),
      [level]
    )
  );
  return (
    <section
      className={cn(
        ROW,
        level ? "pt-1" : "mt-4 border-t border-border pt-2",
        // Empty, the heading sits evenly between its line and the next
        // section's, whose own top margin is taken back.
        !level && empty && "-mb-4 pt-3"
      )}
    >
      <div
        ref={heading.ref}
        className={cn(
          GUTTER,
          "relative col-span-full flex items-center gap-2",
          !level && empty ? "pb-3" : "pb-1"
        )}
      >
        <DropLine anchor={materialsAnchor(level)} />
        <div className="flex min-w-0 flex-col">
          <h3
            className={cn(
              "text-sm font-semibold",
              level && "font-normal text-muted-foreground"
            )}
          >
            <Trans>Parts on no operation</Trans>
          </h3>
          {!level && (
            <span className="truncate text-xs text-muted-foreground">
              <Trans>Issued once for the job, like a kit</Trans>
            </span>
          )}
        </div>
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

/**
 * An item method's corrections, under the routing: each the rework a step
 * result sends a unit through. A correction opens to its own operations,
 * steps and parts, edited, dragged and copied like the routing's, on their
 * own level. Only an item's method has them.
 */
function Corrections({
  closed,
  selected,
  tabStop,
  isDisabled,
  handlers,
  onAddOperation,
  onAddMaterial
}: BranchProps & {
  closed: ReadonlySet<RowKey>;
  onAddOperation: (parent?: RowKey) => void;
  onAddMaterial: (parent?: RowKey | null) => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const rootType = useMethodEditor((s) => s.root.type);
  const corrections = useChildren(null, "correction");
  if (rootType !== "make") return null;
  const add = () => {
    const state = store.getState();
    const key = state.create({
      entity: "correction",
      parent: null,
      fields: {
        name: uniqueCorrectionName(state.model, t`New correction`),
        description: null,
        returnTo: "Re-inspect",
        targetOperation: null,
        targetStep: null,
        maxAttempts: null,
        order: nextCorrectionOrder(state.model)
      }
    });
    if (key) handlers.select([key]);
  };
  return (
    <section
      aria-label={t`Corrections`}
      className={cn(ROW, "mt-4 border-t border-border pt-2")}
    >
      <div className={cn(GUTTER, "col-span-full flex items-center gap-2 pb-1")}>
        <div className="flex items-baseline gap-2">
          <h3 className="text-sm font-semibold">
            <Trans>Corrections</Trans>
          </h3>
          {corrections.length > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {corrections.length}
            </span>
          )}
        </div>
        <span className="flex-1" />
        <button
          type="button"
          disabled={isDisabled}
          onClick={add}
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-sm hover:bg-accent disabled:opacity-50"
        >
          <LuPlus className="size-4" />
          <Trans>Add correction</Trans>
        </button>
      </div>
      {corrections.length === 0 && (
        <p
          className={cn(
            GUTTER,
            "col-span-full pb-2 text-sm text-muted-foreground text-pretty"
          )}
        >
          <Trans>
            A correction is the rework a step result sends a unit through: a
            failed inspection, an option of a list, a measurement out of range.
          </Trans>
        </p>
      )}
      {corrections.map((key) => (
        <Correction
          key={key}
          correctionKey={key}
          open={!closed.has(key)}
          closed={closed}
          selected={selected}
          tabStop={tabStop}
          isDisabled={isDisabled}
          handlers={handlers}
          onAddOperation={onAddOperation}
          onAddMaterial={onAddMaterial}
        />
      ))}
    </section>
  );
}

const Correction = memo(function Correction({
  correctionKey,
  open,
  closed,
  selected,
  tabStop,
  isDisabled: isReadOnly,
  handlers,
  onAddOperation,
  onAddMaterial
}: BranchProps & {
  correctionKey: RowKey;
  open: boolean;
  closed: ReadonlySet<RowKey>;
  onAddOperation: (parent?: RowKey) => void;
  onAddMaterial: (parent?: RowKey | null) => void;
}) {
  const { t } = useLingui();
  const row = useRow(correctionKey);
  const number = useCorrectionNumber(correctionKey);
  const operations = useChildren(correctionKey, "operation");
  const isDisabled = useIsLocked(correctionKey) || isReadOnly;
  if (!row) return null;
  const v = row.values as unknown as CorrectionValues;
  const name = text(v.name) || t`Untitled correction`;
  const isSelected = selected.has(correctionKey);
  return (
    <div role="group" className={cn(ROW, "relative")}>
      <TreeRow
        rowKey={correctionKey}
        label={name}
        selected={isSelected}
        tabStop={tabStop === correctionKey}
        onSelect={handlers.onSelect}
        className="min-h-14 border-t border-border bg-amber-500/[0.04] py-2"
        expanded={open}
        takes={NO_TAKES}
        draggable={false}
      >
        {open && operations.length > 0 && (
          <span
            aria-hidden
            className={cn(RAIL, "top-[calc(50%+0.625rem)] bottom-0")}
          />
        )}
        <span className={cn(NAME, "flex items-center gap-3.5")}>
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t`Hide its operations` : t`Show its operations`}
            onClick={() => handlers.onToggle(correctionKey)}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted"
          >
            <LuChevronRight
              className={cn(
                "size-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
                open && "rotate-90"
              )}
            />
          </button>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex h-6 min-w-0 items-baseline gap-2 leading-6">
              <span
                className={cn(
                  "-my-0.5 flex shrink-0 items-baseline gap-1 rounded border px-1.5 font-mono text-[11px] font-semibold transition-colors duration-150",
                  isSelected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-amber-500/40 bg-card text-amber-700 dark:text-amber-500"
                )}
              >
                <LuWrench aria-hidden className="size-3 self-center" />
                <Trans>C{number}</Trans>
              </span>
              <span className="truncate font-semibold" title={name}>
                {name}
              </span>
              <RowWarningMark rowKey={correctionKey} />
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span className="flex shrink-0 items-center gap-1 text-foreground">
                {RETURN_ICON[v.returnTo] ?? RETURN_ICON["Re-inspect"]}
                <ReturnText
                  returnTo={v.returnTo}
                  target={v.targetOperation}
                  step={v.targetStep}
                />
              </span>
              {v.maxAttempts != null && (
                <>
                  <span aria-hidden>·</span>
                  <span className="shrink-0 tabular-nums">
                    <Trans>Max {v.maxAttempts} per unit</Trans>
                  </span>
                </>
              )}
              <span aria-hidden>·</span>
              <CorrectionStarts correction={correctionKey} />
            </span>
          </span>
        </span>
        <ChangeMark rowKey={correctionKey} />
      </TreeRow>
      <StepsReveal open={open}>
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
          level={correctionKey}
          selected={selected}
          tabStop={tabStop}
          isDisabled={isDisabled}
          onAdd={() => onAddMaterial(correctionKey)}
          onSelect={handlers.onSelect}
        />
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => onAddOperation(correctionKey)}
          className={cn(
            GUTTER,
            "col-span-full flex h-8 w-full items-center gap-2 text-left text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
          )}
        >
          <LuPlus className="size-4" />
          <Trans>Add operation to C{number}</Trans>
        </button>
      </StepsReveal>
    </div>
  );
});

/** A correction's row takes nothing dropped beside it. */
const NO_TAKES: readonly MovableEntity[] = [];

/** The step results that start a correction, as chips; a warning when none does. */
function CorrectionStarts({ correction }: { correction: RowKey }) {
  const resultText = useResultText();
  const starts = useMethodEditor(
    useShallow((s) =>
      correctionTriggers(s.model, correction)
        .filter((t) => !t.gone)
        .map((t) => {
          const step = s.model.rows.get(t.step)!;
          return `${text(
            rowValues(step, s.model.edits.get(t.step)).name
          )}\u0000${resultText(t.trigger, rowValues(step, s.model.edits.get(t.step)))}`;
        })
    )
  );
  if (starts.length === 0)
    return (
      <span className="shrink-0 text-amber-600">
        <Trans>Nothing starts it yet</Trans>
      </span>
    );
  const shown = starts.slice(0, 2);
  const more = starts.length - shown.length;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {shown.map((start) => {
        const [step, result] = start.split("\u0000");
        return (
          <span
            key={start}
            className="min-w-0 truncate rounded border border-border bg-card px-1.5 leading-5"
            title={`${step} → ${result}`}
          >
            {step} →{" "}
            <span className="font-medium text-foreground">{result}</span>
          </span>
        );
      })}
      {more > 0 && (
        <span className="shrink-0">
          <Trans>+{more} more</Trans>
        </span>
      )}
    </span>
  );
}

/** A part's or tool's mark and name, indented for where it is listed. */
function LineName({
  rowKey,
  place,
  icon,
  id,
  name,
  selected,
  toggle
}: {
  rowKey: RowKey;
  place: LinePlace;
  icon: ReactNode;
  id: string;
  name: string | undefined;
  selected: boolean;
  /** A kit's open or close, in its own slot left of the mark, so a kit's mark and number line up with every other line's. */
  toggle?: ReactNode;
}) {
  return (
    <>
      {place !== "method" && (
        <span
          aria-hidden
          data-rail
          className={cn(RAIL_STEP, "top-0 bottom-0")}
        />
      )}
      {place === "operation" && (
        <span
          aria-hidden
          className={cn(
            NODE,
            "place-items-center rounded-md border transition-colors duration-150",
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/40 bg-card text-muted-foreground"
          )}
        >
          {icon}
        </span>
      )}
      <span
        className={cn(
          "flex min-w-0 items-baseline gap-2",
          // Under a step, a line starts where the step's name starts.
          place === "method" ? METHOD_LINE : "pl-[68px]"
        )}
      >
        {toggle}
        {place !== "operation" && (
          // A box the size of the step's number, its margin keeping the text
          // where the bare icon puts it; filled when the row is selected.
          <span
            aria-hidden
            className={cn(
              "-m-[3px] grid size-5 shrink-0 place-items-center self-center rounded-md transition-colors duration-150",
              selected
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground"
            )}
          >
            {icon}
          </span>
        )}
        <span className="shrink-0 font-mono text-xs">{id}</span>
        <span className="truncate text-sm text-muted-foreground" title={name}>
          {name}
        </span>
        {/* Beside the name: Copy and Delete cover the row's right end on hover. */}
        <RowWarningMark rowKey={rowKey} />
      </span>
    </>
  );
}

const PART_ICON = <LuPackage className="size-3.5 shrink-0" />;
const TOOL_ICON = <LuHammer className="size-3.5 shrink-0" />;

/** A kit line's parts, when it has any. */
const kitPartsOf = (material: MaterialRow | undefined) =>
  material?.kitParts?.length ? material.kitParts : null;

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
  const material = useMaterialFacts()?.rows.get(materialKey);
  const [kitOpen, setKitOpen] = useState(false);
  if (!row) return null;
  const item = labels.items[text(row.values.itemId)];
  const id = item?.readableIdWithRevision ?? t`Choose a part`;
  const kitParts = kitPartsOf(material);
  return (
    <>
      <TreeRow
        rowKey={materialKey}
        label={id}
        selected={selected}
        tabStop={tabStop}
        onSelect={onSelect}
        className={cn(LINE, "h-8")}
        takes={place === "method" ? METHOD_TAKES : LINE_TAKES}
        listedUnder={step}
      >
        <LineName
          rowKey={materialKey}
          place={place}
          icon={PART_ICON}
          id={id}
          name={item?.name}
          selected={selected}
          toggle={
            kitParts && (
              <KitToggle
                open={kitOpen}
                place={place}
                onToggle={() => setKitOpen((open) => !open)}
              />
            )
          }
        />
        <span className={SIDE}>
          <ChangeMark rowKey={materialKey} />
          <span className={META}>
            <OffOperationFix materialKey={materialKey} />
            {kitParts && (
              <span className="shrink-0 text-xs">
                <Plural
                  value={kitParts.length}
                  one="Kit of # part"
                  other="Kit of # parts"
                />
              </span>
            )}
            {material && <MaterialMarks row={material} />}
            <span className="min-w-12 text-right tabular-nums text-foreground">
              <MaterialQuantity
                values={row.values}
                linked={linked}
                material={material}
              />
            </span>
          </span>
        </span>
      </TreeRow>
      {kitParts && kitOpen && <KitPartLines parts={kitParts} place={place} />}
    </>
  );
});

/** The chevron that shows or hides a kit line's parts. */
function KitToggle({
  open,
  place,
  onToggle
}: {
  open: boolean;
  place: LinePlace;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? t`Hide kit parts` : t`Show kit parts`}
      onClick={onToggle}
      className={cn(
        "absolute top-1/2 grid h-5 w-4 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground",
        place === "method" ? "left-5" : "left-[72px]"
      )}
    >
      <LuChevronRight
        aria-hidden
        className={cn(
          "size-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
          open && "rotate-90"
        )}
      />
    </button>
  );
}

/** A part line's quantity: what the job has issued, else the step's share or the line's own. */
function MaterialQuantity({
  values,
  linked,
  material
}: {
  values: RowValues;
  linked: number | null;
  material: MaterialRow | undefined;
}) {
  // A step's share of the line is its own; the job's issue is the line's.
  if (!linked && material?.issued) return <IssuedQuantity row={material} />;
  return (
    <>
      {text(linked ?? values.quantity)} {text(values.unitOfMeasureCode)}
    </>
  );
}

/**
 * A kit's parts under it: each point of use in operation and step order, then
 * what a used part has left over, then one line for the parts no step uses,
 * which opens to list them.
 */
function KitPartLines({
  parts,
  place
}: {
  parts: KitPart[];
  place: LinePlace;
}) {
  const labels = useLabels();
  const operations = useMaterialFacts()?.operations;
  const formatQuantity = useQuantityFormatter();
  const [unusedOpen, setUnusedOpen] = useState(false);
  const uses = parts.flatMap((part) => part.uses.map((use) => ({ part, use })));
  const steps = useMethodEditor(
    useShallow((s) =>
      uses.flatMap(({ use }) => {
        const row = s.model.rows.get(use.step);
        const values = row ? rowValues(row, s.model.edits.get(use.step)) : null;
        return [text(values?.name), Number(values?.sortOrder ?? 0)];
      })
    )
  );
  // The operations' labels are in the operations' order.
  const opOrder = new Map(
    [...(operations?.keys() ?? [])].map((key, i) => [key, i])
  );
  const rank = (op: RowKey | null) =>
    (op ? opOrder.get(op) : undefined) ?? Infinity;
  const placed = uses
    .map((line, i) => ({
      ...line,
      name: steps[i * 2] as string,
      sort: steps[i * 2 + 1] as number
    }))
    .sort(
      (a, b) => rank(a.use.operation) - rank(b.use.operation) || a.sort - b.sort
    );
  const leftOver = parts.filter((p) => p.uses.length > 0 && p.unplaced > 0);
  const unused = parts.filter((p) => p.uses.length === 0);
  const idOf = (part: KitPart) =>
    labels.items[part.itemId]?.readableIdWithRevision ?? "…";
  const notPlaced = (part: KitPart, tone?: string) => (
    <SubLine key={`unplaced:${part.itemId}`} place={place} tone={tone}>
      <span className="shrink-0 font-mono text-foreground">{idOf(part)}</span>
      <span className="shrink-0 tabular-nums">
        ×{formatQuantity(part.unplaced)}
      </span>
      <span className="truncate">
        <Trans>not placed at any step: issued with the kit</Trans>
      </span>
    </SubLine>
  );
  return (
    <>
      {placed.map(({ part, use, name }) => {
        const op = use.operation ? (operations?.get(use.operation) ?? "") : "";
        const quantity = formatQuantity(use.quantity);
        return (
          <SubLine key={`${part.itemId}:${use.step}`} place={place}>
            <span className="shrink-0 font-mono text-foreground">
              {idOf(part)}
            </span>
            <span className="shrink-0 tabular-nums">×{quantity}</span>
            <span className="truncate">
              <Trans>
                → Op {op} · {name}
              </Trans>
            </span>
          </SubLine>
        );
      })}
      {leftOver.map((part) => notPlaced(part, "text-amber-600"))}
      {unused.length > 0 && (
        <SubLine place={place}>
          <button
            type="button"
            aria-expanded={unusedOpen}
            onClick={() => setUnusedOpen((o) => !o)}
            className="flex min-w-0 items-center gap-1.5 rounded px-1 -mx-1 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <LuChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
                unusedOpen && "rotate-90"
              )}
            />
            <span className="truncate">
              <Plural
                value={unused.length}
                one="# part not placed at any step: issued with the kit"
                other="# parts not placed at any step: issued with the kit"
              />
            </span>
          </button>
        </SubLine>
      )}
      {unusedOpen && unused.map((part) => notPlaced(part))}
    </>
  );
}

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
      className={cn(LINE, "h-8")}
      takes={LINE_TAKES}
      listedUnder={step}
    >
      <LineName
        rowKey={toolKey}
        place={place}
        icon={TOOL_ICON}
        id={id}
        name={item?.name}
        selected={selected}
      />
      <span className={SIDE}>
        <ChangeMark rowKey={toolKey} />
        <span className={META}>
          <span className="min-w-12 text-right tabular-nums text-foreground">
            {text(row.values.quantity)}
          </span>
        </span>
      </span>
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
  draggable = true,
  className,
  children
}: {
  rowKey: RowKey;
  /** False for a row that keeps its place by a field (a correction's order). */
  draggable?: boolean;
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
  const canEdit = useContext(DragContext);
  const canDrag = canEdit && draggable;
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
  const { ref: setDropRef } = useDropPlace(`drop:row:${rowKey}`, target);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      rowRef.current = node;
      setDragRef(node);
      setDropRef(node);
    },
    [setDragRef, setDropRef]
  );
  const landedAt = useLandedAt(rowKey, rowRef);
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the tree container handles the keys for every row
    <div
      ref={setRef}
      role="treeitem"
      aria-label={label}
      aria-selected={selected}
      aria-expanded={expanded}
      data-tree-row={rowKey}
      data-listed-under={listedUnder ?? undefined}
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
        "transition-[opacity,background-color] duration-150 ease-out motion-reduce:transition-none",
        isDragging && "opacity-50",
        className
      )}
    >
      {landedAt !== null && <LandedWash key={landedAt} />}
      {canDrag && (
        // Only the grip drags, so a click or a text selection on the row never
        // moves it. Pointer only: the keyboard moves a row with Alt+↑/↓.
        <span
          ref={setActivatorNodeRef}
          {...listeners}
          data-drag-handle
          aria-hidden
          className={cn(
            "absolute inset-y-0 left-[3px] flex w-4 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 hover:bg-muted hover:text-foreground active:cursor-grabbing motion-reduce:transition-none",
            isDragging && "cursor-grabbing opacity-100"
          )}
        >
          <LuGripVertical className="size-3" />
        </span>
      )}
      <DropLine anchor={`row:${rowKey}`} />
      {children}
      {canEdit && (
        <RowActions
          rowKey={rowKey}
          listedUnder={listedUnder}
          selected={selected}
        />
      )}
    </div>
  );
}

/**
 * When this row is where the user's last create, move or copy put it: the
 * mark's time, so a new landing replays the wash. The first landed row
 * scrolls into view if the list has it off screen.
 */
function useLandedAt(
  rowKey: RowKey,
  rowRef: { current: HTMLDivElement | null }
): number | null {
  const landedAt = useMethodEditor((s) =>
    s.landed?.keys.has(rowKey) ? s.landed.at : null
  );
  const first = useMethodEditor(
    (s) => s.landed !== null && s.landed.keys.values().next().value === rowKey
  );
  useEffect(() => {
    if (landedAt === null || !first) return;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    rowRef.current?.scrollIntoView({
      block: "nearest",
      behavior: reduce ? "auto" : "smooth"
    });
  }, [landedAt, first, rowRef]);
  return landedAt;
}

/** A short accent wash that fades from a row the user just put there. */
function LandedWash() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 bg-primary/10 animate-out fade-out fill-mode-forwards duration-1000 ease-out"
    />
  );
}

/**
 * A row's Copy and Delete, for its hover buttons and the tree's keys alike:
 * a copy is selected; deleting the selection clears it.
 */
function useRowCommands() {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { select } = useSelection();
  return useMemo(
    () => ({
      copy: (key: RowKey, listedUnder: RowKey | null) => {
        // A correction's copy needs a name of its own: the server refuses a second one.
        const copy = store
          .getState()
          .duplicate(key, listedUnder, (name) =>
            uniqueCorrectionName(store.getState().model, t`${name} (copy)`)
          );
        if (copy) select([copy]);
        return copy;
      },
      remove: (keys: readonly RowKey[], clearSelection: boolean) => {
        store.getState().remove(keys);
        if (clearSelection) select([]);
      }
    }),
    [store, select, t]
  );
}

/** Make invisible or visible, Copy, Delete and an operation's ⋯ menu, over the row's right end while the pointer or focus is on it. */
function RowActions({
  rowKey,
  listedUnder,
  selected
}: {
  rowKey: RowKey;
  listedUnder: RowKey | null;
  selected: boolean;
}) {
  const { t } = useLingui();
  const commands = useRowCommands();
  const setFields = useMethodEditor((s) => s.setFields);
  const rootType = useMethodEditor((s) => s.root.type);
  const row = useRow(rowKey);
  // The row's own switch, as in its ⋯ menu: only an item's operations and steps have one.
  const switchable = row && canWriteField(rootType, row.entity, "active");
  const off = row?.values.active === false;
  return (
    // Hidden by visibility, not display, so the fade runs both ways and the
    // buttons leave the tab order while unseen.
    // An open menu keeps them shown: its focus is in a portal, outside the row.
    <span className="invisible absolute inset-y-0 right-2 flex items-center gap-0.5 bg-accent pl-1 opacity-0 transition-[opacity,visibility] duration-150 ease-out group-focus-within/row:visible group-focus-within/row:opacity-100 group-hover/row:visible group-hover/row:opacity-100 has-[[data-state=open]]:visible has-[[data-state=open]]:opacity-100 motion-reduce:transition-none">
      {switchable && (
        <IconButton
          aria-label={off ? t`Make visible` : t`Make invisible`}
          icon={off ? <LuEye /> : <LuEyeOff />}
          variant="ghost"
          size="sm"
          onClick={() => setFields(rowKey, { active: off })}
        />
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton
            aria-label={t`Copy`}
            aria-keyshortcuts="Meta+D Control+D"
            icon={<LuCopy />}
            variant="ghost"
            size="sm"
            onClick={() => commands.copy(rowKey, listedUnder)}
          />
        </TooltipTrigger>
        <TooltipContent className="flex items-center gap-1.5">
          <Trans>Copy</Trans>
          <Kbd>⌘D</Kbd>
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton
            aria-label={t`Delete`}
            aria-keyshortcuts="Delete Backspace"
            icon={<LuTrash />}
            variant="ghost"
            size="sm"
            onClick={() => commands.remove([rowKey], selected)}
          />
        </TooltipTrigger>
        <TooltipContent className="flex items-center gap-1.5">
          <Trans>Delete</Trans>
          <Kbd>⌫</Kbd>
        </TooltipContent>
      </Tooltip>
      {row?.entity === "operation" && <SequenceMenu opKey={rowKey} />}
      {(row?.entity === "material" || row?.entity === "tool") && (
        <LineMenu rowKey={rowKey} entity={row.entity} />
      )}
    </span>
  );
}

/** A part's or tool's ⋯ menu: Move to operation, as in the inspector's menu. */
function LineMenu({
  rowKey,
  entity
}: {
  rowKey: RowKey;
  entity: "material" | "tool";
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  // A row moves on its own level: the routing's operations or its correction's.
  const level = useLevel(rowKey);
  const operations = useChildren(level, "operation");
  const parent = useParent(rowKey);
  const move = (to: RowKey | null) => store.getState().move([rowKey], { to });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t`More actions`}
          icon={<LuEllipsis />}
          variant="ghost"
          size="sm"
        />
      </DropdownMenuTrigger>
      {/* The menu is portalled, but its clicks still bubble to the row. */}
      <DropdownMenuContent
        align="end"
        className="min-w-[200px]"
        onClick={(event) => event.stopPropagation()}
      >
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <DropdownMenuIcon icon={<LuArrowRightLeft />} />
            <Trans>Move to operation…</Trans>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {operations.map((operation) => (
              <DropdownMenuItem
                key={operation}
                disabled={operation === parent}
                onClick={() => move(operation)}
              >
                <OperationName opKey={operation} />
              </DropdownMenuItem>
            ))}
            {entity === "material" && (
              <DropdownMenuItem
                disabled={parent === null || parent === level}
                onClick={() => move(null)}
              >
                <Trans>No operation</Trans>
              </DropdownMenuItem>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Op 2 · Assemble", as a move menu names an operation. */
function OperationName({ opKey }: { opKey: RowKey }) {
  const row = useRow(opKey);
  const number = useOperationNumber(opKey);
  const description = text(row?.values.description);
  return (
    <Trans>
      Op {number} · {description}
    </Trans>
  );
}

/** How an operation runs beside the one before it, and adding one that runs with it. */
function SequenceMenu({ opKey }: { opKey: RowKey }) {
  const { t } = useLingui();
  const sequence = useOperationSequence(opKey);
  const { runAlongside, runAfter, addAlongside } =
    useOperationSequenceActions(opKey);
  const previous = sequence?.previousLabel ?? "";
  const together = sequence?.order === "With Previous" && !sequence.isFirst;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t`More actions`}
          icon={<LuEllipsis />}
          variant="ghost"
          size="sm"
        />
      </DropdownMenuTrigger>
      {/* The menu is portalled, but its clicks still bubble to the row. */}
      <DropdownMenuContent
        align="end"
        className="min-w-[200px]"
        onClick={(event) => event.stopPropagation()}
      >
        {together ? (
          <DropdownMenuItem onClick={runAfter}>
            <DropdownMenuIcon icon={<LuArrowDown />} />
            <Trans>Run after Op {previous}</Trans>
          </DropdownMenuItem>
        ) : (
          runAlongside && (
            <DropdownMenuItem onClick={runAlongside}>
              <DropdownMenuIcon icon={<LuGitFork />} />
              <Trans>Run alongside Op {previous}</Trans>
            </DropdownMenuItem>
          )
        )}
        <DropdownMenuItem onClick={addAlongside}>
          <DropdownMenuIcon icon={<LuPlus />} />
          <Trans>Add operation alongside</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An operation or step left off the jobs and quotes made from the method. */
function OffBadge() {
  const { t } = useLingui();
  return (
    <Badge
      variant="gray"
      className="shrink-0 px-1.5 py-0 text-[11px] leading-4"
      title={t`Left off the jobs and quotes made from this method`}
    >
      <Trans>Invisible</Trans>
    </Badge>
  );
}

/** What changed in a row, in words, in the colour of its key chip. */
function ChangeMark({ rowKey }: { rowKey: RowKey }) {
  const change = useRowChange(rowKey);
  const issues = useRowIssues(rowKey);
  const blocked = issues.refusals.length > 0;
  // Nothing to say takes no room: the column is as wide as its widest mark.
  const waiting = useRowWaiting(rowKey).length > 0;
  if (!hasMark(change) && !blocked && !waiting) return null;
  return (
    <span
      className={cn(
        CHANGE,
        "flex min-w-0 flex-col items-end text-xs font-medium leading-tight"
      )}
    >
      <WaitingMark rowKey={rowKey} />
      <ChangeWord rowKey={rowKey} change={change} />
      {blocked && (
        <span className="flex items-baseline gap-1 text-destructive">
          <LuTriangleAlert className="size-3.5 shrink-0 self-center" />
          <Trans>Can't be saved</Trans>
        </span>
      )}
    </span>
  );
}

const hasMark = (change: ReturnType<typeof useRowChange>) =>
  change.isNew || change.moved || change.edited;

/** The one word for a row's change: new wins over moved, moved over edited. */
function ChangeWord({
  rowKey,
  change
}: {
  rowKey: RowKey;
  change: ReturnType<typeof useRowChange>;
}) {
  if (change.isNew)
    return (
      <Mark tone="text-emerald-600">
        <Trans>New</Trans>
      </Mark>
    );
  if (change.moved) return <MovedMark rowKey={rowKey} />;
  if (change.edited) return <EditedMark rowKey={rowKey} />;
  return null;
}

function MovedMark({ rowKey }: { rowKey: RowKey }) {
  // A row reordered within its own operation is only Moved.
  const movedFrom = useMethodEditor((s) => {
    const base = s.model.rows.get(rowKey)?.baseParent;
    return base && base !== s.model.parent.get(rowKey)
      ? savedOperationLabel(s.model, base)
      : null;
  });
  return (
    <Mark tone="text-amber-600">
      {movedFrom ? (
        <Trans>Moved from Op {movedFrom}</Trans>
      ) : (
        <Trans>Moved</Trans>
      )}
    </Mark>
  );
}

function EditedMark({ rowKey }: { rowKey: RowKey }) {
  const edited = useMethodEditor((s) => s.model.edits.get(rowKey)?.size ?? 0);
  return (
    <Mark tone="text-blue-600">
      {/* A step whose only change is its tools and parts has no field edited. */}
      {edited > 0 ? (
        <Plural value={edited} one="# field edited" other="# fields edited" />
      ) : (
        <Trans>Edited</Trans>
      )}
    </Mark>
  );
}

function Mark({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={cn("flex items-baseline gap-1.5 truncate", tone)}>
      <span
        aria-hidden
        className="size-1.5 shrink-0 self-center rounded-full bg-current"
      />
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
  return (
    <>
      {operations.map((opKey) => (
        <SliceOperation
          key={opKey}
          opKey={opKey}
          current={opKey === current}
          onSelect={() => select([opKey])}
        />
      ))}
    </>
  );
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
