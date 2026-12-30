// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Inventory at the cutover.

import { sql } from "kysely";
import {
  type DerivedPreCutoverItemResult,
  derivePreCutoverCostLayers,
  type PreCutoverChildAdjustmentInput,
  type PreCutoverCostLayerInput,
  type PreCutoverReliefInput,
  type PreservedInventoryCutoverPlan,
  planPreservedInventoryCutover,
  unitCostAtCutover
} from "../accounting-cutover";
import { withTransaction } from "../client";
import { type CostingMethod, isCostLayer, isCostRelief } from "../cost-relief";
import { readAccountingCutoverDate } from "../journal-posting-status";
import { EPSILON, equals, round } from "../precision";
import type { Database } from "../types";
import {
  ACCOUNTING_ALREADY_SET_UP,
  type AccountDefaults,
  type CutoverArgs,
  type CutoverDb,
  getAccountDefaults
} from "./shared";

export type CutoverInventoryItem = {
  itemId: string;
  readableId: string;
  name: string;
  /** On-hand at the cutover across every location (`itemLedger`). */
  quantity: number;
  /** The unit cost the reset uses (`openingUnitCost`). */
  unitCost: number;
  /** A FIFO or LIFO item's cost from its layers; null for any other item. */
  layerUnitCost: number | null;
  /** True when a cost typed on the Inventory step decides `unitCost`. */
  costOverridden: boolean;
  costingMethod: string;
  inventoryAccountId: string;
};

/** A cutover inventory item with its type, for a link, and its opening value. */
export type CutoverInventoryValuedItem = CutoverInventoryItem & {
  type: ItemType;
  /** `cutoverInventoryValue`: what the opening journal debits for the item. */
  value: number;
};

/** The opening value of the items that land on one inventory account. */
export type CutoverInventoryAccountValue = { accountId: string; value: number };

/** Full inventory cutover valuation and preservation plan, shared by wizard loaders and activation under lock. */
export type CutoverInventoryPlan = {
  valuation: {
    items: CutoverInventoryValuedItem[];
    accounts: CutoverInventoryAccountValue[];
    total: number;
  };
  plan: PreservedInventoryCutoverPlan;
  /** The enable form can switch modes without reading a second snapshot. */
  resetPreview?: PreservedInventoryCutoverPlan;
  hasImportedOpeningLayers: boolean;
  overriddenLayeredItems: {
    itemId: string;
    readableId: string;
    name: string;
    costingMethod: string;
    unitCost: number;
  }[];
};

type ItemType = Database["public"]["Enums"]["itemType"];

/** A row of the cutover inventory query: the item and its type. */
type CutoverInventoryRow = CutoverInventoryItem & { type: ItemType };

type CutoverInventoryItemMeta = {
  itemTrackingType: string;
  layerValue: number | null;
};

/**
 * The unit cost an item opens at. A FIFO or LIFO item takes the cost typed on
 * the wizard's Inventory step, else its layer value. An Average item takes
 * its moving average before cutover. A Standard item takes its standard cost.
 */
export function openingUnitCost(args: {
  costingMethod: string;
  layerUnitCost: number | null;
  typedUnitCost: number | null;
  unitCost: number;
  standardCost: number;
}): { unitCost: number; costOverridden: boolean } {
  if (args.costingMethod === "Standard") {
    return { unitCost: args.standardCost, costOverridden: false };
  }
  if (args.costingMethod === "FIFO" || args.costingMethod === "LIFO") {
    if (args.typedUnitCost !== null) {
      return { unitCost: args.typedUnitCost, costOverridden: true };
    }
    return { unitCost: args.layerUnitCost ?? 0, costOverridden: false };
  }
  return { unitCost: args.unitCost, costOverridden: false };
}

/**
 * The value the opening journal gives an item: exact surviving layer extended
 * cost when derived cleanly for an unoverridden FIFO/LIFO item, else on-hand ×
 * unit cost rounded once. An item with no stock on hand opens with no value.
 */
