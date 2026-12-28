// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Badge, cn } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useCallback, useState } from "react";
import { LuChevronRight, LuNetwork } from "react-icons/lu";
import { useQuantityFormatter } from "~/hooks";
import {
  buildCorrectionMaterials,
  buildMaterialsList,
  type KitPart,
  type MaterialGroup,
  type MaterialRow,
  type KitUseAt,
  kitUsesByOperation
} from "./materials-list";
import { RowWarningMark } from "./MethodWarnings";
import { useSelection } from "./selection";
import { useLabels, useMethodEditor } from "./state/hooks";
import {
  type MethodModel,
  operationLabel,
  operationLabels,
  type RowKey,
  rowValues
} from "./state/model";
import {
  isKitSource,
  useConsumptionLabel,
  useSourceLabel
} from "./useConsumptionLabel";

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
 * The BOM tab: each part under the operation that consumes it, with where it
 * comes from, how it is tracked and consumed, and the steps that use it. A kit
 * opens to its parts and the steps they go to. Each correction's own parts
 * follow, under its number and name.
 */
export function BomView({
  header,
  onOpenChild
}: {
  /** The pane's toolbar and view switch. */
  header: ReactNode;
  /** Opens a Make to Order line's own method in the flow, as the Flow view does. */
  onOpenChild: (childMethodId: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 py-2 pr-3 pl-3.5">{header}</div>
      <BomList onOpenChild={onOpenChild} />
    </div>
  );
}

function BomList({
  onOpenChild
}: {
  onOpenChild: (childMethodId: string) => void;
}) {
  const model = useMethodEditor((s) => s.model);
  const head = useMethodEditor((s) => s.head);
  // A correction's own parts are named in its own document's labels.
  const itemLabels = useMethodEditor((s) => s.labels);
  // The model changes in place: `version` renders the list again when it does.
  useMethodEditor((s) => s.version);
  const groups = buildMaterialsList(
    model,
    { ...head, labels: itemLabels },
    head.recorded
  );
  const corrections = buildCorrectionMaterials(model, {
    ...head,
    labels: itemLabels
  });
  // What an operation that only takes kit parts shows under its name.
  const kitUses = kitUsesByOperation(groups);
  // The routing's operations, then each correction's: their own numbers.
  const labels = new Map(operationLabels(model));
  for (const correction of corrections)
    for (const group of correction.groups)
      if (group.operation)
        labels.set(group.operation, operationLabel(model, group.operation));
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

  if (groups.length === 0 && corrections.length === 0) {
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
            kitUses={group.operation ? kitUses.get(group.operation) : undefined}
            model={model}
            labels={labels}
            primary={primary}
            open={open}
            onToggle={toggle}
            onSelect={(key) => select([key])}
            onOpenChild={onOpenChild}
          />
        ))}
        {corrections.length > 0 && (
          <h3 className="col-span-full mt-6 border-t border-border px-3.5 pt-3 text-sm font-semibold">
            <Trans>Corrections</Trans>
          </h3>
        )}
        {corrections.map((correction) => (
          <section key={correction.correction} className="contents">
            <button
              type="button"
              onClick={() => select([correction.correction])}
              className="col-span-full flex min-w-0 items-center gap-2 px-3.5 pt-3 text-left text-sm leading-6 hover:underline"
            >
              <span className={OP_CHIP}>
                <Trans>C{correction.number}</Trans>
              </span>
              <span className="truncate font-semibold" title={correction.name}>
                {correction.name}
              </span>
            </button>
            {correction.groups.map((group) => (
              <Group
                key={group.operation ?? correction.correction}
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
          </section>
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
  onOpenChild,
  kitUses
}: {
  group: MaterialGroup;
  /** The kit parts this operation's steps take, issued earlier with their kit. */
  kitUses?: readonly KitUseAt[];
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
      {kitUses?.map((use) => (
        <KitUseLine
          key={`${use.kit}:${use.itemId}:${use.step}`}
          use={use}
          model={model}
        />
      ))}
    </>
  );
}

/** A kit part a step of this operation takes: read only, the kit line issued it. */
function KitUseLine({ use, model }: { use: KitUseAt; model: MethodModel }) {
  const formatQuantity = useQuantityFormatter();
  const items = useLabels().items;
  const id = items[use.itemId]?.readableIdWithRevision ?? "…";
  const kitId = items[use.kitItemId]?.readableIdWithRevision ?? "…";
  const quantity = formatQuantity(use.quantity);
  const step = model.rows.get(use.step);
  const name = step
    ? String(rowValues(step, model.edits.get(use.step)).name ?? "")
    : "";
  return (
    <div className="col-span-full truncate px-3.5 py-1 pl-9 text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{id}</span> ×{quantity}{" "}
      <Trans>
        from kit {kitId} · {name}
      </Trans>
    </div>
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
  const formatQuantity = useQuantityFormatter();
  const unit = row.unit ?? "";
  const quantity = formatQuantity(row.quantity);
  const kitParts = row.kitParts?.length ? row.kitParts : null;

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
            <KitToggle open={open} onToggle={() => onToggle(row.key)} />
          ) : null}
          <RowName row={row} onSelect={onSelect} />
        </span>
        <span className="text-right tabular-nums">
          {quantity} {unit}
        </span>
        <RowSource row={row} onOpenChild={onOpenChild} />
        <span>
          <Tracking tracking={row.consumption.tracking} />
        </span>
        <RowConsumed row={row} labels={labels} />
        <RowSteps steps={row.steps} />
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

/** The chevron that shows or hides a kit line's parts. */
function KitToggle({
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
      aria-label={open ? t`Hide kit parts` : t`Show kit parts`}
      onClick={onToggle}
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
  );
}

/** The name selects the line; its hit area stretches over the row. */
function RowName({
  row,
  onSelect
}: {
  row: MaterialRow;
  onSelect: (key: RowKey) => void;
}) {
  const { t } = useLingui();
  const item = useLabels().items[row.itemId];
  const id = item?.readableIdWithRevision ?? t`Choose a part`;
  return (
    <button
      type="button"
      onClick={() => onSelect(row.key)}
      className="flex min-w-0 flex-col items-start text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
    >
      <span className="flex max-w-full items-center gap-1.5">
        <span
          className={cn("truncate font-medium", row.off && "line-through")}
          title={id}
        >
          {id}
        </span>
        <RowWarningMark rowKey={row.key} />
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
  );
}

/** Where the line comes from, with the way into a Make line's own flow. */
function RowSource({
  row,
  onOpenChild
}: {
  row: MaterialRow;
  onOpenChild: (childMethodId: string) => void;
}) {
  const { t } = useLingui();
  const sourceLabel = useSourceLabel();
  const source = sourceLabel(row.consumption.source);
  return (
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
  );
}

/** How the floor consumes the line, and at which operation. */
function RowConsumed({
  row,
  labels
}: {
  row: MaterialRow;
  labels: ReadonlyMap<RowKey, string>;
}) {
  const consumptionLabel = useConsumptionLabel();
  const { at, consumption, source } = row.consumption;
  const opLabel = at ? (labels.get(at.operationId) ?? "") : null;
  const consumed = consumptionLabel(
    consumption.type,
    opLabel,
    isKitSource(source)
  );
  return (
    <span>
      {consumed}
      {at?.byDefault && (
        <span className="text-muted-foreground">
          {" "}
          <Trans>(first operation, none set)</Trans>
        </span>
      )}
    </span>
  );
}

/** The steps that use the line, each with its share when it has one. */
function RowSteps({ steps }: { steps: MaterialRow["steps"] }) {
  const { t } = useLingui();
  const formatQuantity = useQuantityFormatter();
  return (
    <span className="text-muted-foreground">
      {steps
        .map(({ number, quantity: share }) =>
          number === null
            ? t`Hidden step`
            : share == null
              ? t`Step ${number}`
              : t`Step ${number} ×${formatQuantity(share)}`
        )
        .join(", ")}
    </span>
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
  // The operations' labels are in the operations' order.
  const order = [...labels.keys()];
  const rank = (op: RowKey | null) => {
    const i = op ? order.indexOf(op) : -1;
    return i === -1 ? Infinity : i;
  };
  const stepOrder = (step: RowKey) => {
    const row = model.rows.get(step);
    return row
      ? Number(rowValues(row, model.edits.get(step)).sortOrder ?? 0)
      : 0;
  };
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
      {[...part.uses]
        .sort(
          (a, b) =>
            rank(a.operation) - rank(b.operation) ||
            stepOrder(a.step) - stepOrder(b.step)
        )
        .map((use) => {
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
          <Trans>{unplaced} not placed at any step: issued with the kit</Trans>
        </li>
      )}
    </>
  );
}
