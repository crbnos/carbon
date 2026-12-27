// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import {
  Button,
  Combobox,
  IconButton,
  NumberField,
  NumberInput,
  toastError
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LuPlus, LuTrash } from "react-icons/lu";
import { Hidden } from "~/components/Form";
import { useUser } from "~/hooks";

export type ItemTrackingType =
  | "Inventory"
  | "Non-Inventory"
  | "Serial"
  | "Batch";

/** A unit the page opens with: from a serial, an NCR line or a return line. */
export type PrefilledReworkUnit = {
  trackedEntityId?: string;
  /** Known for a saved unit; otherwise the shelf that holds the serial or lot. */
  storageUnitId?: string;
  quantity: number;
  nonConformanceItemId?: string;
  salesReturnOrderLineId?: string;
};

/** One place the item's stock sits: a serial or lot on a shelf, or an
 *  untracked quantity on a shelf. */
type Stock = {
  key: string;
  trackedEntityId: string | null;
  readableId: string | null;
  storageUnitId: string | null;
  storageUnitName: string | null;
  onHand: number;
  status: string | null;
};

type Row = {
  id: number;
  /** The Stock key, or empty until the user picks. */
  stockKey: string;
  quantity: number;
  /** A prefilled serial or lot whose shelf is not known until stock loads. */
  trackedEntityId?: string;
  storageUnitId?: string;
  nonConformanceItemId?: string;
  salesReturnOrderLineId?: string;
};

// A unit on an open NCR is On Hold; the rework job is how it leaves the hold.
const REWORKABLE = new Set(["Available", "On Hold"]);
// As the jobReworkUnit trigger: a serial is on one open rework job at a time.
const CLOSED_JOB = new Set(["Completed", "Closed", "Cancelled"]);

const stockKey = (
  trackedEntityId: string | null,
  storageUnitId: string | null
) => `${trackedEntityId ?? ""}|${storageUnitId ?? ""}`;

type ReworkUnitsInputProps = {
  /** The job being edited: its own serials stay pickable. */
  jobId?: string;
  itemId: string;
  locationId: string;
  trackingType: ItemTrackingType | null;
  prefilled?: PrefilledReworkUnit[];
  /** Called with the units' total each time a change to the rows may move it. */
  onTotalChange: (total: number) => void;
};

const NO_UNITS: PrefilledReworkUnit[] = [];

type StockQuery = {
  itemId: string;
  locationId: string;
  companyId: string;
  jobId?: string;
  isTracked: boolean;
  isSerial: boolean;
};

type LoadedStock = {
  /** What a row may take, sorted for the picker. */
  stock: Stock[];
  /** Every place read, pickable or not, for a held serial's name. */
  all: Stock[];
  /** Serials another open rework job holds. */
  taken: Set<string>;
};

/**
 * Reads the item's stock at the location, each serial or lot's status and the
 * serials other open rework jobs hold. Null once `isCancelled` says the answer
 * is no longer wanted.
 */
