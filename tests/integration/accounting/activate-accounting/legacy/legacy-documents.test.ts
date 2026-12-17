// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Legacy invoices dated on or after the cutover (spec section 5a). A company
// with no cutover posts a sales invoice and a purchase invoice after the
// cutover date, and their journals are deleted, as the reset deleted them.
// The enable writes them again: line for line what the posting wrote, so the
// receivables, payables and GR/IR carry the invoices, and a payment against
// the sales invoice finds its control line.

import type { Database } from "@carbon/database";
import {
  getCutoverInventory,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import {
  deleteJournals,
  enableWithStockAtTen,
  type UnbookedCompany,
  glBalance,
  createJob,
  journaledFamilies,
  legacyDocumentCounts,
  legacyShipmentWithNoCostRow,
  moveBeforeCutover,
  openLayersValue,
  pay,
  postServiceInvoice,
  provisionalJournals,
  receiveFiveParts,
  shipFiveParts,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postCharge,
  activateAccounting
} from "~/modules/accounting/accounting.service";
import {
  issueMaterial as issue,
  postInventoryAdjustment
} from "~/modules/inventory/inventory.service";
import {
  postMemo,
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

type SourceType = Database["public"]["Enums"]["journalEntrySourceType"];

const INVOICE_SOURCES: SourceType[] = ["Sales Invoice", "Purchase Invoice"];
const DOCUMENT_SOURCES: SourceType[] = [
  "Sales Invoice",
  "Credit Memo",
  "Charge",
  "Payment"
];
const MOVEMENT_SOURCES: SourceType[] = [
  "Purchase Receipt",
  "Inventory Adjustment",
  "Sales Shipment"
];

test("enabling accounting writes the journals of legacy invoices dated on or after the cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Dimensions the postings write, so the rebuild must write them too.
  await db
    .insertInto("dimension")
    .values(
      (["Customer", "Supplier", "Item", "Location"] as const).map(
        (entityType) => ({
          name: entityType,
          entityType,
          companyGroupId: company.groupId,
          createdBy: USER
        })
      )
    )
    .execute();

  // After the cutover date: 5 parts received at 8 and invoiced at 9,
  // with a G/L line of 20; a sales invoice of 100.
  const purchaseOrderLineId = await receiveFiveParts(company, {
    id: "po-1",
    unitPrice: 8
  });
  await postPartAndGlInvoice(company, purchaseOrderLineId);
  const salesInvoiceId = await postServiceInvoice(company);

  // What the postings wrote, then gone, as the reset left them.
  const posted = await documentJournals(company, INVOICE_SOURCES);
  expect(posted.map((journal) => journal.sourceType).sort()).toEqual([
    "Purchase Invoice",
    "Sales Invoice"
  ]);
  // Every line carries its party dimension, at least.
  const postedLines = posted.flatMap((journal) => journal.pairs.flat());
  expect(postedLines.length).toBeGreaterThanOrEqual(7);
  for (const line of postedLines) {
    expect(
      line.dimensions.some(
        (dimension) =>
          dimension === `Customer=${company.customerId}` ||
          dimension === `Supplier=${company.supplierId}`
      )
    ).toBe(true);
  }
  await deleteJournals(company, INVOICE_SOURCES);
  expect(await documentJournals(company, INVOICE_SOURCES)).toEqual([]);

  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();

  // The wizard counts the documents before the enable journals them.
  const counted = await legacyDocumentCounts(company);
  const result = unwrap(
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
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  expect(result.legacyJournals).toEqual({
    salesInvoices: 1,
    purchaseInvoices: 1,
    memos: 0,
    charges: 0,
    reimbursements: 0,
    payments: 0,
    purchaseReceipts: 0,
    salesReturnReceipts: 0,
    salesShipments: 0,
    returnShipments: 0,
    inventoryAdjustments: 0,
    inventoryCounts: 0,
    nonConformances: 0,
    maintenanceConsumptions: 0,
    jobConsumptions: 0,
    jobOutputs: 0,
    movementCostRows: 0,
    depreciationRuns: 0,
    assetDisposals: 0,
    revenueRecognitionRuns: 0
  });

  // The same journals, now Posted.
  const rebuilt = await documentJournals(company, INVOICE_SOURCES);
  expect(rebuilt.map(({ status, ...journal }) => journal)).toEqual(
    posted.map(({ status, ...journal }) => journal)
  );
  expect(rebuilt.map((journal) => journal.status)).toEqual([
    "Posted",
    "Posted"
  ]);
  const provisional = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("status", "=", "Provisional")
    .execute();
  expect(provisional).toEqual([]);

  expect(await glBalance(company, "receivables")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "sales")).toBeCloseTo(100, 6);
  // 45 for the parts and 20 for the G/L line.
  expect(await glBalance(company, "payables")).toBeCloseTo(65, 6);
  expect(await glBalance(company, "scrap")).toBeCloseTo(20, 6);
  // The receipt credited 40 and the invoice cleared it.
  expect(await glBalance(company, "grni")).toBeCloseTo(0, 6);
  // Received at 40, written up by the 5 the invoice added to the layer.
  expect(await glBalance(company, "inventory")).toBeCloseTo(45, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);

  // A payment after the enable finds the rebuilt control line.
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      {
        type: "post",
        paymentId: await pay(company, {
          id: "pay-1",
          invoiceId: salesInvoiceId,
          amount: 100
        })
      },
      postPayment
    )
  );
  expect(await glBalance(company, "receivables")).toBeCloseTo(0, 6);
});