export function cutoverInventoryValue(
  item: Pick<CutoverInventoryItem, "quantity" | "unitCost"> & {
    costOverridden?: boolean;
    layerValue?: number | null;
  }
): number {
  if (item.quantity <= EPSILON) return 0;
  if (
    !item.costOverridden &&
    item.layerValue !== undefined &&
    item.layerValue !== null
  ) {
    return round(item.layerValue);
  }
  return round(item.quantity * item.unitCost);
}

/**
 * The opening inventory value per inventory account, in the order the items
 * first name each account. Each item is valued by `cutoverInventoryValue` and
 * each account's sum is rounded once. An account with no value is left out.
 */
export function inventoryValueByAccount(
  items: (CutoverInventoryItem & { layerValue?: number | null })[]
): CutoverInventoryAccountValue[] {
  const byAccount = new Map<string, number>();
  for (const item of items) {
    const value = cutoverInventoryValue(item);
    if (value === 0) continue;
    byAccount.set(
      item.inventoryAccountId,
      (byAccount.get(item.inventoryAccountId) ?? 0) + value
    );
  }
  return [...byAccount].map(([accountId, value]) => ({
    accountId,
    value: round(value)
  }));
}

/**
 * What the enable wizard's inventory step shows: every item with its value,
 * the value per inventory account, and the total. Read by the same query as
 * `getCutoverInventory`, and valued as the opening journal values it.
 */
export async function getCutoverInventoryValuation(
  db: CutoverDb,
  args: CutoverArgs
): Promise<{
  items: CutoverInventoryValuedItem[];
  accounts: CutoverInventoryAccountValue[];
  total: number;
}> {
  const snapshot = await readInventorySnapshot(db, {
    ...args,
    defaults: await getAccountDefaults(db, args.companyId)
  });
  const itemsWithLayerValue = snapshot.rows.map((row) => ({
    ...row,
    layerValue: snapshot.metaByItem.get(row.itemId)?.layerValue ?? null
  }));
  const accounts = inventoryValueByAccount(itemsWithLayerValue);
  return {
    items: snapshot.rows.map((row) => ({
      ...row,
      value: cutoverInventoryValue({
        ...row,
        layerValue: snapshot.metaByItem.get(row.itemId)?.layerValue ?? null
      })
    })),
    accounts,
    total: round(accounts.reduce((sum, account) => sum + account.value, 0))
  };
}

/**
 * Per inventory item, the on-hand quantity at the cutover across every
 * location and its unit cost (`openingUnitCost`): the standard cost for a
 * Standard item; for a FIFO or LIFO item, the cost typed on the Inventory
 * step (`accountingCutoverItemCost`), else the value of its stock at the
 * cutover replayed from movements dated before it (`unitCostAtCutover`); for
 * an Average item, the dated valuation through the preceding day. The inventory account follows the
 * item's replenishment, as the postings resolve it.
 */
export async function getCutoverInventory(
  db: CutoverDb,
  args: CutoverArgs
): Promise<CutoverInventoryItem[]> {
  const rows = await inventoryFor(db, {
    ...args,
    defaults: await getAccountDefaults(db, args.companyId)
  });
  return rows.map(({ layerValue: _layerValue, ...item }) => item);
}

/** `getCutoverInventory` for account defaults already read. */
export async function inventoryFor(
  db: CutoverDb,
  args: CutoverArgs & { defaults: AccountDefaults }
): Promise<(CutoverInventoryItem & { layerValue?: number | null })[]> {
  const snapshot = await readInventorySnapshot(db, args);
  return snapshot.rows.map(({ type: _type, ...item }) => ({
    ...item,
    layerValue: snapshot.metaByItem.get(item.itemId)?.layerValue ?? null
  }));
}

/**
 * A receipt or invoice void takes its own layers back. The document can
 * also be gone after a force delete. Only drop stock when the item ledger
 * confirms the reversal was complete before the cutover. A live receipt
 * can receive and return equal quantities of the same item.
 */