async function loadReworkStock(
  carbon: SupabaseClient<Database>,
  { itemId, locationId, companyId, jobId, isTracked, isSerial }: StockQuery,
  isCancelled: () => boolean
): Promise<LoadedStock | { error: PostgrestError } | null> {
  const onHand = await carbon.rpc("get_item_quantities_by_tracking_id", {
    item_id: itemId,
    company_id: companyId,
    location_id: locationId
  });
  if (isCancelled()) return null;
  if (onHand.error) return { error: onHand.error };
  // Project stock sits on the same shelf: the issue counts it all.
  const byKey = new Map<string, Stock>();
  for (const row of onHand.data ?? []) {
    if (isTracked !== !!row.trackedEntityId) continue;
    const key = stockKey(row.trackedEntityId, row.storageUnitId);
    const prior = byKey.get(key);
    byKey.set(key, {
      key,
      trackedEntityId: row.trackedEntityId,
      readableId: row.readableId,
      storageUnitId: row.storageUnitId,
      storageUnitName: row.storageUnitName,
      onHand: (prior?.onHand ?? 0) + Number(row.quantity),
      status: null
    });
  }
  const all = [...byKey.values()];
  const entityIds = [
    ...new Set(
      all.flatMap((s) => (s.trackedEntityId ? [s.trackedEntityId] : []))
    )
  ];
  const statuses = new Map<string, string>();
  if (entityIds.length > 0) {
    const entities = await carbon
      .from("trackedEntity")
      .select("id, status")
      .in("id", entityIds)
      .eq("companyId", companyId);
    if (isCancelled()) return null;
    if (entities.error) return { error: entities.error };
    for (const entity of entities.data ?? []) {
      statuses.set(entity.id, entity.status);
    }
  }
  const taken = new Set<string>();
  if (isSerial && entityIds.length > 0) {
    let held = carbon
      .from("jobReworkUnit")
      .select("trackedEntityId, job!jobReworkUnit_jobId_fkey(status)")
      .in("trackedEntityId", entityIds)
      .eq("companyId", companyId);
    if (jobId) held = held.neq("jobId", jobId);
    const heldUnits = await held;
    if (isCancelled()) return null;
    if (heldUnits.error) return { error: heldUnits.error };
    for (const unit of heldUnits.data ?? []) {
      if (unit.trackedEntityId && !CLOSED_JOB.has(unit.job?.status ?? "")) {
        taken.add(unit.trackedEntityId);
      }
    }
  }
  const stock = all
    .map((s) => ({
      ...s,
      status: s.trackedEntityId
        ? (statuses.get(s.trackedEntityId) ?? null)
        : null
    }))
    .filter(
      (s) =>
        s.onHand > 0 &&
        (!s.trackedEntityId ||
          (s.status &&
            REWORKABLE.has(s.status) &&
            !taken.has(s.trackedEntityId)))
    )
    .sort((a, b) =>
      (a.readableId ?? a.storageUnitName ?? "").localeCompare(
        b.readableId ?? b.storageUnitName ?? "",
        undefined,
        { numeric: true }
      )
    );
  return { stock, all, taken };
}

/** The stock a row with no shelf yet belongs to, once the stock is known. */
function stockForRow(row: Row, stock: Stock[]) {
  // A saved unit names its shelf; a serial or lot from elsewhere takes the
  // shelf that holds it.
  if (row.storageUnitId) {
    const key = stockKey(row.trackedEntityId ?? null, row.storageUnitId);
    return stock.find((s) => s.key === key);
  }
  if (row.trackedEntityId) {
    return stock.find((s) => s.trackedEntityId === row.trackedEntityId);
  }
  return undefined;
}

/** A prefilled serial or lot takes the shelf that holds it. */
function placeRows(rows: Row[], stock: Stock[]) {
  return rows.map((row) => {
    if (row.stockKey) return row;
    const found = stockForRow(row, stock);
    return found
      ? {
          ...row,
          stockKey: found.key,
          quantity: Math.min(row.quantity, found.onHand)
        }
      : row;
  });
}

const totalOf = (rows: Row[]) =>
  rows.reduce((sum, row) => sum + (row.stockKey ? row.quantity : 0), 0);

/**
 * The rows and the next row's id. Every change goes through `write`, which
 * tells the parent the new total in the same update.
 */
function useReworkRows(
  prefilled: PrefilledReworkUnit[],
  onTotalChange: (total: number) => void
) {
  const [rows, setRows] = useState<Row[]>(() =>
    prefilled.map((unit, index) => ({
      id: index,
      stockKey: "",
      quantity: unit.quantity,
      trackedEntityId: unit.trackedEntityId,
      storageUnitId: unit.storageUnitId,
      nonConformanceItemId: unit.nonConformanceItemId,
      salesReturnOrderLineId: unit.salesReturnOrderLineId
    }))
  );
  // The rows as last written: the stock load finishes outside a render, where
  // a closure's rows are stale.
  const latest = useRef(rows);
  const nextId = useRef(prefilled.length);
  // The stock load must not start again because the parent passed a new function.
  const notify = useRef(onTotalChange);
  useEffect(() => {
    notify.current = onTotalChange;
  }, [onTotalChange]);

  const write = useCallback((change: (rows: Row[]) => Row[]) => {
    const next = change(latest.current);
    latest.current = next;
    setRows(next);
    notify.current(totalOf(next));
  }, []);

  const update = (id: number, patch: Partial<Row>) =>
    write((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row))
    );
  const add = (quantity: number) => {
    const id = nextId.current;
    nextId.current = id + 1;
    write((current) => [...current, { id, stockKey: "", quantity }]);
  };
  const remove = (id: number) =>
    write((current) => current.filter((row) => row.id !== id));

  return { rows, write, update, add, remove };
}