test("enabling accounting writes the journals of a legacy memo, charge and payment dated on or after the cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .insertInto("dimension")
    .values({
      name: "Customer",
      entityType: "Customer",
      companyGroupId: company.groupId,
      createdBy: USER
    })
    .execute();
  // The processor fee posts to an expense account.
  await db
    .updateTable("accountDefault")
    .set({ serviceChargeAccount: company.account("cogs") })
    .where("companyId", "=", company.companyId)
    .execute();

  // After the cutover date: a sales invoice of 100; a Stripe payment of
  // 60 with a fee of 2 that applies 50 and leaves 10 on account; a
  // credit memo of 30; a card charge of 100 to cost of goods.
  const salesInvoiceId = await postServiceInvoice(company);
  const paymentId = await pay(company, {
    id: "pay-1",
    invoiceId: salesInvoiceId,
    amount: 60,
    applied: 50
  });
  await db
    .updateTable("payment")
    .set({ reference: "STRIPE-1" })
    .where("id", "=", paymentId)
    .where("companyId", "=", company.companyId)
    .execute();
  await db
    .insertInto("externalIntegrationMapping")
    .values({
      integration: "stripe-connect",
      entityType: "payment",
      entityId: paymentId,
      externalId: "in_test",
      metadata: { feeAmount: 2, feeCurrency: "USD" },
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      {
        type: "post",
        paymentId,
        fee: {
          amount: 2,
          accountId: company.account("cogs"),
          description: "Stripe processing fee — STRIPE-1"
        }
      },
      postPayment
    )
  );
  const memoId = await postCreditMemo(company, 30);
  const chargeId = await postCardCharge(company);

  const posted = await documentJournals(company, DOCUMENT_SOURCES);
  expect(posted.map((journal) => journal.sourceType).sort()).toEqual([
    "Charge",
    "Credit Memo",
    "Payment",
    "Sales Invoice"
  ]);
  await deleteJournals(company, DOCUMENT_SOURCES);
  expect(await documentJournals(company, DOCUMENT_SOURCES)).toEqual([]);

  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  // The wizard counts the documents before the enable journals them.
  const counted = await legacyDocumentCounts(company);
  const result = unwrap(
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
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  expect(result.legacyJournals).toEqual({
    salesInvoices: 1,
    purchaseInvoices: 0,
    memos: 1,
    charges: 1,
    reimbursements: 0,
    payments: 1,
    purchaseReceipts: 0,
    salesReturnReceipts: 0,
    salesShipments: 0,
    returnShipments: 0,
    inventoryAdjustments: 0,
    inventoryCounts: 0,
    nonConformances: 0,
    maintenanceConsumptions: 0,
    jobConsumptions: 0,
    jobOutputs: 0,
    movementCostRows: 0,
    depreciationRuns: 0,
    assetDisposals: 0,
    revenueRecognitionRuns: 0
  });

  // The same journals, now Posted, with no Provisional left.
  const rebuilt = await documentJournals(company, DOCUMENT_SOURCES);
  expect(rebuilt.map(({ status, ...journal }) => journal)).toEqual(
    posted.map(({ status, ...journal }) => journal)
  );
  expect(new Set(rebuilt.map((journal) => journal.status))).toEqual(
    new Set(["Posted"])
  );
  const provisional = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("status", "=", "Provisional")
    .execute();
  expect(provisional).toEqual([]);

  // Each document points at its new journal.
  const [payment, memo, charge] = await Promise.all([
    db
      .selectFrom("payment")
      .select("journalId")
      .where("id", "=", paymentId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("memo")
      .select("journalId")
      .where("id", "=", memoId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("charge")
      .select("journalId")
      .where("id", "=", chargeId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ]);
  const sourceTypeById = new Map(
    (
      await db
        .selectFrom("journal")
        .select(["id", "sourceType"])
        .where("companyId", "=", company.companyId)
        .execute()
    ).map((journal) => [journal.id, journal.sourceType])
  );
  expect([
    sourceTypeById.get(payment.journalId ?? ""),
    sourceTypeById.get(memo.journalId ?? ""),
    sourceTypeById.get(charge.journalId ?? "")
  ]).toEqual(["Payment", "Credit Memo", "Charge"]);

  // 100 invoiced, 60 received (50 applied, 10 on account), 30 credited.
  expect(await glBalance(company, "receivables")).toBeCloseTo(10, 6);
  expect(await glBalance(company, "bank")).toBeCloseTo(58, 6);
  expect(await glBalance(company, "card")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "cogs")).toBeCloseTo(102, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
});

test("enabling accounting writes the journals of legacy movements that stored a cost row", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .insertInto("dimension")
    .values(
      (
        [
          "Customer",
          "Supplier",
          "Item",
          "Location",
          "ScrapReason",
          "Employee"
        ] as const
      ).map((entityType) => ({
        name: entityType,
        entityType,
        companyGroupId: company.groupId,
        createdBy: USER
      }))
    )
    .execute();
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const scrapReason = await db
    .insertInto("scrapReason")
    .values({ name: "Damaged", companyId: company.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();

  // After the cutover date: 5 parts received at 8 and 5 at 12; 1
  // scrapped (8); 2 found by an adjustment, at the average of the open
  // layers; 5 shipped (4 at 8 and 1 at 12). The shipment stores its
  // "Sale" cost row, as a company with accounting on did.
  const firstLine = await receiveFiveParts(company, {
    id: "po-1",
    unitPrice: 8
  });
  const secondLine = await receiveFiveParts(company, {
    id: "po-2",
    unitPrice: 12
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Scrap",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 1,
        scrapReasonId: scrapReason.id,
        comment: "Dropped"
      },
      postInventoryAdjustment
    )
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Positive Adjmt.",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 2,
        comment: "Found"
      },
      postInventoryAdjustment
    )
  );
  await shipFiveParts(company);

  const posted = await documentJournals(company, MOVEMENT_SOURCES);
  expect(posted.map((journal) => journal.sourceType).sort()).toEqual([
    "Inventory Adjustment",
    "Inventory Adjustment",
    "Purchase Receipt",
    "Purchase Receipt",
    "Sales Shipment"
  ]);
  await deleteJournals(company, MOVEMENT_SOURCES);
  expect(await documentJournals(company, MOVEMENT_SOURCES)).toEqual([]);

  // The wizard counts the documents before the enable journals them.
  const counted = await legacyDocumentCounts(company);
  const result = unwrap(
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
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  expect(result.legacyJournals).toEqual({
    salesInvoices: 0,
    purchaseInvoices: 0,
    memos: 0,
    charges: 0,
    reimbursements: 0,
    payments: 0,
    purchaseReceipts: 2,
    salesReturnReceipts: 0,
    salesShipments: 1,
    returnShipments: 0,
    inventoryAdjustments: 2,
    inventoryCounts: 0,
    nonConformances: 0,
    maintenanceConsumptions: 0,
    jobConsumptions: 0,
    jobOutputs: 0,
    movementCostRows: 0,
    depreciationRuns: 0,
    assetDisposals: 0,
    revenueRecognitionRuns: 0
  });

  // The same journals, now Posted. The re-cost found nothing to move:
  // the layers relieved are the ones the postings relieved.
  const rebuilt = await documentJournals(company, MOVEMENT_SOURCES);
  expect(rebuilt.map(({ status, ...journal }) => journal)).toEqual(
    posted.map(({ status, ...journal }) => journal)
  );
  expect(new Set(rebuilt.map((journal) => journal.status))).toEqual(
    new Set(["Posted"])
  );
  const others = await db
    .selectFrom("journal")
    .select(["description", "status"])
    .where("companyId", "=", company.companyId)
    .where("sourceType", "not in", MOVEMENT_SOURCES)
    .execute();
  expect(others).toEqual([]);

  // Inventory on the GL equals the open layers: 4 at 12 and the 2 found.
  const layers = await db
    .selectFrom("costLedger")
    .select(
      sql<number>`coalesce(sum("cost" * "remainingQuantity" / "quantity"), 0)`.as(
        "value"
      )
    )
    .where("companyId", "=", company.companyId)
    .where("remainingQuantity", ">", 0)
    .where("adjustment", "=", false)
    .executeTakeFirstOrThrow();
  const inventory = await glBalance(company, "inventory");
  expect(inventory).toBeCloseTo(Number(layers.value), 4);
  expect(inventory).toBeCloseTo(40 + 60 - 8 - 44 + (2 * 92) / 9, 4);
  expect(await glBalance(company, "cogs")).toBeCloseTo(44, 6);
  expect(await glBalance(company, "scrap")).toBeCloseTo(8, 6);
  // The receipts' cost waits on GR/IR for the invoice.
  expect(await glBalance(company, "grni")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);

  // An invoice after the enable clears GR/IR at the receipt cost.
  await postPartsInvoice(company, [
    {
      purchaseOrderId: `${company.prefix}-po-1`,
      purchaseOrderLineId: firstLine,
      unitPrice: 8
    },
    {
      purchaseOrderId: `${company.prefix}-po-2`,
      purchaseOrderLineId: secondLine,
      unitPrice: 12
    }
  ]);
  expect(await glBalance(company, "grni")).toBeCloseTo(0, 6);
  expect(await glBalance(company, "payables")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(inventory, 6);
});

test("the re-cost of the enable adjusts the rebuilt journal of a legacy shipment", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: 5 parts at 8 and 5 at 12 received. After it: 5
  // shipped from the 8 layer (40), with the shipment's journal deleted.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  await shipFiveParts(company);
  await deleteJournals(company, ["Sales Shipment"]);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();

  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  const [part] = await getCutoverInventory(db, args);
  const unitCost = part!.unitCost;
  expect(unitCost).toBe(10);
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("inventory"), debit: 100, credit: 0 },
      { accountId: company.account("grni"), debit: 0, credit: 100 }
    ]
  });
  const result = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );
  expect(result.legacyJournals.salesShipments).toBe(1);

  // The reset values the opening stock at 10 a part, so the re-cost
  // found the rebuilt inventory line and its COGS pair, and moved 10.
  const recost = await db
    .selectFrom("journal")
    .select(["sourceType", "status"])
    .where("companyId", "=", company.companyId)
    .where("description", "=", "Cutover recost")
    .execute();
  expect(recost).toEqual([{ sourceType: "Sales Shipment", status: "Posted" }]);
  expect(await glBalance(company, "cogs")).toBeCloseTo(5 * unitCost, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(5 * unitCost, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
});

