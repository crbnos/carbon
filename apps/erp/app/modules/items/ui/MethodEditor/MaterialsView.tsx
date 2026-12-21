// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Badge, cn, ToggleGroup, ToggleGroupItem } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useCallback, useState } from "react";
import { LuChevronRight, LuNetwork } from "react-icons/lu";
import { useSearchParams } from "react-router";
import { useQuantityFormatter } from "~/hooks";
import {
  buildMaterialsList,
  type KitPart,
  type MaterialGroup,
  type MaterialRow
} from "./materials-list";
import { useSelection } from "./selection";
import { useLabels, useMethodEditor } from "./state/hooks";
import {
  type MethodModel,
  operationLabels,
  type RowKey,
  rowValues
} from "./state/model";
import { useConsumptionLabel, useSourceLabel } from "./useConsumptionLabel";
import { WhereUsed } from "./WhereUsed";

const VIEW = "view";
const MATERIALS_VIEW = "materials";
const LAYOUT = "materials";
const GRID_LAYOUT = "grid";
/** The tab's old name: its links open the grid it showed. */
const WHERE_USED = "where-used";
type Layout = "list" | typeof GRID_LAYOUT;

/** List or Grid lives in the URL (`?materials=grid`) beside the view; List is the default. */
function useMaterialsLayout() {
  const [params, setParams] = useSearchParams();
  const layout: Layout =
    params.get(LAYOUT) === GRID_LAYOUT || params.get(VIEW) === WHERE_USED
      ? GRID_LAYOUT
      : "list";
  const setLayout = useCallback(
    (next: Layout) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          out.set(VIEW, MATERIALS_VIEW);
          if (next === GRID_LAYOUT) out.set(LAYOUT, GRID_LAYOUT);
          else out.delete(LAYOUT);
          return out;
        },
        { replace: true, preventScrollReset: true }
      ),
    [setParams]
  );
  return [layout, setLayout] as const;
}

// One grid for the whole list, so every row's columns line up: two columns
// on a narrow pane, where the cells wrap in pairs, and a column each when wide.
const LIST =
  "grid grid-cols-[minmax(0,1fr)_auto] content-start gap-x-3 @xl:grid-cols-[minmax(0,2fr)_5rem_minmax(0,1.2fr)_6rem_minmax(0,1.5fr)_minmax(0,1fr)]";
const JOB_LIST =
  "grid grid-cols-[minmax(0,1fr)_auto] content-start gap-x-3 @xl:grid-cols-[minmax(0,2fr)_5rem_minmax(0,1.2fr)_6rem_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.2fr)]";
const ROW = "col-span-full grid grid-cols-subgrid items-start gap-y-0.5";
const OP_CHIP =
  "shrink-0 rounded border border-border bg-card px-1.5 font-mono text-[11px] font-semibold text-muted-foreground";

/**
 * The Materials tab: each part under the operation that consumes it, with
 * where it comes from, how it is tracked and consumed, and the steps that
 * use it. Grid shows the where-used matrix instead.
 */
export function MaterialsView({
  header,
  isDisabled,
  onOpenChild
}: {
  /** The pane's toolbar and view switch, left of the List | Grid toggle. */
  header: ReactNode;
  isDisabled: boolean;
  /** Opens a Make to Order line's own method in the flow, as the Flow view does. */
  onOpenChild: (childMethodId: string) => void;
}) {
  const { t } = useLingui();
  const [layout, setLayout] = useMaterialsLayout();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 py-2 pr-3 pl-3.5">
        {header}
        <ToggleGroup
          type="single"
          size="sm"
          value={layout}
          // An empty value is a click on the pressed item: the layout stays.
          onValueChange={(next) => next && setLayout(next as Layout)}
          aria-label={t`Materials layout`}
          className="shrink-0"
        >
          <ToggleGroupItem value="list">
            <Trans>List</Trans>
          </ToggleGroupItem>
          <ToggleGroupItem value={GRID_LAYOUT}>
            <Trans>Grid</Trans>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {layout === GRID_LAYOUT ? (
        <WhereUsed isDisabled={isDisabled} />
      ) : (
        <MaterialsList onOpenChild={onOpenChild} />
      )}
    </div>
  );
}

