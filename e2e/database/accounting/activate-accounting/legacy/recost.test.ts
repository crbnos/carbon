// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the enable's re-cost and the repair's relief take as a layer and as a
// relief (spec section 5, step 3). A company receives 5 parts at 8 and 5 at
// 12 before the cutover, so its opening layer holds 10 at 10; the movements
// after it are re-costed against that layer.

import {
  enableWithStockAtTen,
  type UnbookedCompany,
  glBalance,
  createJob,
  moveBeforeCutover,
  receiveFiveParts,
  shipFiveParts,
  createUnbookedCompany
} from "@e2e/helpers/accounting-activation";
import { USER, unwrap, seed } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { handlesOf } from "@e2e/helpers/handles";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  repairLegacyJournals as journalLegacyDocuments,
  activateAccounting
} from "~/modules/accounting/accounting.service";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { bookAdjustment, invokePosting } from "~/modules/shared/shared.service";

test("the enable's re-cost leaves a job return out of the layers", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockBeforeCutover(company);
  // After it: 2 issued to a job, 1 of them returned.
  const job = await createJob(company);
  for (const adjustmentType of [
    "Negative Adjmt.",
    "Positive Adjmt."
  ] as const) {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "partToOperation",
          id: job.operationId,
          itemId: company.partId,
          materialId: job.materialId,
          quantity: adjustmentType === "Negative Adjmt." ? 2 : 1,
          adjustmentType
        },
        issue
      )
    );
  }

  await enableWithStockAtTen(company);

  // The issue re-costs from the opening layer. The return stays a
  // relief with nothing remaining: it opened no layer.
  expect(await costRows(company, job.jobId)).toEqual([
    { quantity: -2, cost: -20, remainingQuantity: 0 },
    { quantity: 1, cost: 10, remainingQuantity: 0 }
  ]);
  expect(await openingRemaining(company)).toBe(8);
});

test("a serial recost after the cutover keeps its cost and does not block the enable", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockBeforeCutover(company);
  // After it, `recost-serial-unit` relieved a unit at 8 and booked it
  // again at 15, on a layer of its own.
  const unit = await db
    .insertInto("trackedEntity")
    .values({
      itemId: company.partId,
      quantity: 1,
      sourceDocument: "Item",
      sourceDocumentId: company.partId,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const revaluation = (quantity: number, cost: number) => ({
    itemLedgerType:
      quantity < 0
        ? ("Negative Adjmt." as const)
        : ("Positive Adjmt." as const),
    costLedgerType: "Revaluation" as const,
    adjustment: false,
    documentType: null,
    documentId: unit.id,
    itemId: company.partId,
    quantity,
    cost,
    remainingQuantity: quantity > 0 ? quantity : 0,
    trackedEntityId: unit.id,
    postingDate: company.today,
    companyId: company.companyId
  });
  await db
    .insertInto("costLedger")
    .values([revaluation(-1, -8), revaluation(1, 15)])
    .execute();

  await enableWithStockAtTen(company);

  // Not re-costed: the account its difference was booked against is not
  // stored. It still took its unit from the opening layer.
  expect(await costRows(company, unit.id)).toEqual([
    { quantity: -1, cost: -8, remainingQuantity: 0 },
    { quantity: 1, cost: 15, remainingQuantity: 1 }
  ]);
  expect(await openingRemaining(company)).toBe(9);
  expect(await recostJournals(company)).toEqual([]);
});

test("a legacy purchase return carried at no cost gets its pair, and the re-cost adjusts it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockBeforeCutover(company);
  // After it: 1 part returned to the supplier at no cost, with no
  // journal.
  const shipmentId = `${company.prefix}-return`;
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("shipment")
      .values({
        id: shipmentId,
        shipmentId: "RTN-1",
        sourceDocument: "Purchase Return Order",
        sourceDocumentId: `${company.prefix}-purchase-return`,
        locationId: company.locationId,
        status: "Posted",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("costLedger")
      .values({
        itemLedgerType: "Purchase",
        costLedgerType: "Direct Cost",
        adjustment: false,
        documentType: "Purchase Return Shipment",
        documentId: shipmentId,
        itemId: company.partId,
        quantity: -1,
        cost: 0,
        remainingQuantity: 0,
        postingDate: company.today,
        companyId: company.companyId
      })
      .execute();
  });

  const result = await enableWithStockAtTen(company);
  expect(result.legacyJournals.returnShipments).toBe(1);

  // The re-cost found the pair written at zero and moved the part's 10
  // from inventory to GR/IR, signed by the GR/IR account's class.
  expect(await costRows(company, shipmentId)).toEqual([
    { quantity: -1, cost: -10, remainingQuantity: 0 }
  ]);
  expect(await recostJournals(company)).toEqual(["Purchase Return Shipment"]);
  expect(await glBalance(company, "grni")).toBeCloseTo(90, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(90, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
});

test("the enable re-costs a LIFO item's legacy shipment from the newest layer", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await setCostingMethod(company, "LIFO");
  await stockBeforeCutover(company);
  // After it: 5 received at 14, then 5 shipped, as a company with
  // accounting off left it (no "Sale" row, no relief, no journal).
  const lastIn = await receiveFiveParts(company, { id: "po-3", unitPrice: 14 });
  const shipmentId = await shipFiveParts(company);
  await forgetSale(company);

  await enableWithStockAtTen(company);

  // LIFO takes the 14s received after the cutover, not the opening 10s.
  expect(await costRows(company, shipmentId)).toEqual([
    { quantity: -5, cost: -70, remainingQuantity: 0 }
  ]);
  expect(await openingRemaining(company)).toBe(10);
  expect(await layerRemaining(company, lastIn)).toBe(0);
  expect(await glBalance(company, "cogs")).toBeCloseTo(70, 6);
});

test("the repair relieves a LIFO item's open layers newest first", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await setCostingMethod(company, "LIFO");
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        cutoverDate: company.cutoverDate,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );
  // After the enable: 5 received at 8, 5 at 12, 5 shipped; then the
  // shipment's "Sale" row, its relief and its journal are taken away.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  const shipmentId = await shipFiveParts(company);
  await forgetSale(company);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "journal-legacy-documents",
      {},
      journalLegacyDocuments
    )
  );

  expect(await costRows(company, shipmentId)).toEqual([
    { quantity: -5, cost: -60, remainingQuantity: 0 }
  ]);
  expect(await glBalance(company, "cogs")).toBeCloseTo(60, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(40, 6);
});