test("enabling accounting costs a legacy shipment that stored no cost row against the reset layers", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await legacyShipmentWithNoCostRow(company);
  const result = await enableWithStockAtTen(company);
  expect(result.legacyJournals).toMatchObject({
    salesShipments: 1,
    movementCostRows: 1
  });
  await expectShipmentCostedFromOpeningLayer(company);
});

test("the re-cost signs the pair of a legacy shipment costed at zero", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await legacyShipmentWithNoCostRow(company);
  // No layer is open and today's unit cost is nothing, so the shipment's
  // pair posts at zero
  // and the re-cost takes its sign from the cost of goods account.
  await db
    .updateTable("costLedger")
    .set({ remainingQuantity: 0 })
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Purchase")
    .execute();
  await db
    .updateTable("itemCost")
    .set({ unitCost: 0 })
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();
  const result = await enableWithStockAtTen(company);
  expect(result.legacyJournals).toMatchObject({
    salesShipments: 1,
    movementCostRows: 1
  });
  const original = await db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select("journalLine.amount")
    .where("journalLine.companyId", "=", company.companyId)
    .where("journal.sourceType", "=", "Sales Shipment")
    .where("journal.description", "!=", "Cutover recost")
    .execute();
  expect(original.map((line) => Number(line.amount))).toEqual([0, 0]);
  const recost = await db
    .selectFrom("journal")
    .select(["sourceType", "status"])
    .where("companyId", "=", company.companyId)
    .where("description", "=", "Cutover recost")
    .execute();
  expect(recost).toEqual([{ sourceType: "Sales Shipment", status: "Posted" }]);
  await expectShipmentCostedFromOpeningLayer(company);
});

