// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PageGate } from "@carbon/database/access";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import {
  type CurrencyRate,
  convertUnitPrice,
  supplierPriceForQuantity
} from "@carbon/database/supplier-part-price";
import type {
  PriceBreak,
  SupplierPartPricing,
  SupplierPriceMap
} from "./shared.models";

/**
 * Core sync lookup: given price break tiers and a requested quantity,
 * return the unit price from the highest qualifying tier
 * (where tier.quantity <= requestedQty). Falls back to fallbackPrice.
 */
export function lookupPriceFromBreaks(
  priceBreaks: PriceBreak[],
  requestedQty: number,
  fallbackPrice: number
): number {
  const eligible = priceBreaks.filter((pb) => pb.quantity <= requestedQty);
  if (eligible.length) {
    return eligible.reduce((best, pb) =>
      pb.quantity > best.quantity ? pb : best
    ).unitPrice;
  }
  return fallbackPrice;
}

/**
 * Map-aware wrapper: look up itemId in a SupplierPriceMap, then resolve
 * via lookupPriceFromBreaks. Used by useLineCosts for BOM tree costing.
 */
export function lookupBuyPriceFromMap(
  itemId: string,
  requestedQty: number,
  priceMap: SupplierPriceMap,
  fallbackCost: number
): number {
  const entry = priceMap[itemId];
  if (!entry) return fallbackCost;
  return lookupPriceFromBreaks(
    entry.priceBreaks,
    requestedQty,
    entry.fallbackUnitPrice ?? fallbackCost
  );
}

/**
 * What a "Purchase to Order" quote material's unit cost IS: a typed cost wins,
 * anything else re-resolves from supplier price breaks. Every reader of a
 * bought-to-order cost must go through this — reaching for
 * lookupBuyPriceFromMap directly silently ignores a typed cost.
 *
 * Mirrored in `packages/database/src/methods.ts`.
 */
export function resolveBuyUnitCost(
  material: {
    itemId: string;
    unitCost: number;
    unitCostSource?: string | null;
  },
  requestedQty: number,
  priceMap: SupplierPriceMap
): number {
  if (material.unitCostSource === "manual") return material.unitCost;
  return lookupBuyPriceFromMap(
    material.itemId,
    requestedQty,
    priceMap,
    material.unitCost
  );
}

/**
 * Resolve the supplier unit price for a purchase quantity, in the DOCUMENT's
 * currency — what a purchase order or invoice line's `supplierUnitPrice` holds.
 *
 * The supplier part's breaks and price are in its own currency, per purchase
 * unit. A part in the document's currency lands as quoted; any other converts
 * through base at the part currency's current rate and the document's rate
 * (`convertUnitPrice`). With no supplier price for the quantity the
 * `documentFallbackPrice` (already in the document's currency) is used.
 *
 * @param document the document's currency and its exchange rate (foreign per base)
 */
export function resolveSupplierPrice(
  pricing: SupplierPartPricing | null,
  quantity: number,
  document: CurrencyRate,
  documentFallbackPrice: number
): number {
  const supplierPrice = pricing
    ? supplierPriceForQuantity(
        pricing.priceBreaks,
        quantity,
        pricing.supplierUnitPrice
      )
    : null;
  if (supplierPrice === null || !pricing) return documentFallbackPrice;
  return convertUnitPrice(supplierPrice, pricing.currency, document);
}

/**
 * What one invoice bills of a flat charge (a line's add-ons or shipping, a
 * supplier's shipping or tax): its share of the ordered quantity, rounded to
 * the currency, and never more than earlier invoices left. The invoice that
 * bills the rest of the quantity bills the rest of the charge, so the invoices
 * add up to the charge exactly, even after a Draft invoice is edited or
 * deleted.
 */
export function flatChargeShare({
  charge,
  billed,
  quantity,
  remainingQuantity,
  orderedQuantity,
  decimals
}: {
  /** The whole charge on the order line. */
  charge: number;
  /** What non-voided invoices already bill of it. */
  billed: number;
  /** The quantity this invoice bills. */
  quantity: number;
  /** The quantity no invoice bills yet (ordered − invoiced). */
  remainingQuantity: number;
  orderedQuantity: number | null;
  /** The charge currency's settlement decimals. */
  decimals: number;
}): number {
  const left = round(charge - billed);
  if (left === 0 || Math.sign(left) !== Math.sign(charge)) return 0;
  const ordered = orderedQuantity ?? 0;
  if (ordered <= 0 || quantity >= remainingQuantity) return left;
  const share = round((charge * quantity) / ordered, decimals);
  return Math.abs(share) < Math.abs(left) ? share : left;
}

// A conversion sets the source's status and makes the next document. The
// service function, the posting's rule and the button share these gates.

export const quoteToSalesOrderPermission = Permissions.all(
  Permissions.Sales.Quotes.Edit,
  Permissions.Sales.SalesOrders.Create
) satisfies PageGate;

export const salesRfqToQuotePermission = Permissions.all(
  Permissions.Sales.Rfqs.Edit,
  Permissions.Sales.Quotes.Create
) satisfies PageGate;

export const supplierQuoteToPurchaseOrderPermission = Permissions.all(
  Permissions.Purchasing.SupplierQuotes.Edit,
  Permissions.Purchasing.PurchaseOrders.Create
) satisfies PageGate;

/**
 * The work center an operation keeps when its process changes: the current one
 * while it runs the new process (at the picker's location, when it filters by
 * one), else none. The picker only lists those work centers, so any other value
 * would be saved while the field shows empty.
 */
