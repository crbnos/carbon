// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MaterialConsumption } from "@carbon/lib/production/consumption";
import {
  Badge,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import {
  LuArrowDownToLine,
  LuFactory,
  LuMinus,
  LuNetwork,
  LuScanLine
} from "react-icons/lu";
import { useQuantityFormatter } from "~/hooks";
import { buildMaterialsList, type MaterialRow } from "./materials-list";
import { useLabels, useMethodEditor } from "./state/hooks";
import { operationLabels, type RowKey } from "./state/model";
import {
  useBinNames,
  useConsumptionLabel,
  useSourceLabel
} from "./useConsumptionLabel";

type ConsumptionType = MaterialConsumption["consumption"]["type"];

/** A kit part a step takes from a kit line, as the tree lists it under the step. */
export type StepKitUse = { kit: RowKey; itemId: string; quantity: number };

type MaterialFacts = {
  /** Each part line's source, tracking and consumption, by its row. */
  rows: ReadonlyMap<RowKey, MaterialRow>;
  /** The kit parts each step takes, by the step's row. */
  kitUses: ReadonlyMap<RowKey, StepKitUse[]>;
  /** "1", "1a": each operation's label. */
  operations: ReadonlyMap<RowKey, string>;
  onOpenChild: (childMethodId: string) => void;
};

const MaterialFactsContext = createContext<MaterialFacts | null>(null);

/**
 * Works out how each part is supplied, tracked and consumed once for the whole
 * tree, with `buildMaterialsList`: the derivation the part panel uses, so the
 * two never disagree.
 */
export function MaterialFactsProvider({
  onOpenChild,
  children
}: {
  onOpenChild: (childMethodId: string) => void;
  children: ReactNode;
}) {
  const model = useMethodEditor((s) => s.model);
  const kitContents = useMethodEditor((s) => s.head.kitContents);
  const childMethods = useMethodEditor((s) => s.head.childMethods);
  const recorded = useMethodEditor((s) => s.head.recorded);
  // The store's labels, not the head's: they hold items picked since the load.
  const labels = useLabels();
  const value = useMemo<MaterialFacts>(() => {
    const rows = new Map<RowKey, MaterialRow>();
    const kitUses = new Map<RowKey, StepKitUse[]>();
    const groups = buildMaterialsList(
      model,
      { kitContents, labels, childMethods },
      recorded
    );
    for (const group of groups)
      for (const row of group.rows) {
        rows.set(row.key, row);
        for (const part of row.kitParts ?? [])
          for (const use of part.uses) {
            const at = {
              kit: row.key,
              itemId: part.itemId,
              quantity: use.quantity
            };
            const list = kitUses.get(use.step);
            if (list) list.push(at);
            else kitUses.set(use.step, [at]);
          }
      }
    return {
      rows,
      kitUses,
      operations: operationLabels(model),
      onOpenChild
    };
  }, [model, kitContents, childMethods, recorded, labels, onOpenChild]);
  return (
    <MaterialFactsContext.Provider value={value}>
      {children}
    </MaterialFactsContext.Provider>
  );
}

export function useMaterialFacts(): MaterialFacts | null {
  return useContext(MaterialFactsContext);
}

const CONSUMPTION_ICONS = {
  scan: LuScanLine,
  backflush: LuArrowDownToLine,
  made: LuFactory,
  noStock: LuMinus,
  notIssued: LuMinus
} satisfies Record<ConsumptionType, unknown>;

/** How the floor consumes a part at its operation, as a mark with its words. */
export function ConsumptionMark({
  type,
  operation,
  note,
  showWords = false,
  className
}: {
  type: ConsumptionType;
  /** The label of the operation that consumes the part. */
  operation: string | null;
  /** Said after the words, as "(first operation, none set)". */
  note?: string;
  /** Says the words without the operation beside the mark, on a wide pane. */
  showWords?: boolean;
  className?: string;
}) {
  const consumptionLabel = useConsumptionLabel();
  const words = consumptionLabel(type, operation);
  const label = note ? `${words} ${note}` : words;
  const Icon = CONSUMPTION_ICONS[type];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className={cn(
            "flex shrink-0 items-center gap-1 text-muted-foreground",
            className
          )}
        >
          <Icon className="size-3.5 shrink-0" />
          {showWords && (
            <span aria-hidden className="text-xs @max-[44rem]:hidden">
              {consumptionLabel(type, null)}
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A part line's facts beside its quantity in the tree: where it comes from
 * (its bins, Buy, or its own method's flow), its tracking and how the floor
 * consumes it.
 */
export function MaterialMarks({ row }: { row: MaterialRow }) {
  const { t } = useLingui();
  const facts = useMaterialFacts();
  const sourceLabel = useSourceLabel();
  const binNames = useBinNames();
  const { source, tracking, consumption, at } = row.consumption;
  const operation = at ? (facts?.operations.get(at.operationId) ?? "") : null;
  const sourceText = sourceLabel(source);
  const bins =
    source.type === "pick" ? binNames(source.storageUnitIds).join(", ") : "";
  return (
    <>
      {source.type === "make" && row.childMethodId ? (
        <button
          type="button"
          onClick={() => facts?.onOpenChild(row.childMethodId!)}
          aria-label={t`Open flow`}
          title={`${sourceText} · ${t`Open flow`}`}
          className="grid size-6 shrink-0 place-items-center rounded text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LuNetwork className="size-3.5" />
        </button>
      ) : source.type === "buy" ? (
        <span className="shrink-0 text-xs">
          <Trans>Buy to order</Trans>
        </span>
      ) : bins ? (
        <span className="max-w-32 truncate text-xs" title={sourceText}>
          {bins}
        </span>
      ) : null}
      {(tracking === "Batch" || tracking === "Serial") && (
        <Badge variant="gray" className="shrink-0">
          {tracking === "Batch" ? <Trans>Batch</Trans> : <Trans>Serial</Trans>}
        </Badge>
      )}
      <ConsumptionMark
        type={consumption.type}
        operation={operation}
        note={at?.byDefault ? t`(first operation, none set)` : undefined}
        showWords
        className={cn(at?.byDefault && "text-amber-600")}
      />
    </>
  );
}

/** A job line's quantity as issued so far against its estimate, with its lots and serials. */
export function IssuedQuantity({ row }: { row: MaterialRow }) {
  const formatQuantity = useQuantityFormatter();
  if (!row.issued) return null;
  const quantity = formatQuantity(row.issued.quantity);
  const unit = row.unit ?? "";
  const required =
    row.issued.required == null ? null : formatQuantity(row.issued.required);
  const serial = row.consumption.tracking === "Serial";
  const tracked = row.issued.tracked
    .map(({ readableId, quantity: lot }) =>
      serial ? readableId : `${readableId} ×${formatQuantity(lot)}`
    )
    .join(", ");
  return (
    <span
      className="whitespace-nowrap tabular-nums text-foreground"
      title={tracked || undefined}
    >
      {required == null ? (
        `${quantity} ${unit}`
      ) : (
        <Trans>
          {quantity} of {required} {unit}
        </Trans>
      )}
    </span>
  );
}