test("enabling accounting books the COGS of a legacy direct invoice line once, in the invoice journal", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: 5 parts at 8 and 5 at 12. After it: 5 sold on
  // an invoice with no sales order, which relieved the 8 layer but kept
  // no "Sale" cost row and no journal, as main left it.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const invoiceId = await postDirectPartInvoice(company);
  await db
    .deleteFrom("costLedger")
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Sale")
    .execute();
  await deleteJournals(company, ["Sales Invoice"]);
  // Today's unit cost is 12: the re-cost moves the line to the opening
  // layer's 10.
  await db
    .updateTable("itemCost")
    .set({ unitCost: 12 })
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();

  const result = await enableWithStockAtTen(company);
  expect(result.legacyJournals).toMatchObject({
    salesInvoices: 1,
    salesShipments: 0,
    movementCostRows: 1
  });

  // One COGS pair, in the invoice journal, and the re-cost found it.
  const cogs = await db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select(["journal.sourceType", "journal.description", "journalLine.amount"])
    .where("journalLine.companyId", "=", company.companyId)
    .where("journalLine.accountId", "=", company.account("cogs"))
    .orderBy("journal.description")
    .execute();
  expect(
    cogs.map((line) => ({ ...line, amount: Number(line.amount) }))
  ).toEqual([
    {
      sourceType: "Sales Invoice",
      description: "Cutover recost",
      amount: -10
    },
    {
      sourceType: "Sales Invoice",
      description: "Sales Invoice INV-2",
      amount: 60
    }
  ]);
  expect(await glBalance(company, "receivables")).toBeCloseTo(125, 6);
  expect(await glBalance(company, "sales")).toBeCloseTo(125, 6);
  const sale = await db
    .selectFrom("costLedger")
    .select(["documentId", "quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Sale")
    .executeTakeFirstOrThrow();
  expect(sale.documentId).toBe(invoiceId);
  expect([Number(sale.quantity), Number(sale.cost)]).toEqual([-5, -50]);
  expect(await glBalance(company, "cogs")).toBeCloseTo(50, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(50, 6);
  expect(await openLayersValue(company)).toBeCloseTo(50, 4);
  expect(await provisionalJournals(company)).toEqual([]);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
});

test("enabling accounting costs a legacy job issue and completion that stored no cost row", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: 5 parts at 8 and 5 at 12. After it: 2 issued to
  // a job and the job completed with 1 assembly. Then the cost rows and
  // journals are gone, as a company with accounting off left them.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const job = await createJob(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: job.operationId,
        itemId: company.partId,
        materialId: job.materialId,
        quantity: 2,
        adjustmentType: "Negative Adjmt."
      },
      issue
    )
  );
  await sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${company.locationId}, ${company.companyId}, ${USER})`.execute(
    db
  );
  await db
    .deleteFrom("costLedger")
    .where("companyId", "=", company.companyId)
    .where("documentType", "in", ["Job Consumption", "Job Receipt"])
    .execute();
  await db
    .updateTable("costLedger")
    .set({ remainingQuantity: sql`"quantity"` })
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Purchase")
    .execute();
  await deleteJournals(company, ["Job Consumption", "Job Receipt"]);
  // Today's unit cost of the part is 9, but the issue relieves the FIFO
  // layer open at 8, as calculateCOGS would have; the re-cost then moves
  // it to the opening layer's 10.
  await db
    .updateTable("itemCost")
    .set({ unitCost: 9 })
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();

  const result = await enableWithStockAtTen(company);
  expect(result.legacyJournals).toMatchObject({
    salesShipments: 0,
    jobConsumptions: 1,
    jobOutputs: 1,
    movementCostRows: 2
  });

  // The issue, re-costed against the opening layer; the output layer at
  // the material cost the issue had when the job completed (2 at 8).
  const rows = await db
    .selectFrom("costLedger")
    .select([
      "itemLedgerType",
      "documentType",
      "documentId",
      "itemId",
      "quantity",
      "cost",
      "remainingQuantity"
    ])
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", job.jobId)
    .orderBy("entryNumber")
    .execute();
  expect(
    rows.map((row) => ({
      ...row,
      quantity: Number(row.quantity),
      cost: Number(row.cost),
      remainingQuantity: Number(row.remainingQuantity)
    }))
  ).toEqual([
    {
      itemLedgerType: "Consumption",
      documentType: "Job Consumption",
      documentId: job.jobId,
      itemId: company.partId,
      quantity: -2,
      cost: -20,
      remainingQuantity: 0
    },
    {
      itemLedgerType: "Output",
      documentType: "Job Receipt",
      documentId: job.jobId,
      itemId: job.assemblyId,
      quantity: 1,
      cost: 16,
      remainingQuantity: 1
    }
  ]);

  // The issue's pair names its operation, and the re-cost found it.
  const references = await db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select([
      "journal.sourceType",
      "journal.description",
      "journalLine.documentLineReference"
    ])
    .distinct()
    .where("journalLine.companyId", "=", company.companyId)
    .where("journalLine.documentId", "=", job.jobId)
    .orderBy("journal.sourceType")
    .orderBy("journal.description")
    .execute();
  expect(references).toEqual([
    {
      sourceType: "Job Consumption",
      description: "Cutover recost",
      documentLineReference: `material-issue:${job.operationId}`
    },
    {
      sourceType: "Job Consumption",
      description: "Material Issue to Job J-1",
      documentLineReference: `material-issue:${job.operationId}`
    },
    {
      sourceType: "Job Receipt",
      description: "Job Completion J-1",
      documentLineReference: `job:${job.jobId}`
    }
  ]);

  // Stock on the GL equals the open layers: 8 parts at 10 and the
  // assembly at 16. The 4 the re-cost added after the completion stay
  // in WIP: the output layer is not valued again.
  expect(await glBalance(company, "inventory")).toBeCloseTo(80, 6);
  expect(await glBalance(company, "finished-goods")).toBeCloseTo(16, 6);
  expect(await glBalance(company, "wip")).toBeCloseTo(4, 6);
  expect(await openLayersValue(company)).toBeCloseTo(96, 4);
  expect(await provisionalJournals(company)).toEqual([]);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
});

/** A posted sales invoice with no sales order: 5 parts at 25. */
async function postDirectPartInvoice(
  company: UnbookedCompany
): Promise<string> {
  const invoiceId = `${company.prefix}-direct-invoice`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-2",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: company.partId,
        methodType: "Pull from Inventory",
        quantity: 5,
        unitPrice: 25,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
  return invoiceId;
}

/** The 5 shipped cost 50 from the opening layer, which keeps 5 at 10. */
async function expectShipmentCostedFromOpeningLayer(company: UnbookedCompany) {
  const sale = await company.db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Sale")
    .executeTakeFirstOrThrow();
  expect([Number(sale.quantity), Number(sale.cost)]).toEqual([-5, -50]);
  expect(await glBalance(company, "cogs")).toBeCloseTo(50, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(50, 6);
  expect(await openLayersValue(company)).toBeCloseTo(50, 4);
  expect(await provisionalJournals(company)).toEqual([]);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
}

/** A posted credit memo of `amount` for the customer, dated today. */
async function postCreditMemo(
  company: UnbookedCompany,
  amount: number
): Promise<string> {
  const memoId = `${company.prefix}-memo`;
  await company.db
    .insertInto("memo")
    .values({
      id: memoId,
      memoId: "CREDIT-1",
      companyId: company.companyId,
      customerId: company.customerId,
      direction: "Credit",
      memoDate: company.today,
      currencyCode: "USD",
      exchangeRate: 1,
      amount,
      createdBy: USER
    })
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-memo",
      { type: "post", memoId },
      postMemo
    )
  );
  return memoId;
}

/** A card charge of 100 from the card account to cost of goods, today. */
async function postCardCharge(company: UnbookedCompany): Promise<string> {
  const chargeId = `${company.prefix}-charge`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("charge")
      .values({
        id: chargeId,
        chargeId: "CHG-1",
        type: "Charge",
        status: "Draft",
        cardAccountId: company.account("card"),
        transactionDate: company.today,
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 100,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("chargeLine")
      .values({
        chargeId,
        accountId: company.account("cogs"),
        description: "Card expense",
        amount: 100,
        sequence: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-charge",
      { type: "post", chargeId },
      postCharge
    )
  );
  return chargeId;
}

/** Invoices 5 parts on each PO line at its unit price. */
async function postPartsInvoice(
  company: UnbookedCompany,
  lines: {
    purchaseOrderId: string;
    purchaseOrderLineId: string;
    unitPrice: number;
  }[]
): Promise<string> {
  const invoiceId = `${company.prefix}-parts-invoice`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-2",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        lines.map((line) => ({
          invoiceId,
          invoiceLineType: "Part" as const,
          itemId: company.partId,
          purchaseOrderId: line.purchaseOrderId,
          purchaseOrderLineId: line.purchaseOrderLineId,
          quantity: 5,
          supplierUnitPrice: line.unitPrice,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          purchaseUnitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

/** Invoices 5 parts at 9 on the PO line and a G/L line of 20. */
async function postPartAndGlInvoice(
  company: UnbookedCompany,
  purchaseOrderLineId: string
): Promise<string> {
  const invoiceId = `${company.prefix}-purchase-invoice`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-1",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        supplierReference: "SUP-REF-1",
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values([
        {
          invoiceId,
          invoiceLineType: "Part",
          itemId: company.partId,
          purchaseOrderId: `${company.prefix}-po-1`,
          purchaseOrderLineId,
          quantity: 5,
          supplierUnitPrice: 9,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          purchaseUnitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        {
          invoiceId,
          invoiceLineType: "G/L Account",
          accountId: company.account("scrap"),
          quantity: 1,
          supplierUnitPrice: 20,
          exchangeRate: 1,
          conversionFactor: 1,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

/**
 * The company's journals of the given source types: the header, and each
 * pair of lines (by journal line reference) with its dimensions, in an order
 * that does not depend on ids.
 */
async function documentJournals(
  company: UnbookedCompany,
  sourceTypes: SourceType[]
) {
  const journals = await company.db
    .selectFrom("journal")
    .select(["id", "description", "postingDate", "sourceType", "status"])
    .where("companyId", "=", company.companyId)
    .where("sourceType", "in", sourceTypes)
    .orderBy("sourceType")
    .orderBy("description")
    .execute();
  if (journals.length === 0) return [];
  const lines = await company.db
    .selectFrom("journalLine")
    .select([
      "id",
      "journalId",
      "accountId",
      "accountDefaultRole",
      "description",
      "amount",
      "quantity",
      "accrual",
      "documentType",
      "documentId",
      "documentLineReference",
      "externalDocumentId",
      "intercompanyPartnerId",
      "journalLineReference"
    ])
    .where("companyId", "=", company.companyId)
    .where(
      "journalId",
      "in",
      journals.map((journal) => journal.id)
    )
    .execute();
  const dimensions = await company.db
    .selectFrom("journalLineDimension")
    .innerJoin("dimension", "dimension.id", "journalLineDimension.dimensionId")
    .select([
      "journalLineDimension.journalLineId",
      "dimension.entityType",
      "journalLineDimension.valueId"
    ])
    .where("journalLineDimension.companyId", "=", company.companyId)
    .where(
      "journalLineDimension.journalLineId",
      "in",
      lines.map((line) => line.id)
    )
    .execute();
  const describe = (line: (typeof lines)[number]) => ({
    accountId: line.accountId,
    accountDefaultRole: line.accountDefaultRole,
    description: line.description,
    amount: Number(line.amount),
    quantity: Number(line.quantity),
    accrual: line.accrual,
    documentType: line.documentType,
    documentId: line.documentId,
    documentLineReference: line.documentLineReference,
    externalDocumentId: line.externalDocumentId,
    intercompanyPartnerId: line.intercompanyPartnerId,
    dimensions: dimensions
      .filter((dimension) => dimension.journalLineId === line.id)
      .map((dimension) => `${dimension.entityType}=${dimension.valueId}`)
      .sort()
  });
  const key = (value: unknown) => JSON.stringify(value);
  return journals.map((journal) => {
    const groups = new Map<string, ReturnType<typeof describe>[]>();
    for (const line of lines) {
      if (line.journalId !== journal.id) continue;
      const group = groups.get(line.journalLineReference) ?? [];
      group.push(describe(line));
      groups.set(line.journalLineReference, group);
    }
    return {
      description: journal.description,
      postingDate: String(journal.postingDate),
      sourceType: journal.sourceType,
      status: journal.status,
      pairs: [...groups.values()]
        .map((group) => group.sort((a, b) => key(a).localeCompare(key(b))))
        .sort((a, b) => key(a).localeCompare(key(b)))
    };
  });
}