/** The item's pickable stock at the location, read again when either changes. */
function useReworkStock({
  jobId,
  itemId,
  locationId,
  trackingType,
  prefilled,
  onLoaded
}: {
  jobId?: string;
  itemId: string;
  locationId: string;
  trackingType: ItemTrackingType | null;
  prefilled: PrefilledReworkUnit[];
  /** Stable: a new function reads the stock again. */
  onLoaded: (stock: Stock[]) => void;
}) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const isSerial = trackingType === "Serial";
  const isTracked = trackingType === "Serial" || trackingType === "Batch";

  const [stock, setStock] = useState<Stock[]>([]);
  // A count, not a flag: a load that was replaced ends without clearing the
  // one that replaced it.
  const [pendingLoads, setPendingLoads] = useState(0);
  // Prefilled serials another open rework job already holds.
  const [heldElsewhere, setHeldElsewhere] = useState<string[]>([]);
  const [prefilledIds] = useState(() =>
    prefilled.flatMap((unit) =>
      unit.trackedEntityId ? [unit.trackedEntityId] : []
    )
  );

  useEffect(() => {
    if (!carbon || !itemId || !locationId || !trackingType) {
      setStock([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setPendingLoads((count) => count + 1);
      try {
        const loaded = await loadReworkStock(
          carbon,
          {
            itemId,
            locationId,
            companyId: company.id,
            jobId,
            isTracked,
            isSerial
          },
          () => cancelled
        );
        if (cancelled || !loaded) return;
        if ("error" in loaded) {
          toastError(t`Failed to load the item's stock`, loaded.error);
          return;
        }
        setStock(loaded.stock);
        setHeldElsewhere(
          prefilledIds
            .filter((id) => loaded.taken.has(id))
            .map(
              (id) =>
                loaded.all.find((s) => s.trackedEntityId === id)?.readableId ??
                id
            )
        );
        onLoaded(loaded.stock);
      } finally {
        setPendingLoads((count) => count - 1);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [
    carbon,
    company.id,
    jobId,
    isSerial,
    prefilledIds,
    itemId,
    locationId,
    trackingType,
    isTracked,
    onLoaded,
    t
  ]);

  return { stock, isLoading: pendingLoads > 0, heldElsewhere };
}

/**
 * The units a rework job takes from stock, posted as the `units` JSON field.
 * A serial row is one unit; a lot or untracked row takes a quantity up to
 * what the shelf holds.
 */
const ReworkUnitsInput = ({
  jobId,
  itemId,
  locationId,
  trackingType,
  prefilled = NO_UNITS,
  onTotalChange
}: ReworkUnitsInputProps) => {
  const isSerial = trackingType === "Serial";
  const isTracked = trackingType === "Serial" || trackingType === "Batch";

  const { rows, write, update, add, remove } = useReworkRows(
    prefilled,
    onTotalChange
  );
  const onLoaded = useCallback(
    (loaded: Stock[]) => write((current) => placeRows(current, loaded)),
    [write]
  );
  const { stock, isLoading, heldElsewhere } = useReworkStock({
    jobId,
    itemId,
    locationId,
    trackingType,
    prefilled,
    onLoaded
  });

  const stockByKey = useMemo(
    () => new Map(stock.map((s) => [s.key, s])),
    [stock]
  );

  const units = rows.flatMap((row) => {
    const s = stockByKey.get(row.stockKey);
    if (!s || row.quantity <= 0) return [];
    return [
      {
        trackedEntityId: s.trackedEntityId ?? undefined,
        locationId,
        storageUnitId: s.storageUnitId ?? undefined,
        quantity: row.quantity,
        nonConformanceItemId: row.nonConformanceItemId,
        salesReturnOrderLineId: row.salesReturnOrderLineId
      }
    ];
  });

  const canAdd =
    !!itemId && !!locationId && rows.length < stock.length && !isLoading;

  const heldNames = heldElsewhere.join(", ");

  return (
    <div className="col-span-full flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="text-sm font-medium">
            <Trans>Units to rework</Trans>
          </span>
          <span className="text-xs text-muted-foreground">
            {isSerial ? (
              <Trans>Each serial leaves stock when the job is released</Trans>
            ) : (
              <Trans>Each quantity leaves stock when the job is released</Trans>
            )}
          </span>
        </div>
        <Button
          type="button"
          variant="secondary"
          leftIcon={<LuPlus />}
          onClick={() => add(isSerial ? 1 : 0)}
          isDisabled={!canAdd}
        >
          <Trans>Add unit</Trans>
        </Button>
      </div>
      <div className="rounded-lg border border-border">
        {rows.length === 0 ? (
          <NoUnits
            itemId={itemId}
            locationId={locationId}
            isLoading={isLoading}
            hasStock={stock.length > 0}
          />
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => (
              <ReworkUnitRow
                key={row.id}
                row={row}
                rows={rows}
                stock={stock}
                picked={stockByKey}
                isSerial={isSerial}
                isTracked={isTracked}
                isLoading={isLoading}
                onChange={update}
                onRemove={remove}
              />
            ))}
          </ul>
        )}
      </div>
      {heldElsewhere.length > 0 && (
        <p className="text-xs text-muted-foreground">
          <Trans>{heldNames} is already on an open rework job</Trans>
        </p>
      )}
      {/* The hidden field shows the units' refusal under the list. */}
      <Hidden name="units" value={JSON.stringify(units)} />
    </div>
  );
};

function NoUnits({
  itemId,
  locationId,
  isLoading,
  hasStock
}: {
  itemId: string;
  locationId: string;
  isLoading: boolean;
  hasStock: boolean;
}) {
  const { t } = useLingui();
  let text = t`Add the units this job reworks`;
  if (!itemId) text = t`Pick an item to see its stock`;
  else if (!locationId) text = t`Pick a location to see its stock`;
  else if (isLoading) text = t`Loading stock…`;
  else if (!hasStock) text = t`None of this item is in stock at this location`;
  return (
    <p className="px-4 py-6 text-center text-sm text-muted-foreground">
      {text}
    </p>
  );
}

function ReworkUnitRow({
  row,
  rows,
  stock,
  picked,
  isSerial,
  isTracked,
  isLoading,
  onChange,
  onRemove
}: {
  row: Row;
  rows: Row[];
  stock: Stock[];
  picked: Map<string, Stock>;
  isSerial: boolean;
  isTracked: boolean;
  isLoading: boolean;
  onChange: (id: number, patch: Partial<Row>) => void;
  onRemove: (id: number) => void;
}) {
  const { t } = useLingui();
  const s = picked.get(row.stockKey);
  const quantityLocked = isSerial || !s;

  const optionLabel = (option: Stock) => {
    const shelf = option.storageUnitName ?? t`No storage unit`;
    if (!option.trackedEntityId) return shelf;
    const name = option.readableId ?? option.trackedEntityId;
    return isSerial
      ? `${name} · ${shelf}`
      : `${name} · ${shelf} (${option.onHand})`;
  };
  const taken = new Set(
    rows.filter((other) => other.id !== row.id).map((other) => other.stockKey)
  );
  const options = stock
    .filter((option) => !taken.has(option.key))
    .map((option) => ({
      value: option.key,
      label: optionLabel(option),
      helperRight: option.status === "On Hold" ? t`On Hold` : undefined
    }));
  const lotPlaceholder = isTracked ? t`Pick a lot` : t`Pick a storage unit`;

  return (
    <li className="flex items-center gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <Combobox
          aria-label={isTracked ? t`Serial or lot` : t`Storage unit`}
          size="sm"
          value={row.stockKey}
          options={options}
          isLoading={isLoading}
          placeholder={isSerial ? t`Pick a serial` : lotPlaceholder}
          onChange={(value) => {
            const next = picked.get(value);
            onChange(row.id, {
              stockKey: value,
              trackedEntityId: next?.trackedEntityId ?? undefined,
              quantity: isSerial
                ? 1
                : Math.min(
                    row.quantity || (next?.onHand ?? 0),
                    next?.onHand ?? 0
                  )
            });
          }}
        />
      </div>
      <div className="w-28 shrink-0">
        <NumberField
          aria-label={t`Quantity`}
          value={row.quantity}
          minValue={0}
          maxValue={s?.onHand}
          step={INPUT_STEP.quantity}
          formatOptions={INPUT_FORMAT.quantity}
          isReadOnly={quantityLocked}
          onChange={(value) =>
            onChange(row.id, {
              quantity: Number.isNaN(value) ? 0 : value
            })
          }
        >
          <NumberInput size="sm" />
        </NumberField>
      </div>
      <IconButton
        aria-label={t`Remove unit`}
        icon={<LuTrash />}
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={() => onRemove(row.id)}
      />
    </li>
  );
}

export default ReworkUnitsInput;
