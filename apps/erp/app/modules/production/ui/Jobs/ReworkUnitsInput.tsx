// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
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
import { useEffect, useMemo, useState } from "react";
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
  onTotalChange: (total: number) => void;
};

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
  prefilled = [],
  onTotalChange
}: ReworkUnitsInputProps) => {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();

  const isSerial = trackingType === "Serial";
  const isTracked = trackingType === "Serial" || trackingType === "Batch";

  const [stock, setStock] = useState<Stock[]>([]);
  const [isLoading, setIsLoading] = useState(false);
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
  const [nextId, setNextId] = useState(prefilled.length);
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
      setIsLoading(true);
      const onHand = await carbon.rpc("get_item_quantities_by_tracking_id", {
        item_id: itemId,
        company_id: company.id,
        location_id: locationId
      });
      if (cancelled) return;
      if (onHand.error) {
        setIsLoading(false);
        toastError(t`Failed to load the item's stock`, onHand.error);
        return;
      }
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
      const entityIds = [
        ...new Set(
          [...byKey.values()].flatMap((s) =>
            s.trackedEntityId ? [s.trackedEntityId] : []
          )
        )
      ];
      const statuses = new Map<string, string>();
      if (entityIds.length > 0) {
        const entities = await carbon
          .from("trackedEntity")
          .select("id, status")
          .in("id", entityIds)
          .eq("companyId", company.id);
        if (cancelled) return;
        if (entities.error) {
          setIsLoading(false);
          toastError(t`Failed to load the item's stock`, entities.error);
          return;
        }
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
          .eq("companyId", company.id);
        if (jobId) held = held.neq("jobId", jobId);
        const heldUnits = await held;
        if (cancelled) return;
        if (heldUnits.error) {
          setIsLoading(false);
          toastError(t`Failed to load the item's stock`, heldUnits.error);
          return;
        }
        for (const unit of heldUnits.data ?? []) {
          if (unit.trackedEntityId && !CLOSED_JOB.has(unit.job?.status ?? "")) {
            taken.add(unit.trackedEntityId);
          }
        }
      }
      const next = [...byKey.values()]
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
      setStock(next);
      setHeldElsewhere(
        prefilledIds
          .filter((id) => taken.has(id))
          .map(
            (id) =>
              [...byKey.values()].find((s) => s.trackedEntityId === id)
                ?.readableId ?? id
          )
      );
      setIsLoading(false);
      // A prefilled serial or lot takes the shelf that holds it.
      setRows((current) =>
        current.map((row) => {
          if (row.stockKey) return row;
          // A saved unit names its shelf; a serial or lot from elsewhere
          // takes the shelf that holds it.
          const found = row.storageUnitId
            ? next.find(
                (s) =>
                  s.key ===
                  stockKey(
                    row.trackedEntityId ?? null,
                    row.storageUnitId ?? null
                  )
              )
            : row.trackedEntityId
              ? next.find((s) => s.trackedEntityId === row.trackedEntityId)
              : undefined;
          return found
            ? {
                ...row,
                stockKey: found.key,
                quantity: Math.min(row.quantity, found.onHand)
              }
            : row;
        })
      );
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
    t
  ]);

  const stockByKey = useMemo(
    () => new Map(stock.map((s) => [s.key, s])),
    [stock]
  );

  const total = rows.reduce(
    (sum, row) => sum + (row.stockKey ? row.quantity : 0),
    0
  );
  useEffect(() => {
    onTotalChange(total);
  }, [total, onTotalChange]);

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

  const optionLabel = (s: Stock) => {
    const shelf = s.storageUnitName ?? t`No storage unit`;
    if (!s.trackedEntityId) return shelf;
    const name = s.readableId ?? s.trackedEntityId;
    return isSerial ? `${name} · ${shelf}` : `${name} · ${shelf} (${s.onHand})`;
  };

  const optionsFor = (row: Row) => {
    const taken = new Set(
      rows.filter((other) => other.id !== row.id).map((other) => other.stockKey)
    );
    return stock
      .filter((s) => !taken.has(s.key))
      .map((s) => ({
        value: s.key,
        label: optionLabel(s),
        helperRight: s.status === "On Hold" ? t`On Hold` : undefined
      }));
  };

  const update = (id: number, patch: Partial<Row>) =>
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row))
    );

  const addRow = () => {
    setRows((current) => [
      ...current,
      { id: nextId, stockKey: "", quantity: isSerial ? 1 : 0 }
    ]);
    setNextId((id) => id + 1);
  };

  const canAdd =
    !!itemId && !!locationId && rows.length < stock.length && !isLoading;

  const heldNames = heldElsewhere.join(", ");

  const emptyText = !itemId
    ? t`Pick an item to see its stock`
    : !locationId
      ? t`Pick a location to see its stock`
      : isLoading
        ? t`Loading stock…`
        : stock.length === 0
          ? t`None of this item is in stock at this location`
          : null;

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
          onClick={addRow}
          isDisabled={!canAdd}
        >
          <Trans>Add unit</Trans>
        </Button>
      </div>
      <div className="rounded-lg border border-border">
        {rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {emptyText ?? t`Add the units this job reworks`}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const s = stockByKey.get(row.stockKey);
              const quantityLocked = isSerial || !s;
              return (
                <li key={row.id} className="flex items-center gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <Combobox
                      aria-label={
                        isTracked ? t`Serial or lot` : t`Storage unit`
                      }
                      size="sm"
                      value={row.stockKey}
                      options={optionsFor(row)}
                      isLoading={isLoading}
                      placeholder={
                        isSerial
                          ? t`Pick a serial`
                          : isTracked
                            ? t`Pick a lot`
                            : t`Pick a storage unit`
                      }
                      onChange={(value) => {
                        const picked = stockByKey.get(value);
                        update(row.id, {
                          stockKey: value,
                          trackedEntityId: picked?.trackedEntityId ?? undefined,
                          quantity: isSerial
                            ? 1
                            : Math.min(
                                row.quantity || (picked?.onHand ?? 0),
                                picked?.onHand ?? 0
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
                        update(row.id, {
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
                    onClick={() =>
                      setRows((current) =>
                        current.filter((other) => other.id !== row.id)
                      )
                    }
                  />
                </li>
              );
            })}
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

export default ReworkUnitsInput;