function reversedBeforeCutover(
  db: CutoverDb,
  { companyId, cutoverDate }: CutoverArgs
) {
  const reversed = db
    .selectFrom("itemLedger")
    .select(["documentId", "itemId"])
    .where("companyId", "=", companyId)
    .where("documentId", "is not", null)
    .groupBy(["documentId", "itemId"])
    .having(sql`abs(sum("quantity"))`, "<", EPSILON)
    .having(sql`max("postingDate")`, "<", cutoverDate);
  return db
    .selectFrom("costLedger as posted")
    .innerJoin(reversed.as("reversed"), (join) =>
      join
        .onRef("reversed.documentId", "=", "posted.documentId")
        .onRef("reversed.itemId", "=", "posted.itemId")
    )
    .leftJoin("receipt", (join) =>
      join
        .onRef("receipt.companyId", "=", "posted.companyId")
        .onRef("receipt.id", "=", "posted.documentId")
        .on("posted.documentType", "in", [
          "Purchase Receipt",
          "Sales Return Receipt"
        ])
        .on("receipt.status", "!=", "Voided")
    )
    .leftJoin("purchaseInvoice", (join) =>
      join
        .onRef("purchaseInvoice.companyId", "=", "posted.companyId")
        .onRef("purchaseInvoice.id", "=", "posted.documentId")
        .on("posted.documentType", "=", "Purchase Invoice")
        .on("purchaseInvoice.status", "!=", "Voided")
    )
    .select((eb) => [
      "posted.documentId as reversedDocument",
      "posted.itemId as reversedItem",
      eb.fn.min("posted.createdAt").as("postedAt")
    ])
    .where("posted.companyId", "=", companyId)
    .where("posted.documentType", "in", [
      "Purchase Receipt",
      "Sales Return Receipt",
      "Purchase Invoice"
    ])
    .where("posted.adjustment", "=", false)
    .where("posted.appliesToCostLedgerId", "is", null)
    .where("receipt.id", "is", null)
    .where("purchaseInvoice.id", "is", null)
    .groupBy(["posted.documentId", "posted.itemId"]);
}

function extractSourceOrder(metadata: unknown): number | null {
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    return null;
  }
  const record = metadata as Record<string, unknown>;
  const raw =
    record.intraDaySequence ?? record.sourceSequence ?? record.sourceOrder;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  return null;
}

type InventorySnapshot = {
  rows: CutoverInventoryRow[];
  metaByItem: Map<string, CutoverInventoryItemMeta>;
  derivedByItem: Map<string, DerivedPreCutoverItemResult>;
  overriddenItemIds: Set<string>;
  importedOpeningLayerItemIds: Set<string>;
};