test("a zero-cost outbound adjustment posted before the enable keeps its pair, so the re-cost adjusts it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockBeforeCutover(company);
  const defaults = await db
    .selectFrom("accountDefault")
    .select([
      "rawMaterialsAccount",
      "finishedGoodsAccount",
      "inventoryAdjustmentVarianceAccount"
    ])
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  // After the cutover, one document posts on one day: 1 part out at no
  // cost (no open layer, no unit cost), then 1 part in at 10.
  const documentId = `${company.prefix}-adjustment`;
  await setLayersAndUnitCost(company, { open: false, unitCost: 0 });
  await db.transaction().execute(async (trx) => {
    for (const quantity of [-1, 1]) {
      await bookAdjustment(trx, {
        ledger: {
          postingDate: company.today,
          itemId: company.partId,
          quantity,
          locationId: company.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          entryType: quantity < 0 ? "Negative Adjmt." : "Positive Adjmt.",
          documentId,
          companyId: company.companyId,
          createdBy: USER
        },
        item: {
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy"
        },
        itemCost: { costingMethod: "FIFO", unitCost: 0, standardCost: 0 },
        accounting: {
          postingStatus: "Provisional",
          accountingPeriodId: null,
          accountDefaults: {
            rawMaterialsAccount: defaults.rawMaterialsAccount!,
            finishedGoodsAccount: defaults.finishedGoodsAccount!,
            inventoryAdjustmentVarianceAccount:
              defaults.inventoryAdjustmentVarianceAccount!
          },
          description: "Adjustment",
          userId: USER
        },
        ...(quantity > 0 ? { fixedUnitCost: 10 } : {})
      });
    }
  });
  await setLayersAndUnitCost(company, { open: true, unitCost: 10 });
  // The decrease wrote its pair at zero: the document has a journal that
  // day, so the legacy backfill writes none, and the re-cost needs it.
  expect(await adjustmentJournalAmounts(company, documentId)).toEqual([
    0, 0, 10, 10
  ]);

  await enableWithStockAtTen(company);

  // The re-cost relieved the opening layer at 10 and moved the pair.
  expect(await costRows(company, documentId)).toEqual([
    { quantity: -1, cost: -10, remainingQuantity: 0 },
    { quantity: 1, cost: 10, remainingQuantity: 1 }
  ]);
  expect(await recostJournals(company)).toEqual(["Inventory Adjustment"]);
  expect(await openingRemaining(company)).toBe(9);
});

