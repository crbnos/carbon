// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Finished goods in stock for the rework-from-stock tests: a serial item with
// 2 units, a batch item with one lot of 50 and an untracked item with 10, all
// made in house, each unit in stock at 100 on its own cost layer.

import { expect } from "vitest";
import * as production from "~/modules/production/production.server";
import { type Company, seedBatch, USER } from "./company";

const JOBS = { "production.jobs": "all" } as const;

export type ReworkStock = Awaited<ReturnType<typeof reworkStock>>;

export async function reworkStock(
  f: Company,
  costingMethod: "FIFO" | "Average" | "Standard" = "FIFO"
) {
  const serialItemId = `${f.prefix}-rw-serial`;
  const batchItemId = `${f.prefix}-rw-batch`;
  const untrackedItemId = `${f.prefix}-rw-plain`;
  const bin = `${f.prefix}-rw-A1`;
  const entity = (key: string) => `${f.prefix}-rw-${key}`;
  const items = [
    [serialItemId, "Serial", "Fan"],
    [batchItemId, "Batch", "Bracket"],
    [untrackedItemId, "Inventory", "Spacer"]
  ] as const;

  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        items.map(([id, itemTrackingType, name]) => ({
          id,
          readableId: id.toUpperCase(),
          name,
          type: "Part" as const,
          itemTrackingType,
          replenishmentSystem: "Make" as const,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
    // The item insert makes an itemCost row.
    await trx
      .updateTable("itemCost")
      .set({ costingMethod, unitCost: 100, standardCost: 100 })
      .where(
        "itemId",
        "in",
        items.map(([id]) => id)
      )
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .insertInto("storageUnit")
      .values({
        id: bin,
        name: "A1",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();

    const units = [
      { key: "SN-1", itemId: serialItemId, quantity: 1, tracked: true },
      { key: "SN-2", itemId: serialItemId, quantity: 1, tracked: true },
      { key: "LOT-1", itemId: batchItemId, quantity: 50, tracked: true },
      { key: "PLAIN", itemId: untrackedItemId, quantity: 10, tracked: false }
    ];
    await trx
      .insertInto("trackedEntity")
      .values(
        units
          .filter((unit) => unit.tracked)
          .map((unit) => ({
            id: entity(unit.key),
            readableId: `${f.prefix}-${unit.key}`,
            itemId: unit.itemId,
            quantity: unit.quantity,
            status: "Available" as const,
            sourceDocument: "Item",
            sourceDocumentId: unit.itemId,
            companyId: f.companyId,
            createdBy: USER
          }))
      )
      .execute();
    await trx
      .insertInto("itemLedger")
      .values(
        units.map((unit) => ({
          postingDate: f.today,
          entryType: "Positive Adjmt." as const,
          itemId: unit.itemId,
          locationId: f.locationId,
          storageUnitId: bin,
          trackedEntityId: unit.tracked ? entity(unit.key) : null,
          quantity: unit.quantity,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("costLedger")
      .values(
        units.map((unit) => ({
          postingDate: f.today,
          itemLedgerType: "Positive Adjmt." as const,
          costLedgerType: "Direct Cost" as const,
          itemId: unit.itemId,
          quantity: unit.quantity,
          remainingQuantity: unit.quantity,
          cost: 100 * unit.quantity,
          nominalCost: 100 * unit.quantity,
          companyId: f.companyId
        }))
      )
      .execute();
  });

  return {
    serialItemId,
    batchItemId,
    untrackedItemId,
    bin,
    entity,
    serial1: entity("SN-1"),
    serial2: entity("SN-2"),
    lot: entity("LOT-1")
  };
}

/** A rework job of `itemId` straight in the database, with no units. */
export async function insertReworkJob(
  f: Company,
  itemId: string,
  key: string,
  quantity: number,
  status: "Draft" | "Planned" | "Ready" = "Planned"
) {
  const jobId = `${f.prefix}-rwjob-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: `RW-${key}`,
        itemId,
        quantity,
        status,
        reworkFromStock: true,
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return jobId;
}

type ReworkUnit = { trackedEntityId?: string; quantity: number };

/** A Planned rework job of `itemId` with `units` at the stock's bin, released. */
export async function releasedReworkJob(
  as: {
    employee: (
      rules: typeof JOBS
    ) => Parameters<typeof production.releaseCheckedJobs>[0];
  },
  f: Company,
  stock: ReworkStock,
  itemId: string,
  key: string,
  units: ReworkUnit[]
) {
  const quantity = units.reduce((sum, unit) => sum + unit.quantity, 0);
  const jobId = await insertReworkJob(f, itemId, key, quantity);
  await seedBatch(f, (trx) =>
    trx
      .insertInto("jobReworkUnit")
      .values(
        units.map((unit) => ({
          jobId,
          itemId,
          locationId: f.locationId,
          storageUnitId: stock.bin,
          companyId: f.companyId,
          createdBy: USER,
          ...unit
        }))
      )
      .execute()
  );
  const released = await production.releaseCheckedJobs(as.employee(JOBS), {
    jobIds: [jobId],
    purchaseOrdersBySupplierId: {}
  });
  expect(released.unwrap()?.failure).toBeNull();
  return { jobId, quantity };
}

/** Rework labour: DR WIP, CR labour absorption, on the job. */
export async function reworkLabour(f: Company, jobId: string, amount: number) {
  await seedBatch(f, async (trx) => {
    const accounts = await trx
      .selectFrom("accountDefault")
      .select(["workInProgressAccount", "laborAbsorptionAccount"])
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: `${f.prefix}-labour-${jobId}`,
        companyId: f.companyId,
        status: "Provisional",
        postingDate: f.today,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        [
          { accountId: accounts.workInProgressAccount, amount },
          { accountId: accounts.laborAbsorptionAccount, amount: -amount }
        ].map((line) => ({
          ...line,
          description: "Rework labour",
          quantity: 1,
          documentType: "Production Event" as const,
          documentId: jobId,
          journalLineReference: `${f.prefix}-labour`,
          journalId: journal.id,
          companyId: f.companyId
        }))
      )
      .execute();
  });
}