export function workCenterForProcess({
  workCenterId,
  processWorkCenters,
  locationId
}: {
  workCenterId: string | null | undefined;
  processWorkCenters: { id: string; locationId: string | null }[];
  locationId?: string | null;
}): string {
  if (!workCenterId) return "";
  const runsProcess = processWorkCenters.some(
    (workCenter) =>
      workCenter.id === workCenterId &&
      (!locationId || workCenter.locationId === locationId)
  );
  return runsProcess ? workCenterId : "";
}

// Row diff

// The generic row diff engine. Change notices (items) and project baselines and
// change requests (projects) both compare two lists of plain rows with it. It is
// pure: the caller loads the rows, the engine only classifies them.

// A plain record — DB rows are passed straight through; the engine is generic
// over the shape and only reads the compared field subset + the identity keys.
type Row = Record<string, unknown>;

export type DiffStatus = "added" | "removed" | "modified" | "unchanged";

export type DiffEntry<T> = {
  status: DiffStatus;
  before: T | null;
  after: T | null;
  // Field-level changes for a "modified" entry: { field: { before, after } }.
  changedFields?: Record<string, { before: unknown; after: unknown }>;
};

export type ChangedFields = Record<string, { before: unknown; after: unknown }>;

/**
 * Never compared — audit and tenancy columns that every table carries. A caller
 * adds its own linkage columns through `ignoredFields`.
 */
export const BASE_IGNORED_FIELDS: ReadonlySet<string> = new Set<string>([
  "id",
  "companyId",
  // The customFields JSON bag differs as a copy artifact (null vs {}), surfacing
  // a meaningless "— → Set" on unrelated edits — never diff it as a whole column.
  "customFields",
  "createdAt",
  "createdBy",
  "updatedAt",
  "updatedBy"
]);

/**
 * Loose equality tolerant of the numeric-string ↔ number skew that Supabase
 * returns for NUMERIC columns (a live `quantity` may be `"1"` while a staged one
 * is `1`). null and undefined are the same "empty" value. JSON/array columns
 * (workInstruction, step description, listValues/fileTypes) are separate object
 * instances on the live vs staged side, so they're compared structurally — a
 * reference check would report every non-null one as changed.
 */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === "number" || typeof b === "number") {
    const na = typeof a === "number" ? a : Number(a);
    const nb = typeof b === "number" ? b : Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  }
  if (typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/**
 * The columns to compare for a matched (base, target) pair: every key of the
 * TARGET row minus the ignored set. Deriving from the target row keeps the diff
 * in lockstep with whatever the caller chose to carry; the base row may hold
 * extra columns that must NOT be compared against `undefined`.
 */
export function comparedFields(target: Row, ignored: ReadonlySet<string>) {
  return Object.keys(target).filter((k) => !ignored.has(k));
}

/**
 * Build the field-level change map for a matched (base, target) pair. Returns
 * undefined when nothing changed.
 */
export function diffFields(
  base: Row,
  target: Row,
  ignored: ReadonlySet<string>
): ChangedFields | undefined {
  const changed: ChangedFields = {};
  for (const field of comparedFields(target, ignored)) {
    if (!valuesEqual(base[field], target[field])) {
      changed[field] = {
        before: base[field] ?? null,
        after: target[field] ?? null
      };
    }
  }
  return Object.keys(changed).length > 0 ? changed : undefined;
}

export type DiffRowsOptions = {
  // The target column that holds the matching base row's `id`. A target row
  // with a null/absent value is an added row.
  key: string;
  // Extra columns never compared, on top of `BASE_IGNORED_FIELDS`.
  ignoredFields?: Iterable<string>;
};

/**
 * Match target rows to base rows by `target[key] === base.id`, then classify.
 *   - base row with no target pointing at it            ⇒ removed
 *   - target row with a null/absent key                  ⇒ added
 *   - target whose key references a base row              ⇒ modified | unchanged
 */
export function diffRows<T extends Row = Row>(
  base: T[],
  target: T[],
  { key, ignoredFields }: DiffRowsOptions
): DiffEntry<T>[] {
  const ignored = new Set<string>(BASE_IGNORED_FIELDS);
  for (const field of ignoredFields ?? []) ignored.add(field);

  const entries: DiffEntry<T>[] = [];

  // Index base rows by their id for O(1) lookup, and track which get matched.
  const baseById = new Map<string, T>();
  for (const row of base) {
    const id = row.id;
    if (typeof id === "string") baseById.set(id, row);
  }
  const matchedBaseIds = new Set<string>();

  for (const targetRow of target) {
    const sourceId = targetRow[key];
    const baseRow =
      typeof sourceId === "string" ? baseById.get(sourceId) : undefined;

    if (!baseRow) {
      // No base counterpart — a newly-added row.
      entries.push({ status: "added", before: null, after: targetRow });
      continue;
    }

    matchedBaseIds.add(baseRow.id as string);
    const changedFields = diffFields(baseRow, targetRow, ignored);
    const status: DiffStatus = changedFields ? "modified" : "unchanged";
    entries.push({
      status,
      before: baseRow,
      after: targetRow,
      ...(changedFields ? { changedFields } : {})
    });
  }

  // Any base row nothing pointed at was dropped from the target.
  for (const baseRow of base) {
    const id = baseRow.id;
    if (typeof id === "string" && !matchedBaseIds.has(id)) {
      entries.push({ status: "removed", before: baseRow, after: null });
    }
  }

  return entries;
}