/** Closes or reopens the layers received before the cutover, and sets the
 *  part's unit cost: with both at nothing, a decrease costs 0. */
async function setLayersAndUnitCost(
  company: UnbookedCompany,
  { open, unitCost }: { open: boolean; unitCost: number }
) {
  await company.db
    .updateTable("costLedger")
    .set({ remainingQuantity: open ? sql`"quantity"` : 0 })
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Purchase")
    .where("quantity", ">", 0)
    .execute();
  await company.db
    .updateTable("itemCost")
    .set({ unitCost })
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();
}

/** The absolute amounts of a document's journal lines, smallest first. */
async function adjustmentJournalAmounts(
  company: UnbookedCompany,
  documentId: string
) {
  const rows = await company.db
    .selectFrom("journalLine")
    .select("amount")
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", documentId)
    .execute();
  return rows.map((row) => Math.abs(Number(row.amount))).sort((a, b) => a - b);
}

/** 5 parts at 8 and 5 at 12, received the day before the cutover. */
async function stockBeforeCutover(company: UnbookedCompany) {
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
}

async function setCostingMethod(
  company: UnbookedCompany,
  costingMethod: "FIFO" | "LIFO"
) {
  await company.db
    .updateTable("itemCost")
    .set({ costingMethod })
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();
}

/** Takes away the shipment's "Sale" row, its relief of the layers and its
 *  journal, past the posted journal's immutability. */
async function forgetSale(company: UnbookedCompany) {
  await fixtureDatabase(company.db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .deleteFrom("costLedger")
        .where("companyId", "=", company.companyId)
        .where("itemLedgerType", "=", "Sale")
        .execute();
      await trx
        .updateTable("costLedger")
        .set({ remainingQuantity: sql`"quantity"` })
        .where("companyId", "=", company.companyId)
        .where("itemLedgerType", "=", "Purchase")
        .where("quantity", ">", 0)
        .execute();
      const journalIds = trx
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "=", "Sales Shipment");
      await trx
        .deleteFrom("journalLineDimension")
        .where("companyId", "=", company.companyId)
        .where(
          "journalLineId",
          "in",
          trx
            .selectFrom("journalLine")
            .select("id")
            .where("companyId", "=", company.companyId)
            .where("journalId", "in", journalIds)
        )
        .execute();
      await trx
        .deleteFrom("journalLine")
        .where("companyId", "=", company.companyId)
        .where("journalId", "in", journalIds)
        .execute();
      await trx
        .deleteFrom("journal")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "=", "Sales Shipment")
        .execute();
    });
}

/** A document's cost rows, in the order they were written. */
async function costRows(company: UnbookedCompany, documentId: string) {
  const rows = await company.db
    .selectFrom("costLedger")
    .select(["quantity", "cost", "remainingQuantity"])
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", documentId)
    .orderBy("entryNumber")
    .execute();
  return rows.map((row) => ({
    quantity: Number(row.quantity),
    cost: Number(row.cost),
    remainingQuantity: Number(row.remainingQuantity)
  }));
}

/** What the opening layer still holds. */
async function openingRemaining(company: UnbookedCompany) {
  const row = await company.db
    .selectFrom("costLedger")
    .select("remainingQuantity")
    .where("companyId", "=", company.companyId)
    .where("postingDate", "=", company.cutoverDate)
    .where("documentId", "is", null)
    .where("documentType", "=", "Purchase Receipt")
    .executeTakeFirstOrThrow();
  return Number(row.remainingQuantity);
}

/** What the layer of a purchase order line's receipt still holds. */
async function layerRemaining(
  company: UnbookedCompany,
  purchaseOrderLineId: string
) {
  const row = await company.db
    .selectFrom("costLedger")
    .innerJoin("receiptLine", "receiptLine.receiptId", "costLedger.documentId")
    .select("costLedger.remainingQuantity")
    .where("costLedger.companyId", "=", company.companyId)
    .where("receiptLine.lineId", "=", purchaseOrderLineId)
    .where("costLedger.quantity", ">", 0)
    .executeTakeFirstOrThrow();
  return Number(row.remainingQuantity);
}

/** The source types of the re-cost's journals. */
async function recostJournals(company: UnbookedCompany) {
  const rows = await company.db
    .selectFrom("journal")
    .select("sourceType")
    .where("companyId", "=", company.companyId)
    .where("description", "=", "Cutover recost")
    .execute();
  return rows.map((row) => row.sourceType);
}
