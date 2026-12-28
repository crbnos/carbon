// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Inventory at the cutover.

import { sql } from "kysely";
import { unitCostAtCutover } from "../accounting-cutover";
import { withTransaction } from "../client";
import { isCostLayer, isCostRelief } from "../cost-relief";
import { readAccountingCutoverDate } from "../journal-posting-status";
import { EPSILON, round } from "../precision";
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

type ItemType = Database["public"]["Enums"]["itemType"];

/** A row of the cutover inventory query: the item and its type. */
type CutoverInventoryRow = CutoverInventoryItem & { type: ItemType };

/**
 * The unit cost an item opens at. A FIFO or LIFO item takes the cost typed on
 * the wizard's Inventory step, else its layer value; an Average item its
 * `itemCost.unitCost`; a Standard item its standard cost.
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
 * The value the opening journal gives an item: on-hand × unit cost, rounded
 * once. An item with no stock on hand opens with no value.
 */
export function cutoverInventoryValue(
  item: Pick<CutoverInventoryItem, "quantity" | "unitCost">
): number {
  return item.quantity > EPSILON ? round(item.quantity * item.unitCost) : 0;
}

/**
 * The opening inventory value per inventory account, in the order the items
 * first name each account. Each item is valued by `cutoverInventoryValue` and
 * each account's sum is rounded once. An account with no value is left out.
 */
export function inventoryValueByAccount(
  items: CutoverInventoryItem[]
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
  const rows = await inventoryRowsFor(db, {
    ...args,
    defaults: await getAccountDefaults(db, args.companyId)
  });
  const accounts = inventoryValueByAccount(rows);
  return {
    items: rows.map((row) => ({ ...row, value: cutoverInventoryValue(row) })),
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
 * an Average item, `itemCost.unitCost`. The inventory account follows the
 * item's replenishment, as the postings resolve it.
 */
export async function getCutoverInventory(
  db: CutoverDb,
  args: CutoverArgs
): Promise<CutoverInventoryItem[]> {
  return inventoryFor(db, {
    ...args,
    defaults: await getAccountDefaults(db, args.companyId)
  });
}

/** `getCutoverInventory` for account defaults already read. */
export async function inventoryFor(
  db: CutoverDb,
  args: CutoverArgs & { defaults: AccountDefaults }
): Promise<CutoverInventoryItem[]> {
  const rows = await inventoryRowsFor(db, args);
  return rows.map(({ type: _type, ...item }) => item);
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

async function inventoryRowsFor(
  db: CutoverDb,
  {
    companyId,
    cutoverDate,
    defaults
  }: CutoverArgs & { defaults: AccountDefaults }
): Promise<CutoverInventoryRow[]> {
  const [onHand, layers, typedCosts] = await Promise.all([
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
        "item.replenishmentSystem",
        "itemCost.costingMethod",
        "itemCost.unitCost",
        "itemCost.standardCost"
      ])
      .having(sql`sum("itemLedger"."quantity")`, "<>", 0)
      .orderBy("item.readableId")
      .execute(),
    // Include the invoice adjustments posted before the cutover.
    db
      .selectFrom("costLedger")
      .where("costLedger.companyId", "=", companyId)
      .where("costLedger.postingDate", "<", cutoverDate)
      .where(
        "costLedger.itemId",
        "in",
        db
          .selectFrom("itemCost")
          .select("itemId")
          .where("companyId", "=", companyId)
          .where("costingMethod", "in", ["FIFO", "LIFO"])
      )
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
      .select((eb) => [
        "costLedger.itemId",
        "costLedger.quantity",
        "costLedger.postingDate",
        "costLedger.projectId",
        "costLedger.trackedEntityId",
        sql<number>`${eb.ref("costLedger.cost")} + coalesce(${eb
          .selectFrom("costLedger as child")
          .select((child) => child.fn.sum<number>("child.cost").as("cost"))
          .whereRef("child.appliesToCostLedgerId", "=", "costLedger.id")
          .whereRef("child.companyId", "=", "costLedger.companyId")
          .where("child.postingDate", "<", cutoverDate)}, 0)`.as("cost")
      ])
      .orderBy("costLedger.createdAt")
      .orderBy("costLedger.entryNumber")
      .execute(),
    db
      .selectFrom("accountingCutoverItemCost")
      .select(["itemId", "unitCost"])
      .where("companyId", "=", companyId)
      .execute()
  ]);
  const typedCostByItem = new Map(
    typedCosts.map((row) => [row.itemId, Number(row.unitCost)])
  );

  const layersByItem = Map.groupBy(layers, (layer) => layer.itemId);

  return onHand.map((row) => {
    // Every item has an itemCost row (its interceptor writes one); one
    // without has no costing method to value its stock by.
    const costingMethod = row.costingMethod;
    if (costingMethod === null) {
      throw new Error(
        `Item ${row.readableId} has stock at the cutover but no item cost record`
      );
    }
    const quantity = Number(row.quantity);
    const layerUnitCost =
      costingMethod === "FIFO" || costingMethod === "LIFO"
        ? unitCostAtCutover(
            layersByItem.get(row.itemId) ?? [],
            quantity,
            costingMethod,
            Number(row.unitCost ?? 0)
          )
        : null;
    const { unitCost, costOverridden } = openingUnitCost({
      costingMethod,
      layerUnitCost,
      typedUnitCost: typedCostByItem.get(row.itemId) ?? null,
      unitCost: Number(row.unitCost ?? 0),
      standardCost: Number(row.standardCost ?? 0)
    });
    const isMade =
      row.replenishmentSystem === "Make" ||
      row.replenishmentSystem === "Buy and Make";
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