function MaterialsList({
  onOpenChild
}: {
  onOpenChild: (childMethodId: string) => void;
}) {
  const model = useMethodEditor((s) => s.model);
  const head = useMethodEditor((s) => s.head);
  // The model changes in place: `version` renders the list again when it does.
  useMethodEditor((s) => s.version);
  const groups = buildMaterialsList(model, head, head.recorded);
  const labels = operationLabels(model);
  const isJob = !!head.recorded;
  const { primary, select } = useSelection();
  const [open, setOpen] = useState<ReadonlySet<RowKey>>(() => new Set());
  const toggle = useCallback(
    (key: RowKey) =>
      setOpen((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    []
  );

  if (groups.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        <Trans>No parts on this method.</Trans>
      </p>
    );
  }

  return (
    <div className="@container min-h-0 flex-1 overflow-auto pb-6">
      <div className={isJob ? JOB_LIST : LIST}>
        <div
          className={cn(
            ROW,
            "hidden border-b border-border px-3.5 py-1.5 text-xs font-medium text-muted-foreground @xl:grid"
          )}
        >
          <span>
            <Trans>Part</Trans>
          </span>
          <span className="text-right">
            <Trans>Quantity</Trans>
          </span>
          <span>
            <Trans>Source</Trans>
          </span>
          <span>
            <Trans>Tracking</Trans>
          </span>
          <span>
            <Trans>Consumed</Trans>
          </span>
          <span>
            <Trans>Used at</Trans>
          </span>
          {isJob && (
            <span>
              <Trans>Issued</Trans>
            </span>
          )}
        </div>
        {groups.map((group) => (
          <Group
            key={group.operation ?? ""}
            group={group}
            model={model}
            labels={labels}
            primary={primary}
            open={open}
            onToggle={toggle}
            onSelect={(key) => select([key])}
            onOpenChild={onOpenChild}
          />
        ))}
      </div>
    </div>
  );
}

function Group({
  group,
  model,
  labels,
  primary,
  open,
  onToggle,
  onSelect,
  onOpenChild
}: {
  group: MaterialGroup;
  model: MethodModel;
  labels: ReadonlyMap<RowKey, string>;
  primary: RowKey | null;
  open: ReadonlySet<RowKey>;
  onToggle: (key: RowKey) => void;
  onSelect: (key: RowKey) => void;
  onOpenChild: (childMethodId: string) => void;
}) {
  const label = group.label ?? "";
  return (
    <>
      <div className="col-span-full flex min-w-0 items-center gap-2 px-3.5 pt-4 pb-1 text-sm leading-6">
        {group.operation ? (
          <>
            <span className={OP_CHIP}>
              <Trans>Op {label}</Trans>
            </span>
            {group.name && (
              <span className="truncate font-semibold" title={group.name}>
                {group.name}
              </span>
            )}
          </>
        ) : (
          <span className="font-semibold">
            <Trans>No operation</Trans>
          </span>
        )}
      </div>
      {group.rows.map((row) => (
        <Row
          key={row.key}
          row={row}
          model={model}
          labels={labels}
          selected={row.key === primary}
          open={open.has(row.key)}
          onToggle={onToggle}
          onSelect={onSelect}
          onOpenChild={onOpenChild}
        />
      ))}
    </>
  );
}

function Row({
  row,
  model,
  labels,
  selected,
  open,
  onToggle,
  onSelect,
  onOpenChild
}: {
  row: MaterialRow;
  model: MethodModel;
  labels: ReadonlyMap<RowKey, string>;
  selected: boolean;
  open: boolean;
  onToggle: (key: RowKey) => void;
  onSelect: (key: RowKey) => void;
  onOpenChild: (childMethodId: string) => void;
}) {
  const { t } = useLingui();
  const consumptionLabel = useConsumptionLabel();
  const sourceLabel = useSourceLabel();
  const formatQuantity = useQuantityFormatter();
  const item = useLabels().items[row.itemId];
  const id = item?.readableIdWithRevision ?? t`Choose a part`;
  const unit = row.unit ?? "";
  const quantity = formatQuantity(row.quantity);
  const opLabel = row.consumption.at
    ? (labels.get(row.consumption.at.operationId) ?? "")
    : null;
  const kitParts = row.kitParts?.length ? row.kitParts : null;
  const source = sourceLabel(row.consumption.source);
  const byDefault = row.consumption.at?.byDefault ?? false;
  const consumed = consumptionLabel(row.consumption.consumption.type, opLabel);

  return (
    <>
      <div
        className={cn(
          ROW,
          "relative px-3.5 py-1.5 text-sm hover:bg-accent/50",
          selected && "bg-accent hover:bg-accent",
          row.off && "opacity-60"
        )}
      >
        <span className="flex min-w-0 items-start gap-1">
          {kitParts ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={open ? t`Hide kit parts` : t`Show kit parts`}
              onClick={() => onToggle(row.key)}
              className="relative z-10 -ml-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent"
            >
              <LuChevronRight
                aria-hidden
                className={cn(
                  "size-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
                  open && "rotate-90"
                )}
              />
            </button>
          ) : null}
          {/* The name selects the line; its hit area stretches over the row. */}
          <button
            type="button"
            onClick={() => onSelect(row.key)}
            className="flex min-w-0 flex-col items-start text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
          >
            <span
              className={cn("truncate font-medium", row.off && "line-through")}
              title={id}
            >
              {id}
            </span>
            {item?.name && (
              <span
                className="max-w-full truncate text-xs text-muted-foreground"
                title={item.name}
              >
                {item.name}
              </span>
            )}
          </button>
        </span>
        <span className="text-right tabular-nums">
          {quantity} {unit}
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{source}</span>
          {row.childMethodId && (
            // Above the row's stretched select button, so it opens the flow instead.
            <button
              type="button"
              onClick={() => onOpenChild(row.childMethodId!)}
              aria-label={t`Open flow`}
              title={t`Open flow`}
              className="relative z-10 shrink-0 rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LuNetwork className="size-3.5" />
            </button>
          )}
        </span>
        <span>
          <Tracking tracking={row.consumption.tracking} />
        </span>
        <span>
          {consumed}
          {byDefault && (
            <span className="text-muted-foreground">
              {" "}
              <Trans>(first operation, none set)</Trans>
            </span>
          )}
        </span>
        <span className="text-muted-foreground">
          {row.steps
            .map(({ number, quantity: share }) =>
              share == null
                ? t`Step ${number}`
                : t`Step ${number} ×${formatQuantity(share)}`
            )
            .join(", ")}
        </span>
        {row.issued && <Issued row={row} />}
      </div>
      {kitParts && open && (
        <ul className="col-span-full flex flex-col gap-0.5 pt-0.5 pb-2 pl-10 pr-3.5 text-sm">
          {kitParts.map((part) => (
            <KitPartLines
              key={part.itemId}
              part={part}
              model={model}
              labels={labels}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function Tracking({
  tracking
}: {
  tracking: MaterialRow["consumption"]["tracking"];
}) {
  switch (tracking) {
    case "Serial":
      return (
        <Badge variant="gray">
          <Trans>Serial</Trans>
        </Badge>
      );
    case "Batch":
      return (
        <Badge variant="gray">
          <Trans>Batch</Trans>
        </Badge>
      );
    case "Non-Inventory":
      return (
        <span className="text-muted-foreground">
          <Trans>Non-Inventory</Trans>
        </span>
      );
    default:
      return <span className="text-muted-foreground">—</span>;
  }
}

function Issued({ row }: { row: MaterialRow }) {
  const formatQuantity = useQuantityFormatter();
  if (!row.issued) return null;
  const quantity = formatQuantity(row.issued.quantity);
  const unit = row.unit ?? "";
  const required =
    row.issued.required == null ? null : formatQuantity(row.issued.required);
  const serial = row.consumption.tracking === "Serial";
  return (
    <span className="flex min-w-0 flex-col">
      <span className="tabular-nums">
        {required == null ? (
          `${quantity} ${unit}`
        ) : (
          <Trans>
            {quantity} of {required} {unit}
          </Trans>
        )}
      </span>
      {row.issued.tracked.length > 0 && (
        <span className="text-xs text-muted-foreground">
          {row.issued.tracked
            .map(({ readableId, quantity: lot }) =>
              serial ? readableId : `${readableId} ×${formatQuantity(lot)}`
            )
            .join(", ")}
        </span>
      )}
    </span>
  );
}

function KitPartLines({
  part,
  model,
  labels
}: {
  part: KitPart;
  model: MethodModel;
  labels: ReadonlyMap<RowKey, string>;
}) {
  const formatQuantity = useQuantityFormatter();
  const item = useLabels().items[part.itemId];
  const id = item?.readableIdWithRevision ?? "…";
  const perKit = formatQuantity(part.perKit);
  const unplaced = formatQuantity(part.unplaced);
  const stepName = (step: RowKey) => {
    const row = model.rows.get(step);
    return row ? String(rowValues(row, model.edits.get(step)).name ?? "") : "";
  };
  return (
    <>
      {part.uses.length === 0 && (
        <li className="truncate">
          <span className="font-medium">{id}</span> ×{perKit}
        </li>
      )}
      {part.uses.map((use) => {
        const label = use.operation ? (labels.get(use.operation) ?? "") : "";
        const name = stepName(use.step);
        const quantity = formatQuantity(use.quantity);
        return (
          <li key={use.step} className="truncate">
            <span className="font-medium">{id}</span> ×{quantity}{" "}
            <span className="text-muted-foreground">
              <Trans>
                → Op {label} · {name}
              </Trans>
            </span>
          </li>
        );
      })}
      {part.unplaced > 0 && (
        <li className="truncate pl-4 text-xs text-muted-foreground">
          <Trans>
            {unplaced} not placed: issued with the kit, used at no step
          </Trans>
        </li>
      )}
    </>
  );
}