async function readInventorySnapshot(
  db: CutoverDb,
  {
    companyId,
    cutoverDate,
    defaults
  }: CutoverArgs & { defaults: AccountDefaults }
): Promise<InventorySnapshot> {
  const layeredItemsSubquery = db
    .selectFrom("itemCost")
    .select("itemId")
    .where("companyId", "=", companyId)
    .where("costingMethod", "in", ["FIFO", "LIFO"]);

  const [
    onHand,
    movements,
    preCutoverChildren,
    leavingSerials,
    typedCosts,
    importedMappings
  ] = await Promise.all([
    db
      .selectFrom("itemLedger")
      .innerJoin("item", (join) =>
        join
          .onRef("item.id", "=", "itemLedger.itemId")
          .onRef("item.companyId", "=", "itemLedger.companyId")
      )
      .leftJoin("itemCost", (join) =>
        join
          .onRef("itemCost.itemId", "=", "item.id")
          .onRef("itemCost.companyId", "=", "item.companyId")
      )
      .select([
        "item.id as itemId",
        "item.readableId",
        "item.name",
        "item.type",
        "item.itemTrackingType",
        "item.replenishmentSystem",
        "itemCost.costingMethod",
        "itemCost.unitCost",
        "itemCost.standardCost",
        sql<number>`sum("itemLedger"."quantity")`.as("quantity")
      ])
      .where("itemLedger.companyId", "=", companyId)
      .where("itemLedger.postingDate", "<", cutoverDate)
      .where("item.itemTrackingType", "!=", "Non-Inventory")
      .groupBy([
        "item.id",
        "item.readableId",
        "item.name",
        "item.type",
        "item.itemTrackingType",
        "item.replenishmentSystem",
        "itemCost.costingMethod",
        "itemCost.unitCost",
        "itemCost.standardCost"
      ])
      .having(sql`sum("itemLedger"."quantity")`, "<>", 0)
      .orderBy("item.readableId")
      .execute(),
    // Pre-cutover inbound layers and outbound reliefs (excluding pre-cutover voids).
    db
      .selectFrom("costLedger")
      .where("costLedger.companyId", "=", companyId)
      .where("costLedger.postingDate", "<", cutoverDate)
      .where("costLedger.itemId", "in", layeredItemsSubquery)
      .where((eb) => eb.or([isCostLayer(eb), isCostRelief(eb)]))
      .leftJoin(
        reversedBeforeCutover(db, { companyId, cutoverDate }).as("voided"),
        (join) =>
          join
            .onRef("voided.reversedDocument", "=", "costLedger.documentId")
            .onRef("voided.reversedItem", "=", "costLedger.itemId")
      )
      // Keep a returned line and its restoration. They draw from and
      // replenish other layers. Drop the original inbound and its reversal.
      .where((eb) =>
        eb.or([
          eb("voided.postedAt", "is", null),
          eb.and([
            eb("costLedger.quantity", "<", 0),
            eb("costLedger.createdAt", "=", eb.ref("voided.postedAt"))
          ]),
          eb.and([
            eb("costLedger.quantity", ">", 0),
            eb("costLedger.createdAt", ">", eb.ref("voided.postedAt"))
          ])
        ])
      )
      .select([
        "costLedger.id",
        "costLedger.itemId",
        "costLedger.quantity",
        "costLedger.cost",
        "costLedger.nominalCost",
        sql<string>`"costLedger"."postingDate"::text`.as("postingDate"),
        sql<string>`to_char("costLedger"."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
          "createdAt"
        ),
        "costLedger.entryNumber",
        "costLedger.projectId",
        "costLedger.trackedEntityId",
        "costLedger.itemLedgerType",
        "costLedger.costLedgerType",
        "costLedger.documentType",
        "costLedger.documentId",
        "costLedger.externalDocumentId",
        "costLedger.supplierId"
      ])
      .orderBy("costLedger.createdAt")
      .orderBy("costLedger.entryNumber")
      .orderBy("costLedger.id")
      .execute(),
    // Pre-cutover child adjustments on FIFO/LIFO layers.
    db
      .selectFrom("costLedger as child")
      .where("child.companyId", "=", companyId)
      .where("child.postingDate", "<", cutoverDate)
      .where("child.adjustment", "=", true)
      .where("child.appliesToCostLedgerId", "is not", null)
      .where("child.itemId", "in", layeredItemsSubquery)
      .select([
        "child.id",
        "child.appliesToCostLedgerId",
        "child.itemId",
        "child.projectId",
        "child.quantity",
        "child.cost",
        "child.nominalCost",
        sql<string>`"child"."postingDate"::text`.as("postingDate"),
        sql<string>`to_char("child"."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
          "createdAt"
        ),
        "child.entryNumber",
        "child.itemLedgerType",
        "child.costLedgerType",
        "child.documentType",
        "child.documentId",
        "child.externalDocumentId",
        "child.supplierId"
      ])
      .orderBy("child.createdAt")
      .orderBy("child.entryNumber")
      .orderBy("child.id")
      .execute(),
    // Serial units leaving on pre-cutover outbound documents (when costLedger.trackedEntityId is null).
    db
      .selectFrom("itemLedger")
      .select(["documentId", "itemId", "projectId", "trackedEntityId"])
      .distinct()
      .where("companyId", "=", companyId)
      .where("postingDate", "<", cutoverDate)
      .where("itemId", "in", layeredItemsSubquery)
      .where("quantity", "<", 0)
      .where("trackedEntityId", "is not", null)
      .where("documentId", "is not", null)
      .execute(),
    db
      .selectFrom("accountingCutoverItemCost")
      .select(["itemId", "unitCost"])
      .where("companyId", "=", companyId)
      .execute(),
    db
      .selectFrom("externalIntegrationMapping")
      .select(["entityId", "externalId", "metadata"])
      .where("companyId", "=", companyId)
      .where("entityType", "=", "openingInventoryLayer")
      .execute()
  ]);

  // A later invoice or void can already have changed the live moving average.
  // Activation promotes those later journals separately. Use the same dated
  // rate as the report, one company-wide average per item across all locations.
  const averageByItem = new Map<string, number>();
  if (onHand.some((row) => row.costingMethod === "Average")) {
    const { rows } = await sql<{ itemId: string; unitCost: number }>`
      SELECT DISTINCT "itemId", "unitCost"
      FROM public.get_inventory_valuation(${companyId}, ${cutoverDate}::date - 1)
      WHERE "costingMethod" = 'Average'
    `.execute(db);
    for (const row of rows) averageByItem.set(row.itemId, row.unitCost);
  }

  const typedCostByItem = new Map(
    typedCosts.map((row) => [row.itemId, Number(row.unitCost)])
  );
  const overriddenItemIds = new Set(typedCosts.map((row) => row.itemId));
  const importedMappingByLayerId = new Map(
    importedMappings.map((row) => [row.entityId, row])
  );

  const leavingByDocItemStripe = new Map<string, string[]>();
  for (const row of leavingSerials) {
    if (!row.documentId || !row.trackedEntityId) continue;
    const key = `${row.documentId}\u0000${row.itemId}\u0000${row.projectId ?? ""}`;
    const list = leavingByDocItemStripe.get(key) ?? [];
    list.push(row.trackedEntityId);
    leavingByDocItemStripe.set(key, list);
  }

  const movementsByItem = Map.groupBy(movements, (row) => row.itemId!);
  const childrenByItem = Map.groupBy(
    preCutoverChildren.filter((child) => child.itemId !== null),
    (child) => child.itemId!
  );

  const derivedByItem = new Map<string, DerivedPreCutoverItemResult>();
  const metaByItem = new Map<string, CutoverInventoryItemMeta>();
  const importedOpeningLayerItemIds = new Set<string>();

  const rows: CutoverInventoryRow[] = onHand.map((row) => {
    // Every item has an itemCost row (its interceptor writes one); one
    // without has no costing method to value its stock by.
    const costingMethod = row.costingMethod;
    if (costingMethod === null) {
      throw new Error(
        `Item ${row.readableId} has stock at the cutover but no item cost record`
      );
    }
    const quantity = Number(row.quantity);
    let layerUnitCost: number | null = null;
    let layerValue: number | null = null;

    if (costingMethod === "FIFO" || costingMethod === "LIFO") {
      const method: CostingMethod = costingMethod;
      const itemMovements = movementsByItem.get(row.itemId) ?? [];
      const layerInputs: PreCutoverCostLayerInput[] = [];
      const reliefInputs: PreCutoverReliefInput[] = [];
      const nonVoidedLayerIds = new Set<string>();

      for (const mov of itemMovements) {
        const movQty = Number(mov.quantity);
        if (movQty > EPSILON) {
          nonVoidedLayerIds.add(mov.id);
          const imported = importedMappingByLayerId.get(mov.id);
          if (imported) {
            importedOpeningLayerItemIds.add(row.itemId);
          }
          layerInputs.push({
            id: mov.id,
            itemId: row.itemId,
            projectId: mov.projectId,
            trackedEntityId: mov.trackedEntityId,
            postingDate: mov.postingDate,
            createdAt: mov.createdAt,
            entryNumber: Number(mov.entryNumber),
            quantity: movQty,
            cost: Number(mov.cost),
            nominalCost: Number(mov.nominalCost),
            itemLedgerType: mov.itemLedgerType,
            costLedgerType: mov.costLedgerType,
            documentType: mov.documentType,
            documentId: mov.documentId,
            externalDocumentId:
              mov.externalDocumentId ?? imported?.externalId ?? null,
            supplierId: mov.supplierId,
            sourceOrder: imported
              ? extractSourceOrder(imported.metadata)
              : null,
            isImportedOpeningLayer: Boolean(imported)
          });
        } else if (movQty < -EPSILON) {
          const trackedEntityIds = mov.trackedEntityId
            ? [mov.trackedEntityId]
            : mov.documentId
              ? (leavingByDocItemStripe.get(
                  `${mov.documentId}\u0000${row.itemId}\u0000${mov.projectId ?? ""}`
                ) ?? [])
              : [];
          reliefInputs.push({
            id: mov.id,
            itemId: row.itemId,
            projectId: mov.projectId,
            postingDate: mov.postingDate,
            createdAt: mov.createdAt,
            entryNumber: Number(mov.entryNumber),
            quantity: -movQty,
            trackedEntityIds
          });
        }
      }

      const childInputs: PreCutoverChildAdjustmentInput[] = (
        childrenByItem.get(row.itemId) ?? []
      )
        .filter(
          (child) =>
            child.appliesToCostLedgerId !== null &&
            nonVoidedLayerIds.has(child.appliesToCostLedgerId)
        )
        .map((child) => ({
          id: child.id,
          appliesToCostLedgerId: child.appliesToCostLedgerId!,
          itemId: row.itemId,
          projectId: child.projectId,
          postingDate: child.postingDate,
          createdAt: child.createdAt,
          entryNumber: Number(child.entryNumber),
          quantity: Number(child.quantity),
          cost: Number(child.cost),
          nominalCost: Number(child.nominalCost),
          itemLedgerType: child.itemLedgerType,
          costLedgerType: child.costLedgerType,
          documentType: child.documentType,
          documentId: child.documentId,
          externalDocumentId: child.externalDocumentId,
          supplierId: child.supplierId
        }));

      const derived = derivePreCutoverCostLayers({
        itemId: row.itemId,
        itemLabel: row.readableId,
        costingMethod: method,
        layers: layerInputs,
        children: childInputs,
        reliefs: reliefInputs,
        fallbackUnitCost: Number(row.unitCost ?? 0)
      });
      derivedByItem.set(row.itemId, derived);

      if (quantity > EPSILON && equals(derived.totalQuantity, quantity)) {
        layerValue = derived.totalExtendedCost;
        layerUnitCost = round(derived.totalExtendedCost / quantity);
      } else {
        // Legacy fallback when pre-cutover on-hand differs from surviving
        // layers (e.g. a job return opening no layer in legacy reset mode).
        const childCostByParent = new Map<string, number>();
        for (const child of childInputs) {
          childCostByParent.set(
            child.appliesToCostLedgerId,
            (childCostByParent.get(child.appliesToCostLedgerId) ?? 0) +
              child.cost
          );
        }
        layerUnitCost = unitCostAtCutover(
          itemMovements.map((mov) => ({
            quantity: Number(mov.quantity),
            cost:
              Number(mov.quantity) > 0
                ? Number(mov.cost) + (childCostByParent.get(mov.id) ?? 0)
                : Number(mov.cost),
            postingDate: mov.postingDate,
            projectId: mov.projectId,
            trackedEntityId: mov.trackedEntityId
          })),
          quantity,
          method,
          Number(row.unitCost ?? 0)
        );
      }
    }

    const { unitCost, costOverridden } = openingUnitCost({
      costingMethod,
      layerUnitCost,
      typedUnitCost: typedCostByItem.get(row.itemId) ?? null,
      unitCost: averageByItem.get(row.itemId) ?? row.unitCost ?? 0,
      standardCost: row.standardCost ?? 0
    });
    const isMade =
      row.replenishmentSystem === "Make" ||
      row.replenishmentSystem === "Buy and Make";
    metaByItem.set(row.itemId, {
      itemTrackingType: row.itemTrackingType,
      layerValue
    });
    return {
      itemId: row.itemId,
      readableId: row.readableId,
      name: row.name,
      type: row.type,
      quantity: round(quantity),
      unitCost,
      layerUnitCost,
      costOverridden,
      costingMethod,
      inventoryAccountId: isMade
        ? defaults.finishedGoodsAccount
        : defaults.rawMaterialsAccount
    };
  });

  return {
    rows,
    metaByItem,
    derivedByItem,
    overriddenItemIds,
    importedOpeningLayerItemIds
  };
}

