// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { insertCompany, locationOf, newCompany, seedBatch } from "./company";
import type { Db } from "./database";

/**
 * A scratch company with one Transfer kanban: From storage unit A, To storage
 * unit B, quantity 5, replenishment level 10, and no stock anywhere.
 */
export async function createKanban(db: Db) {
  const company = newCompany();
  const { prefix, companyId } = company;
  const locationId = `${prefix}-location`;
  const fromId = `${prefix}-su-a`;
  const toId = `${prefix}-su-b`;
  const itemId = `${prefix}-item`;
  const kanbanId = `${prefix}-kanban`;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, { sequences: { stockTransfer: "ST" } });
    await trx
      .insertInto("location")
      .values(locationOf(company, locationId))
      .execute();
    await trx
      .insertInto("storageUnit")
      .values([
        {
          id: fromId,
          name: "A",
          locationId,
          companyId,
          createdBy: "system"
        },
        {
          id: toId,
          name: "B",
          locationId,
          companyId,
          createdBy: "system"
        }
      ])
      .execute();
    await trx
      .insertInto("unitOfMeasure")
      .values({ code: "EA", name: "Each", companyId, createdBy: "system" })
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: itemId,
        readableId: "KB-TEST-ITEM",
        name: "Kanban test item",
        type: "Part",
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("kanban")
      .values({
        id: kanbanId,
        itemId,
        replenishmentSystem: "Transfer",
        quantity: 5,
        replenishmentLevel: 10,
        locationId,
        fromStorageUnitId: fromId,
        storageUnitId: toId,
        companyId,
        createdBy: "system"
      })
      .execute();
  });

  const postLedger = (storageUnitId: string, quantity: number) =>
    db
      .insertInto("itemLedger")
      .values({
        entryType: quantity >= 0 ? "Positive Adjmt." : "Negative Adjmt.",
        documentType: "Inventory Receipt",
        itemId,
        locationId,
        storageUnitId,
        quantity,
        companyId,
        createdBy: "system"
      })
      .execute();

  return {
    db,
    companyId,
    locationId,
    kanbanId,
    fromId,
    toId,
    itemId,
    /** One itemLedger row of `delta` at the To storage unit (B). */
    adjustToBin: (delta: number) => postLedger(toId, delta),
    /** One itemLedger row of `delta` at the From storage unit (A). */
    adjustFromBin: (delta: number) => postLedger(fromId, delta)
  };
}

export type Kanban = Awaited<ReturnType<typeof createKanban>>;