/**
 * Loads the complete inventory valuation and layer preservation plan at the
 * cutover date — shared by the Inventory & Enable wizard previews and
 * `activateAccounting` under the `companySettings FOR UPDATE` lock.
 */
export async function getCutoverInventoryPlan(
  db: CutoverDb,
  {
    companyId,
    cutoverDate,
    preservePreCutoverLayers,
    includeResetPreview = false
  }: CutoverArgs & {
    preservePreCutoverLayers: boolean;
    includeResetPreview?: boolean;
  }
): Promise<CutoverInventoryPlan> {
  const defaults = await getAccountDefaults(db, companyId);
  const [snapshot, stripeOnHand, locationOnHand, trackedEntityOnHand] =
    await Promise.all([
      readInventorySnapshot(db, { companyId, cutoverDate, defaults }),
      db
        .selectFrom("itemLedger")
        .innerJoin("item", (join) =>
          join
            .onRef("item.id", "=", "itemLedger.itemId")
            .onRef("item.companyId", "=", "itemLedger.companyId")
        )
        .select([
          "itemLedger.itemId",
          "itemLedger.projectId",
          sql<number>`sum("itemLedger"."quantity")`.as("quantity")
        ])
        .where("itemLedger.companyId", "=", companyId)
        .where("itemLedger.postingDate", "<", cutoverDate)
        .where("item.itemTrackingType", "!=", "Non-Inventory")
        .groupBy(["itemLedger.itemId", "itemLedger.projectId"])
        .having(sql`sum("itemLedger"."quantity")`, "<>", 0)
        .execute(),
      db
        .selectFrom("itemLedger")
        .innerJoin("item", (join) =>
          join
            .onRef("item.id", "=", "itemLedger.itemId")
            .onRef("item.companyId", "=", "itemLedger.companyId")
        )
        .select([
          "itemLedger.itemId",
          "itemLedger.locationId",
          "itemLedger.projectId",
          sql<number>`sum("itemLedger"."quantity")`.as("quantity")
        ])
        .where("itemLedger.companyId", "=", companyId)
        .where("itemLedger.postingDate", "<", cutoverDate)
        .where("item.itemTrackingType", "!=", "Non-Inventory")
        .groupBy([
          "itemLedger.itemId",
          "itemLedger.locationId",
          "itemLedger.projectId"
        ])
        .having(sql`sum("itemLedger"."quantity")`, "<>", 0)
        .execute(),
      db
        .selectFrom("itemLedger")
        .innerJoin("item", (join) =>
          join
            .onRef("item.id", "=", "itemLedger.itemId")
            .onRef("item.companyId", "=", "itemLedger.companyId")
        )
        .select([
          "itemLedger.itemId",
          "itemLedger.projectId",
          "itemLedger.trackedEntityId",
          sql<number>`sum("itemLedger"."quantity")`.as("quantity")
        ])
        .where("itemLedger.companyId", "=", companyId)
        .where("itemLedger.postingDate", "<", cutoverDate)
        .where("itemLedger.trackedEntityId", "is not", null)
        .where("item.itemTrackingType", "!=", "Non-Inventory")
        .groupBy([
          "itemLedger.itemId",
          "itemLedger.projectId",
          "itemLedger.trackedEntityId"
        ])
        .having(sql`sum("itemLedger"."quantity")`, "<>", 0)
        .execute()
    ]);

  const itemsWithLayerValue = snapshot.rows.map((row) => ({
    ...row,
    layerValue: snapshot.metaByItem.get(row.itemId)?.layerValue ?? null
  }));
  const accounts = inventoryValueByAccount(itemsWithLayerValue);
  const valuedItems: CutoverInventoryValuedItem[] = snapshot.rows.map(
    (row) => ({
      ...row,
      value: cutoverInventoryValue({
        ...row,
        layerValue: snapshot.metaByItem.get(row.itemId)?.layerValue ?? null
      })
    })
  );
  const valuation = {
    items: valuedItems,
    accounts,
    total: round(accounts.reduce((sum, account) => sum + account.value, 0))
  };

  const planInputs: Parameters<typeof planPreservedInventoryCutover>[0] = {
    preservePreCutoverLayers,
    inventoryItems: valuedItems.map((item) => ({
      itemId: item.itemId,
      readableId: item.readableId,
      name: item.name,
      costingMethod: item.costingMethod,
      itemTrackingType:
        snapshot.metaByItem.get(item.itemId)?.itemTrackingType ?? "Inventory",
      quantity: item.quantity,
      unitCost: item.unitCost,
      value: item.value,
      costOverridden: item.costOverridden,
      inventoryAccountId: item.inventoryAccountId
    })),
    valuationAccounts: valuation.accounts,
    stripeOnHand: stripeOnHand.map((row) => ({
      itemId: row.itemId,
      projectId: row.projectId,
      quantity: Number(row.quantity)
    })),
    locationOnHand: locationOnHand.map((row) => ({
      itemId: row.itemId,
      locationId: row.locationId,
      projectId: row.projectId,
      quantity: Number(row.quantity)
    })),
    trackedEntityOnHand: trackedEntityOnHand.map((row) => ({
      itemId: row.itemId,
      projectId: row.projectId,
      trackedEntityId: row.trackedEntityId!,
      quantity: Number(row.quantity)
    })),
    derivedByItem: snapshot.derivedByItem,
    overriddenItemIds: snapshot.overriddenItemIds,
    importedOpeningLayerItemIds: snapshot.importedOpeningLayerItemIds
  };

  const overriddenLayeredItems = valuedItems
    .filter(
      (item) =>
        (item.costingMethod === "FIFO" || item.costingMethod === "LIFO") &&
        item.quantity > EPSILON &&
        (item.costOverridden || snapshot.overriddenItemIds.has(item.itemId))
    )
    .map((item) => ({
      itemId: item.itemId,
      readableId: item.readableId,
      name: item.name,
      costingMethod: item.costingMethod,
      unitCost: item.unitCost
    }));

  return {
    valuation,
    plan: planPreservedInventoryCutover(planInputs),
    resetPreview:
      includeResetPreview &&
      preservePreCutoverLayers &&
      !snapshot.importedOpeningLayerItemIds.size
        ? planPreservedInventoryCutover({
            ...planInputs,
            preservePreCutoverLayers: false
          })
        : undefined,
    hasImportedOpeningLayers: snapshot.importedOpeningLayerItemIds.size > 0,
    overriddenLayeredItems
  };
}

/**
 * Sets the opening unit cost of a FIFO or LIFO item, or clears it with
 * `null`. Returns a refusal for the user, or null when it saved. Refused after
 * the cutover: the enable has used the costs.
 */
export async function setCutoverItemCost(
  db: CutoverDb,
  {
    companyId,
    userId,
    itemId,
    unitCost
  }: {
    companyId: string;
    userId: string;
    itemId: string;
    unitCost: number | null;
  }
): Promise<string | null> {
  return withTransaction(db, async (trx) => {
    // FOR SHARE: the enable takes FOR UPDATE on the same row, so a cost
    // saved here commits before the enable reads the costs, or is refused.
    if (await readAccountingCutoverDate(trx, companyId)) {
      return ACCOUNTING_ALREADY_SET_UP;
    }
    const cost = await trx
      .selectFrom("itemCost")
      .select("costingMethod")
      .where("itemId", "=", itemId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!cost) return "The item could not be found";
    if (cost.costingMethod !== "FIFO" && cost.costingMethod !== "LIFO") {
      return "Only a FIFO or LIFO item takes a typed opening cost";
    }
    if (unitCost === null) {
      await trx
        .deleteFrom("accountingCutoverItemCost")
        .where("companyId", "=", companyId)
        .where("itemId", "=", itemId)
        .execute();
      return null;
    }
    const value = round(unitCost);
    await trx
      .insertInto("accountingCutoverItemCost")
      .values({ companyId, itemId, unitCost: value, createdBy: userId })
      .onConflict((oc) =>
        oc.columns(["companyId", "itemId"]).doUpdateSet({
          unitCost: value,
          updatedBy: userId,
          updatedAt: sql`now()`
        })
      )
      .execute();
    return null;
  });
}
