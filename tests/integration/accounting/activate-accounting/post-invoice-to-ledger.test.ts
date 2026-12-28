// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Posting a pre-cutover purchase invoice to the GL. The invoice was posted
// before the cutover at no price, the enable superseded its journal and took
// no payable for it, and its price was entered after. The posting books what
// the invoice posting would book today and credits payables keyed to the
// invoice, so a payment then posts, and the inventory ledger moves with the GL.

import { saveOpeningTrialBalance } from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import type { KyselyTx } from "@carbon/database/client";
import {
  type AccountName,
  createUnbookedCompany,
  deleteJournals,
  glBalance,
  moveBeforeCutover,
  shipFiveParts,
  type UnbookedCompany
} from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
import { seed, USER, unwrap, seedBatch } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import {
  postInventoryAdjustment,
  postReceipt
} from "~/modules/inventory/inventory.service";
import {
  decideDocumentForceDelete,
  requestDocumentForceDelete
} from "~/modules/invoicing/invoicing.server";
import {
  postMemo,
  postPayment,
  postPurchaseInvoice,
  postPurchaseInvoiceToLedger,
  previewPurchaseInvoiceLedgerPosting,
  purchaseInvoiceLedgerGap
} from "~/modules/invoicing/invoicing.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

type Fixture = UnbookedCompany;

/** A purchase order for `quantity` parts (or services) at `unitPrice`, each
 *  purchase unit holding `conversionFactor` of the item's own. */
async function orderParts(
  f: Fixture,
  quantity: number,
  unitPrice: number,
  {
    conversionFactor = 1,
    service = false
  }: { conversionFactor?: number; service?: boolean } = {}
) {
  const purchaseOrderId = `${f.prefix}-po`;
  const line = await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: f.locationId,
        companyId: f.companyId
      })
      .execute();
    return trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: service ? "Service" : "Part",
        itemId: service ? f.serviceId : f.partId,
        purchaseQuantity: quantity,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor,
        inventoryUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  return {
    purchaseOrderId,
    purchaseOrderLineId: line.id,
    quantity,
    conversionFactor,
    service
  };
}

type Order = {
  purchaseOrderId: string;
  purchaseOrderLineId: string;
  quantity: number;
  conversionFactor?: number;
  service?: boolean;
  assetId?: string;
};

/** Draft fixed assets, one per name, on one class whose asset account is
 *  `fixed-assets`. */
async function draftAssets(trx: KyselyTx, f: Fixture, names: string[]) {
  const lossOnDisposal = f.account("loss-on-disposal");
  const assetClass = await trx
    .insertInto("fixedAssetClass")
    .values({
      name: "Machinery",
      assetAccountId: f.account("fixed-assets"),
      accumulatedDepreciationAccountId: f.account("accumulated-depreciation"),
      depreciationExpenseAccountId: f.account("depreciation"),
      writeOffAccountId: lossOnDisposal,
      writeDownAccountId: lossOnDisposal,
      lossOnDisposalAccountId: lossOnDisposal,
      gainOnDisposalAccountId: f.account("sales"),
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const assets = await trx
    .insertInto("fixedAsset")
    .values(
      names.map((name, index) => ({
        fixedAssetId: `FA-${index + 1}`,
        name,
        fixedAssetClassId: assetClass.id,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      }))
    )
    .returning("id")
    .execute();
  return assets.map((asset) => asset.id);
}

/** A purchase order for one new machine at `unitPrice`: a Draft fixed asset
 *  on a class whose asset account is `fixed-assets`. */
async function orderMachine(f: Fixture, unitPrice: number): Promise<Order> {
  const purchaseOrderId = `${f.prefix}-po`;
  return seed(f, async (trx) => {
    const [assetId] = await draftAssets(trx, f, ["Mill"]);
    const asset = { id: assetId! };
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: f.locationId,
        companyId: f.companyId
      })
      .execute();
    const line = await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Fixed Asset",
        assetId: asset.id,
        purchaseQuantity: 1,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return {
      purchaseOrderId,
      purchaseOrderLineId: line.id,
      quantity: 1,
      assetId: asset.id
    };
  });
}

/** Receives what is left of the order, or `quantity` of it. */
async function receive(f: Fixture, order: Order, quantity?: number) {
  const receipt = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId: order.purchaseOrderId,
      locationId: f.locationId
    })
  );
  if (quantity !== undefined) {
    await f.db
      .updateTable("receiptLine")
      .set({ receivedQuantity: quantity })
      .where("companyId", "=", f.companyId)
      .where("receiptId", "=", receipt.id)
      .execute();
  }
  // A fixed asset's line starts unticked.
  await f.db
    .updateTable("receiptFixedAssetLine")
    .set({ received: true })
    .where("companyId", "=", f.companyId)
    .where("receiptId", "=", receipt.id)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );
}

/** Invoices the ordered parts (or `quantity` of them) at no price, posted:
 *  what the enable reads of such an invoice (it supersedes the invoice's
 *  journal, so none is needed): an Open invoice with a posting date, and the
 *  PO line invoiced. */
async function invoiceAtNoPrice(
  f: Fixture,
  order: Order,
  {
    key = "purchase-invoice",
    quantity = order.quantity,
    createdAt
  }: { key?: string; quantity?: number; createdAt?: string } = {}
) {
  const invoiceId = `${f.prefix}-${key}`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: key.toUpperCase(),
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Open",
        postingDate: f.today,
        dateIssued: f.today,
        ...(createdAt ? { createdAt } : {}),
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        ...(order.assetId
          ? { invoiceLineType: "Fixed Asset" as const, assetId: order.assetId }
          : order.service
            ? { invoiceLineType: "Service" as const, itemId: f.serviceId }
            : { invoiceLineType: "Part" as const, itemId: f.partId }),
        purchaseOrderId: order.purchaseOrderId,
        purchaseOrderLineId: order.purchaseOrderLineId,
        quantity,
        supplierUnitPrice: 0,
        exchangeRate: 1,
        conversionFactor: order.conversionFactor ?? 1,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("purchaseOrderLine")
      .set({
        quantityInvoiced: sql<number>`"quantityInvoiced" + ${quantity}`,
        invoicedComplete: sql<boolean>`"quantityInvoiced" + ${quantity} >= "purchaseQuantity"`
      })
      .where("companyId", "=", f.companyId)
      .where("id", "=", order.purchaseOrderLineId)
      .execute();
  });
  return invoiceId;
}

/** Invoices `quantity` of the order at `unitPrice` after the cutover, as a
 *  Draft posted through the invoice posting. */
async function postInvoice(
  f: Fixture,
  order: Order,
  quantity: number,
  unitPrice: number
) {
  const invoiceId = `${f.prefix}-after-cutover`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-AFTER",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        dateIssued: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: f.partId,
        purchaseOrderId: order.purchaseOrderId,
        purchaseOrderLineId: order.purchaseOrderLineId,
        quantity,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
}

/** Dates everything posted so far, purchase invoices too, before the cutover
 *  and enables with `lines` as the prior system's trial balance. */
async function enable(
  f: Fixture,
  lines: { account: AccountName; debit: number; credit: number }[]
) {
  await moveBeforeCutover(f);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("purchaseInvoice")
      // Due before today: the list shows it Overdue, as such old invoices
      // are, and it is still eligible.
      .set({
        postingDate: f.beforeCutover,
        dateIssued: f.beforeCutover,
        dateDue: f.beforeCutover
      })
      .where("companyId", "=", f.companyId)
      .execute();
  });
  await f.db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .execute();
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  await saveOpeningTrialBalance(f.db, {
    ...args,
    userId: USER,
    lines: lines.map(({ account, debit, credit }) => ({
      accountId: f.account(account),
      debit,
      credit
    }))
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "activate-accounting",
      { ...args, confirmation: f.companyName },
      activateAccounting
    )
  );
}

/** The price entered on the posted invoice's line after the cutover, as the
 *  unguarded line update wrote it: no journal. */
async function priceAfterCutover(
  f: Fixture,
  invoiceId: string,
  unitPrice: number
) {
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("purchaseInvoiceLine")
      .set({ supplierUnitPrice: unitPrice })
      .where("companyId", "=", f.companyId)
      .where("invoiceId", "=", invoiceId)
      .execute();
  });
}

/** 10 parts ordered at 8 before the cutover, 5 received (40, the opening
 *  stock), all 10 invoiced at no price, and priced at 9 after it. */
async function halfReceived(f: Fixture) {
  const order = await orderParts(f, 10, 8);
  await receive(f, order, 5);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, [
    { account: "inventory", debit: 40, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 40 }
  ]);
  await priceAfterCutover(f, invoiceId, 9);
  return { order, invoiceId };
}

/** Posts the invoice to the GL, on `f.db` (a connection or a transaction). */
function postToLedger(
  f: Pick<Fixture, "db" | "ctx" | "cutoverDate">,
  invoiceId: string,
  postingDate = f.cutoverDate
) {
  return invokePosting(
    handlesOf({ ...f.ctx, db: f.db }),
    "post-purchase-invoice-to-ledger",
    { invoiceId, postingDate },
    postPurchaseInvoiceToLedger
  );
}

/** Opens the month after the cutover's as a period; returns its first day. */
async function openNextPeriod(f: Fixture) {
  const { start } = await f.db
    .selectFrom("accountingPeriod")
    .select(sql<string>`("endDate" + 1)::text`.as("start"))
    .where("companyId", "=", f.companyId)
    .where("startDate", "<=", f.cutoverDate)
    .where("endDate", ">=", f.cutoverDate)
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("accountingPeriod")
    .values({
      companyId: f.companyId,
      startDate: start,
      endDate: sql<string>`(date_trunc('month', ${start}::date) + interval '1 month - 1 day')::date`,
      closeStatus: "Open",
      createdBy: USER
    })
    .execute();
  return start;
}

/** The posted journal's amounts by account (natural sign: credit + on a
 *  liability or equity account, debit + on an asset or expense). */
async function journalAmounts(f: Fixture, journalId: string) {
  const rows = await f.db
    .selectFrom("journalLine")
    .select(["accountId", sql<number>`sum("amount")`.as("amount")])
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", journalId)
    .groupBy("accountId")
    .execute();
  return Object.fromEntries(
    rows.map((row) => [
      row.accountId,
      Math.round(Number(row.amount) * 100) / 100
    ])
  );
}

/** The journal's debits less its credits, to the last decimal kept. */
async function outOfBalance(f: Fixture, journalId: string) {
  const row = await f.db
    .selectFrom("journalLine as line")
    .innerJoin("account", "account.id", "line.accountId")
    .select(
      sql<number>`sum(case when "account"."class" in ('Asset', 'Expense') then "line"."amount" else -"line"."amount" end)`.as(
        "difference"
      )
    )
    .where("line.companyId", "=", f.companyId)
    .where("line.journalId", "=", journalId)
    .executeTakeFirstOrThrow();
  return Number(row.difference);
}

/** The inventory ledger's value: open layers and their write-ups. */
async function inventoryLedgerValue(f: Fixture) {
  const row = await f.db
    .selectFrom("costLedger as layer")
    .leftJoin("costLedger as child", (join) =>
      join
        .onRef("child.appliesToCostLedgerId", "=", "layer.id")
        .onRef("child.companyId", "=", "layer.companyId")
    )
    .select(
      sql<number>`coalesce(sum(distinct "layer"."cost" * "layer"."remainingQuantity" / nullif("layer"."quantity", 0)), 0) + coalesce(sum("child"."cost" * "child"."remainingQuantity" / nullif("child"."quantity", 0)), 0)`.as(
        "value"
      )
    )
    .where("layer.companyId", "=", f.companyId)
    .where("layer.adjustment", "=", false)
    .where("layer.remainingQuantity", ">", 0)
    .executeTakeFirstOrThrow();
  return Math.round(Number(row.value) * 100) / 100;
}

async function purchaseVarianceAccount(f: Fixture) {
  const row = await f.db
    .selectFrom("accountDefault")
    .select("purchaseVarianceAccount")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return row.purchaseVarianceAccount;
}

async function varianceBalance(f: Fixture) {
  const row = await f.db
    .selectFrom("journalLine as line")
    .innerJoin("journal", "journal.id", "line.journalId")
    .select((eb) => eb.fn.sum<number>("line.amount").as("amount"))
    .where("line.companyId", "=", f.companyId)
    .where("line.accountId", "=", await purchaseVarianceAccount(f))
    .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
    .executeTakeFirstOrThrow();
  return row.amount ?? 0;
}

async function indirectCostAccount(f: Fixture) {
  const row = await f.db
    .selectFrom("accountDefault")
    .select("indirectCostAccount")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return row.indirectCostAccount;
}

/** A supplier payment of `amount` applied to the invoice, posted. */
async function paySupplier(
  f: Fixture,
  invoiceId: string,
  amount: number,
  key = "supplier-payment"
) {
  const paymentId = `${f.prefix}-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: key.toUpperCase(),
        paymentType: "Disbursement",
        supplierId: f.supplierId,
        paymentDate: f.today,
        postingDate: f.today,
        currencyCode: "USD",
        totalAmount: amount,
        exchangeRate: 1,
        bankAccount: f.account("bank"),
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetPurchaseInvoiceId: invoiceId,
        sourceAmount: amount,
        appliedAmount: amount,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invokePosting(
    handlesOf(f.ctx),
    "post-payment",
    { type: "post", paymentId },
    postPayment
  );
}

test("comparative history cannot stand in for a settled payable", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 10, 0);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  await priceAfterCutover(f, invoiceId, 3);
  await seedBatch(f, async (trx) => {
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: "COMPARATIVE",
        companyId: f.companyId,
        sourceType: "Historical",
        status: "Superseded",
        postingDate: f.beforeCutover,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values({
        journalId: journal.id,
        journalLineReference: journal.id,
        accountId: f.account("payables"),
        companyId: f.companyId,
        description: "Accounts Payable",
        documentType: "Invoice",
        documentId: invoiceId,
        amount: 30,
        quantity: 1
      })
      .execute();
  });
  unwrap(await postToLedger(f, invoiceId));
  expect(await glBalance(f, "payables")).toBeCloseTo(30, 6);
});

test("writes up the opening layer for the units on hand, sends the used units to PPV, and lets a payment post", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 10 parts received and invoiced at no price.
  const order = await orderParts(f, 10, 0);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  // After it: 5 parts shipped, then the price (3) entered.
  await shipFiveParts(f);
  await priceAfterCutover(f, invoiceId, 3);

  // The gap the payment refuses on.
  expect((await paySupplier(f, invoiceId, 30)).error?.message).toMatch(
    /missing its original control account/
  );
  await f.db
    .deleteFrom("invoiceSettlement")
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .deleteFrom("payment")
    .where("companyId", "=", f.companyId)
    .execute();

  // A date before the cutover is refused.
  expect(
    (await postToLedger(f, invoiceId, f.beforeCutover)).error?.message
  ).toMatch(/on or after the accounting cutover/);

  const preview = unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "preview-purchase-invoice-ledger-posting",
      { invoiceId, postingDate: f.cutoverDate },
      previewPurchaseInvoiceLedgerPosting
    )
  );
  const posted = unwrap(await postToLedger(f, invoiceId));

  // 10 x 3 = 30 payable: the 5 on hand write up inventory (15), the 5
  // shipped are purchase variance (15). The receipt credited GR/IR
  // nothing, and the clearing line says so, as the invoice posting's.
  const ppv = await purchaseVarianceAccount(f);
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("grni")]: 0,
    [f.account("payables")]: 30,
    [f.account("inventory")]: 15,
    [ppv!]: 15
  });
  // The preview showed exactly what was posted.
  expect(
    preview.lines
      .map((line) => [line.accountId, line.debit, line.credit])
      .sort()
  ).toEqual(
    [
      [f.account("payables"), 0, 30],
      [f.account("inventory"), 15, 0],
      [ppv, 15, 0]
    ].sort()
  );
  expect(preview.hasOpeningValue).toBe(false);

  // The inventory ledger moved with the GL.
  expect(await inventoryLedgerValue(f)).toBe(
    Math.round((await glBalance(f, "inventory")) * 100) / 100
  );

  // Posted once: the invoice now has its payable, and a payment posts.
  expect(await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)).toEqual({
    eligible: false,
    reason: "The invoice's payable is already in the GL."
  });
  expect((await postToLedger(f, invoiceId)).error).toMatchObject({
    status: 400,
    message: "The invoice's payable is already in the GL."
  });
  expect((await paySupplier(f, invoiceId, 30)).error).toBeNull();
  expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
});

test("writes the price onto the layer of a receipt after the cutover at no cost", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 5 parts ordered at 8, invoiced at no price.
  const order = await orderParts(f, 5, 8);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  // After it: the parts arrive, costed at the invoice's accrual (0),
  // and the price (10) is entered.
  await receive(f, order);
  await priceAfterCutover(f, invoiceId, 10);
  expect(await inventoryLedgerValue(f)).toBe(0);

  unwrap(await postToLedger(f, invoiceId));

  // GR/IR stays clear, and payables hold the 50 the supplier billed.
  expect(await glBalance(f, "grni")).toBeCloseTo(0, 6);
  expect(await glBalance(f, "payables")).toBeCloseTo(50, 6);
  // All 5 are on hand, so inventory carries the whole 50.
  expect(await glBalance(f, "inventory")).toBeCloseTo(50, 6);
  expect(await inventoryLedgerValue(f)).toBe(50);
});

test("clears the value the opening balance holds against Migration Clearing", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 5 parts received at 8 (40), invoiced at no
  // price. The prior books hold the stock against equity.
  const order = await orderParts(f, 5, 8);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, [
    { account: "inventory", debit: 40, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 40 }
  ]);
  await priceAfterCutover(f, invoiceId, 9);

  const preview = unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "preview-purchase-invoice-ledger-posting",
      { invoiceId, postingDate: f.cutoverDate },
      previewPurchaseInvoiceLedgerPosting
    )
  );
  expect(preview.hasOpeningValue).toBe(true);
  const posted = unwrap(await postToLedger(f, invoiceId));

  // 45 payable: 40 was already in the opening inventory, so it debits
  // Migration Clearing; the other 5 write up the 5 parts on hand.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 45,
    [f.account("migration-clearing")]: -40,
    [f.account("inventory")]: 5
  });
  expect(await inventoryLedgerValue(f)).toBe(45);
  expect(await glBalance(f, "inventory")).toBeCloseTo(45, 6);
});

// The dialog shows the offset field from the preview's answer, not from
// whether the preview was refused.
test("previews that an offset account is required when the company has no Migration Clearing default", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 5, 8);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, [
    { account: "inventory", debit: 40, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 40 }
  ]);
  await priceAfterCutover(f, invoiceId, 9);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({ migrationClearingAccount: null })
      .where("companyId", "=", f.companyId)
      .execute();
  });
  const preview = (openingOffsetAccountId?: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "preview-purchase-invoice-ledger-posting",
      { invoiceId, postingDate: f.cutoverDate, openingOffsetAccountId },
      previewPurchaseInvoiceLedgerPosting
    );

  expect(unwrap(await preview())).toEqual({
    lines: [],
    hasOpeningValue: true,
    offsetAccountRequired: true
  });
  expect((await postToLedger(f, invoiceId)).error).toMatchObject({
    status: 400,
    message: expect.stringMatching(/Choose the account to offset it against/)
  });

  const chosen = unwrap(await preview(f.account("migration-clearing")));
  expect(chosen.offsetAccountRequired).toBe(false);
  expect(chosen.hasOpeningValue).toBe(true);
  expect(chosen.lines.length).toBeGreaterThan(0);
});

// Two invoices on one PO line, posted on the same day before the cutover: the
// one created first invoiced the first units received. Their ids sort the
// other way, so neither the id nor a text comparison of the creation times
// (Wednesday before Thursday reads "Wed" after "Thu") puts them in order.
test("takes an invoice created earlier on the same posting date as invoicing the first units", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 10 parts ordered at 8, the first 5 received (the
  // opening stock), all 10 invoiced at no price in two invoices of 5.
  const order = await orderParts(f, 10, 8);
  await receive(f, order, 5);
  await invoiceAtNoPrice(f, order, {
    key: "z-earlier",
    quantity: 5,
    createdAt: "2026-01-07T10:00:00Z"
  });
  const later = await invoiceAtNoPrice(f, order, {
    key: "a-later",
    quantity: 5,
    createdAt: "2026-01-08T10:00:00Z"
  });
  await enable(f, [
    { account: "inventory", debit: 40, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 40 }
  ]);
  // After it: the other 5 arrive, and the later invoice is priced at 9.
  await receive(f, order);
  await priceAfterCutover(f, later, 9);

  const posted = unwrap(await postToLedger(f, later));

  // The earlier invoice billed the 5 in the opening stock, so the later one
  // bills the 5 received after the cutover: none of it is opening value.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("grni")]: 0,
    [f.account("payables")]: 45,
    [f.account("inventory")]: 45
  });
  expect(await inventoryLedgerValue(f)).toBe(85);
  expect(await glBalance(f, "inventory")).toBeCloseTo(85, 6);
});

// The receipt after the cutover costs the 5 the invoice accrued at its 0 and
// the 5 no invoice covered at the order's 8: one receipt of 10 at 40, which
// the invoice posting clears at its average, as it would any receipt.
test("clears GR/IR at the cost of a receipt after the cutover that credited it at a price, and the next invoice clears the rest", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 10 parts ordered at 8, 5 invoiced at no price.
  const order = await orderParts(f, 10, 8);
  const invoiceId = await invoiceAtNoPrice(f, order, { quantity: 5 });
  await enable(f, []);
  // After it: all 10 arrive, crediting GR/IR 40, and the invoice is
  // priced at 9.
  await receive(f, order);
  await priceAfterCutover(f, invoiceId, 9);

  const posted = unwrap(await postToLedger(f, invoiceId));

  // 45 payable: GR/IR cleared at the receipt's 4 a unit (20), the other 25
  // on the 5 on hand.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("grni")]: -20,
    [f.account("payables")]: 45,
    [f.account("inventory")]: 25
  });
  expect(await inventoryLedgerValue(f)).toBe(65);
  expect(await glBalance(f, "inventory")).toBeCloseTo(65, 6);

  // The other 5, billed at the order's 8 through the invoice posting, take
  // what GR/IR holds: it clears, and the stock is worth what was billed.
  await postInvoice(f, order, 5, 8);
  expect(await glBalance(f, "grni")).toBeCloseTo(0, 6);
  expect(await glBalance(f, "payables")).toBeCloseTo(85, 6);
  expect(await glBalance(f, "inventory")).toBeCloseTo(85, 6);
  expect(await inventoryLedgerValue(f)).toBe(85);
});

test("clears GR/IR for a machine received after the cutover, and adds the price over it to the asset's cost", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: a machine ordered at 1,000, invoiced at no price.
  const order = await orderMachine(f, 1000);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  // After it: the machine arrives at the order's 1,000, which makes the
  // asset Active at that cost, and the invoice is priced at 1,100.
  await receive(f, order);
  await priceAfterCutover(f, invoiceId, 1100);

  const posted = unwrap(await postToLedger(f, invoiceId));

  // The 100 over the receipt is the asset's cost, not purchase variance.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("grni")]: -1000,
    [f.account("payables")]: 1100,
    [f.account("fixed-assets")]: 100
  });
  expect(
    await f.db
      .selectFrom("fixedAsset")
      .select(["status", "acquisitionCost"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", order.assetId!)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Active", acquisitionCost: 1100 });
  // The register and the GL agree, and GR/IR is clear.
  expect(await glBalance(f, "fixed-assets")).toBeCloseTo(1100, 6);
  expect(await glBalance(f, "grni")).toBeCloseTo(0, 6);
});

test("adds each line's amount to its own asset's cost when no purchase order names them", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: two Draft machines of one class, invoiced at no
  // price with no purchase order, the mill on two lines.
  const invoiceId = `${f.prefix}-assets`;
  const { mill, lathe, lineIds } = await seed(f, async (trx) => {
    const [mill, lathe] = (await draftAssets(trx, f, ["Mill", "Lathe"])) as [
      string,
      string
    ];
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-ASSETS",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Open",
        postingDate: f.today,
        dateIssued: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    const lines = await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        [mill, mill, lathe].map((assetId) => ({
          invoiceId,
          invoiceLineType: "Fixed Asset" as const,
          assetId,
          quantity: 1,
          supplierUnitPrice: 0,
          exchangeRate: 1,
          conversionFactor: 1,
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute();
    return { mill, lathe, lineIds: lines.map((line) => line.id) };
  });
  await enable(f, []);
  // After it: the lines are priced 100 and 200 (the mill) and 500 (the lathe).
  await seedBatch(f, async (trx) => {
    for (const [index, price] of [100, 200, 500].entries()) {
      await trx
        .updateTable("purchaseInvoiceLine")
        .set({ supplierUnitPrice: price })
        .where("companyId", "=", f.companyId)
        .where("id", "=", lineIds[index]!)
        .execute();
    }
  });

  const posted = unwrap(await postToLedger(f, invoiceId));

  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 800,
    [f.account("fixed-assets")]: 800
  });
  // Each asset takes its own lines, not every line on the class's account.
  const assets = await f.db
    .selectFrom("fixedAsset")
    .select(["id", "status", "acquisitionCost", "depreciationStartDate"])
    .where("companyId", "=", f.companyId)
    .execute();
  // Active at cost, and not in service: nothing depreciates until a person
  // places each asset in service.
  expect(Object.fromEntries(assets.map((asset) => [asset.id, asset]))).toEqual({
    [mill]: {
      id: mill,
      status: "Active",
      acquisitionCost: 300,
      depreciationStartDate: null
    },
    [lathe]: {
      id: lathe,
      status: "Active",
      acquisitionCost: 500,
      depreciationStartDate: null
    }
  });
  expect(await glBalance(f, "fixed-assets")).toBeCloseTo(800, 6);
});

test("a second post for the same item waits for the first, and writes up only the opening units it left", async ({
  db,
  connect
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 20 parts received, invoiced at no price in two
  // invoices of 10. After it: 5 shipped (15 opening units left), and both
  // priced at 3. Each invoice clears 10 opening units: the first writes up
  // 10 of the 15, the second the 5 left, and its other 5 are variance.
  const order = await orderParts(f, 20, 0);
  await receive(f, order);
  const first = await invoiceAtNoPrice(f, order, {
    key: "first",
    quantity: 10,
    createdAt: "2026-01-07T10:00:00Z"
  });
  const second = await invoiceAtNoPrice(f, order, {
    key: "second",
    quantity: 10,
    createdAt: "2026-01-08T10:00:00Z"
  });
  await enable(f, []);
  await shipFiveParts(f);
  await priceAfterCutover(f, first, 3);
  await priceAfterCutover(f, second, 3);
  // Two periods: posts in one period wait on its row anyway.
  const nextPeriod = await openNextPeriod(f);

  // The first post done but not committed on one connection while the
  // second starts on another, dated in the next period.
  const [holder, writer] = await Promise.all([connect(), connect()]);
  const [holderPid, writerPid] = await Promise.all([
    backendPid(holder),
    backendPid(writer)
  ]);
  let finished = false;
  let secondPost!: ReturnType<typeof postToLedger>;
  await holder.transaction().execute(async (trx) => {
    unwrap(await postToLedger({ ...f, db: trx }, first));
    secondPost = postToLedger({ ...f, db: writer }, second, nextPeriod).finally(
      () => {
        finished = true;
      }
    );
    await waitUntilBlocked(f.db, holderPid, writerPid, () => finished);
  });

  const posted = unwrap(await secondPost);
  const ppv = await purchaseVarianceAccount(f);
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("grni")]: 0,
    [f.account("payables")]: 30,
    [f.account("inventory")]: 15,
    [ppv!]: 15
  });
  // The written-up units never exceed the opening units left.
  const writtenUp = await f.db
    .selectFrom("costLedger as child")
    .innerJoin("costLedger as layer", (join) =>
      join
        .onRef("layer.id", "=", "child.appliesToCostLedgerId")
        .onRef("layer.companyId", "=", "child.companyId")
    )
    .select(sql<number>`sum("child"."quantity")`.as("quantity"))
    .where("child.companyId", "=", f.companyId)
    .where("child.documentType", "=", "Purchase Invoice")
    .where("layer.documentId", "is", null)
    .executeTakeFirstOrThrow();
  expect(Number(writtenUp.quantity)).toBe(15);
});

// A receipt line counts the item's own units, whatever the order buys it in.
test("counts boxes received before the cutover in the units they hold", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 2 boxes of 10 ordered at 80, the first box received
  // (10 parts at 8, the opening stock), both invoiced at no price.
  const order = await orderParts(f, 2, 80, { conversionFactor: 10 });
  await receive(f, order, 10);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, [
    { account: "inventory", debit: 80, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 80 }
  ]);
  // After it: the second box arrives, and the invoice is priced at 90 a box.
  await receive(f, order);
  await priceAfterCutover(f, invoiceId, 90);

  const posted = unwrap(await postToLedger(f, invoiceId));

  // 180 payable: the 10 parts in the opening stock hold 80 of it already.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 180,
    [f.account("migration-clearing")]: -80,
    [f.account("inventory")]: 100
  });
  expect(await inventoryLedgerValue(f)).toBe(180);
  expect(await glBalance(f, "inventory")).toBeCloseTo(180, 6);
});

// What leaves stock takes the written-up units first, so they are no longer
// part of what is left.
test("writes up the opening units still at their old cost after stock written up by an earlier post has shipped", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  // Before the cutover: 20 parts received, invoiced at no price in two
  // invoices of 10. After it: both priced at 3, the first posted, 5 shipped.
  const order = await orderParts(f, 20, 0);
  await receive(f, order);
  const first = await invoiceAtNoPrice(f, order, {
    key: "first",
    quantity: 10,
    createdAt: "2026-01-07T10:00:00Z"
  });
  const second = await invoiceAtNoPrice(f, order, {
    key: "second",
    quantity: 10,
    createdAt: "2026-01-08T10:00:00Z"
  });
  await enable(f, []);
  await priceAfterCutover(f, first, 3);
  await priceAfterCutover(f, second, 3);
  unwrap(await postToLedger(f, first));
  await shipFiveParts(f);

  const posted = unwrap(await postToLedger(f, second));

  // 15 are left, 5 of them written up: the second invoice's 10 are in stock.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("grni")]: 0,
    [f.account("payables")]: 30,
    [f.account("inventory")]: 30
  });
  expect(await inventoryLedgerValue(f)).toBe(45);
  expect(await glBalance(f, "inventory")).toBeCloseTo(45, 6);
});

// A service is never received, so no receipt can be asked for.
test("expenses a service line", async ({ db }) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 1, 0, { service: true });
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  await priceAfterCutover(f, invoiceId, 30);

  const posted = unwrap(await postToLedger(f, invoiceId));

  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 30,
    [(await indirectCostAccount(f))!]: 30
  });
});

// A receipt after the post would average its accrual with the cutover's at no
// price, and leave part of it on GR/IR.
test("waits for the rest of a partly received line", async ({ db }) => {
  const f = await createUnbookedCompany(db);
  const { order, invoiceId } = await halfReceived(f);

  expect((await postToLedger(f, invoiceId)).error?.message).toMatch(
    /Receive it first/
  );

  await receive(f, order);
  const posted = unwrap(await postToLedger(f, invoiceId));

  // 90 payable: 40 is in the opening stock, 50 on the 10 on hand.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 90,
    [f.account("migration-clearing")]: -40,
    [f.account("inventory")]: 50
  });
  expect(await glBalance(f, "grni")).toBeCloseTo(0, 6);
  expect(await inventoryLedgerValue(f)).toBe(90);
  expect(await glBalance(f, "inventory")).toBeCloseTo(90, 6);
});

// Boxes of 0.453592 units: the receipts and the item ledger hold 5 decimals.
test.for([
  { boxes: 2, receipts: [0.90718] }, // 0.907184 billed
  { boxes: 3, receipts: [1.36078] }, // 1.360776 billed
  { boxes: 3, receipts: [0.45359, 0.45359, 0.45359] } // 1.36077 received
])(
  "takes $boxes boxes as received by receipts of $receipts",
  async ({ boxes, receipts }, { db }) => {
    const f = await createUnbookedCompany(db);
    const order = await orderParts(f, 6, 0, { conversionFactor: 0.453592 });
    for (const quantity of receipts) await receive(f, order, quantity);
    const invoiceId = await invoiceAtNoPrice(f, order, { quantity: boxes });
    await enable(f, []);
    await priceAfterCutover(f, invoiceId, 1200 / boxes);

    const posted = unwrap(await postToLedger(f, invoiceId));

    expect(await journalAmounts(f, posted.journalId)).toMatchObject({
      [f.account("payables")]: 1200
    });
    expect(await outOfBalance(f, posted.journalId)).toBe(0);
  }
);

test("accrues the units a line closed short will never receive", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const { order, invoiceId } = await halfReceived(f);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("purchaseOrderLine")
      .set({ receivedComplete: true })
      .where("companyId", "=", f.companyId)
      .where("id", "=", order.purchaseOrderLineId)
      .execute();
  });

  const posted = unwrap(await postToLedger(f, invoiceId));

  // 90 payable: 40 in the opening stock, 5 on it, 45 for the 5 not received.
  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 90,
    [f.account("migration-clearing")]: -40,
    [f.account("inventory")]: 5,
    [f.account("grni")]: -45
  });
});

// The balance is rounded to the invoice's currency, the total is not.
test("does not take an amount finer than the invoice's currency for a payment", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 5, 0);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  // 5 at 2.00098 is 10.0049 in a currency at 0.75 to the base one: 13.3399,
  // of which 10.00 (13.3333) can be paid.
  await priceAfterCutover(f, invoiceId, 2.00098);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("purchaseInvoice")
      .set({ exchangeRate: 0.75 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", invoiceId)
      .execute();
    await trx
      .updateTable("purchaseInvoiceLine")
      .set({ exchangeRate: 0.75 })
      .where("companyId", "=", f.companyId)
      .where("invoiceId", "=", invoiceId)
      .execute();
  });

  expect(
    await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)
  ).toMatchObject({ eligible: true });
});

test("refuses an invoice whose freight is on no line it can post", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 5, 0);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("purchaseInvoiceDelivery")
      .set({ supplierShippingCost: 20 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", invoiceId)
      .execute();
    await trx
      .updateTable("purchaseInvoiceLine")
      .set({ quantity: 0 })
      .where("companyId", "=", f.companyId)
      .where("invoiceId", "=", invoiceId)
      .execute();
  });

  expect((await postToLedger(f, invoiceId)).error).toMatchObject({
    status: 400,
    message: expect.stringMatching(
      /share of the shipping cost, but no quantity/
    )
  });
});

// Its disposal already took its cost off the books, and the invoice cannot be
// voided to take back what the post would add.
test("refuses an asset disposed since the invoice", async ({ db }) => {
  const f = await createUnbookedCompany(db);
  const order = await orderMachine(f, 1000);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  await receive(f, order);
  await priceAfterCutover(f, invoiceId, 1100);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("fixedAsset")
      .set({ status: "Disposed" })
      .where("companyId", "=", f.companyId)
      .where("id", "=", order.assetId!)
      .execute();
  });

  expect((await postToLedger(f, invoiceId)).error?.message).toMatch(/disposed/);
});

test("defaults to the first Open period after a Closed cutover month, and previews its refusal", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 5, 0);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await enable(f, []);
  await priceAfterCutover(f, invoiceId, 2);
  // The cutover's month is Closed; the next month is Open.
  const next = { start: await openNextPeriod(f) };
  await f.db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("companyId", "=", f.companyId)
    .where("startDate", "<=", f.cutoverDate)
    .where("endDate", ">=", f.cutoverDate)
    .execute();

  expect(
    await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)
  ).toMatchObject({ eligible: true, defaultPostingDate: next.start });
  expect(
    (
      await invokePosting(
        handlesOf(f.ctx),
        "preview-purchase-invoice-ledger-posting",
        { invoiceId, postingDate: f.cutoverDate },
        previewPurchaseInvoiceLedgerPosting
      )
    ).error?.message
  ).toMatch(/is closed/);
  expect((await postToLedger(f, invoiceId, next.start)).error).toBeNull();
});

test("posts an invoice whose only payment is a draft dated before the cutover", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const { invoiceId } = await halfReceived(f);
  const paymentId = `${f.prefix}-draft`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "DRAFT",
        paymentType: "Disbursement",
        supplierId: f.supplierId,
        paymentDate: f.beforeCutover,
        postingDate: f.beforeCutover,
        currencyCode: "USD",
        totalAmount: 90,
        exchangeRate: 1,
        bankAccount: f.account("bank"),
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetPurchaseInvoiceId: invoiceId,
        sourceAmount: 90,
        appliedAmount: 90,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: f.beforeCutover,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });

  expect(
    await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)
  ).toMatchObject({ eligible: true });
});

test("refuses an invoice posted on or after the cutover", async ({ db }) => {
  const f = await createUnbookedCompany(db);
  const order = await orderParts(f, 5, 8);
  await enable(f, []);
  await receive(f, order);
  const invoiceId = await invoiceAtNoPrice(f, order);
  await priceAfterCutover(f, invoiceId, 9);

  expect(await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)).toEqual({
    eligible: false,
    reason: expect.stringMatching(/before the accounting cutover/)
  });
  expect((await postToLedger(f, invoiceId)).error).toMatchObject({
    status: 400,
    message:
      "Only an invoice posted before the accounting cutover can be posted this way."
  });
  // Nothing was written.
  const journals = await f.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("description", "like", "%(posted after cutover)")
    .where("status", "in", [...GL_JOURNAL_STATUSES])
    .execute();
  expect(journals).toEqual([]);
});

type EnteredLine = {
  invoiceLineType: "Part" | "Tool" | "Service" | "G/L Account";
  itemId?: string;
  accountId?: string;
  order?: Order;
  quantity: number;
  unitPrice: number;
  conversionFactor?: number;
};

/** Lines on an invoice, as the invoice's own screen writes them. */
async function addLines(
  trx: KyselyTx,
  f: Fixture,
  invoiceId: string,
  lines: EnteredLine[]
) {
  await trx
    .insertInto("purchaseInvoiceLine")
    .values(
      lines.map(({ order, unitPrice, conversionFactor = 1, ...line }) => ({
        ...line,
        conversionFactor,
        invoiceId,
        purchaseOrderId: order?.purchaseOrderId ?? null,
        purchaseOrderLineId: order?.purchaseOrderLineId ?? null,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      }))
    )
    .execute();
}

/** An invoice entered and posted through the invoice posting. With
 *  `skipReceiptPost`, the receipt of its goods is left Draft, as the post
 *  dialog leaves it for tracked parts. */
async function enterInvoice(
  f: Fixture,
  key: string,
  lines: EnteredLine[],
  { skipReceiptPost = false }: { skipReceiptPost?: boolean } = {}
) {
  const invoiceId = `${f.prefix}-${key}`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: key.toUpperCase(),
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        dateIssued: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    await addLines(trx, f, invoiceId, lines);
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId, skipReceiptPost },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

/** Deletes the draft receipts, as the enable asks of a draft dated before
 *  the cutover. */
async function deleteDraftReceipts(f: Fixture) {
  await f.db
    .deleteFrom("receipt")
    .where("companyId", "=", f.companyId)
    .where("status", "!=", "Posted")
    .execute();
}

async function onHand(f: Fixture) {
  const row = await f.db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.partId)
    .executeTakeFirstOrThrow();
  return row.quantity;
}

/** `quantity` of the fixture's part on no purchase order. */
const parts = (f: Fixture, quantity: number, unitPrice: number) =>
  ({
    invoiceLineType: "Part",
    itemId: f.partId,
    quantity,
    unitPrice
  }) satisfies EnteredLine;

/** Force Delete (Admin) of a document: one Admin asks, another approves. */
async function forceDelete(
  f: Fixture,
  client: Parameters<typeof callersOf>[1],
  documentType: "purchaseInvoice" | "payment",
  documentId: string,
  confirmation: string
) {
  const requester = `${f.prefix}-requester`;
  const approver = `${f.prefix}-approver`;
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("user")
      .values(
        [requester, approver].map((id) => ({
          id,
          email: `${id}@example.com`,
          active: true
        }))
      )
      .execute();
    const employeeTypeId = `${f.prefix}-admin`;
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: employeeTypeId,
        systemType: "Admin",
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values(
        [requester, approver].map((id) => ({
          id,
          employeeTypeId,
          companyId: f.companyId,
          active: true
        }))
      )
      .execute();
  });
  const as = callersOf(f, client);
  const held = { invoicing: "all" } as const;
  const { requestId } = (
    await requestDocumentForceDelete(as.employee(held, { userId: requester }), {
      documentType,
      documentId,
      reason: "Entered again",
      confirmation,
      approverId: approver
    })
  ).unwrap();
  (
    await decideDocumentForceDelete(as.employee(held, { userId: approver }), {
      documentType,
      requestId,
      decision: "approve"
    })
  ).unwrap();
}

describe("a line replaced after the invoice posted", () => {
  test("is left out once it has no quantity and no amount", async ({ db }) => {
    const f = await createUnbookedCompany(db);
    const order = await orderParts(f, 2, 0);
    await receive(f, order);
    const invoiceId = await invoiceAtNoPrice(f, order);
    await enable(f, []);
    await priceAfterCutover(f, invoiceId, 219);
    await seed(f, (trx) =>
      addLines(trx, f, invoiceId, [
        { ...parts(f, 0, 0), order },
        // Its price alone is no amount.
        { ...parts(f, 0, 219), order }
      ])
    );

    const posted = unwrap(await postToLedger(f, invoiceId));

    // 2 x 219, all on the 2 parts on hand.
    expect(await journalAmounts(f, posted.journalId)).toEqual({
      [f.account("grni")]: 0,
      [f.account("payables")]: 438,
      [f.account("inventory")]: 438
    });
    expect(await inventoryLedgerValue(f)).toBe(438);
    expect((await paySupplier(f, invoiceId, 438)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });
});

describe("goods received with the invoice, on no purchase order", () => {
  test("write up the units on hand, and send the used ones to PPV", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    // Before the cutover: 8 parts brought in by the invoice at no price, 5
    // of them shipped.
    const invoiceId = await enterInvoice(f, "direct", [parts(f, 8, 0)]);
    await shipFiveParts(f);
    await enable(f, []);
    await priceAfterCutover(f, invoiceId, 50);

    const posted = unwrap(await postToLedger(f, invoiceId));

    // 8 x 50 = 400 payable: 3 on hand (150), 5 used (250).
    const ppv = await purchaseVarianceAccount(f);
    expect(await journalAmounts(f, posted.journalId)).toEqual({
      [f.account("grni")]: 0,
      [f.account("payables")]: 400,
      [f.account("inventory")]: 150,
      [ppv!]: 250
    });
    expect(await inventoryLedgerValue(f)).toBe(150);
    // A line's reference names a purchase order line, and this one has none.
    const references = await f.db
      .selectFrom("journalLine")
      .select("documentLineReference")
      .distinct()
      .where("companyId", "=", f.companyId)
      .where("journalId", "=", posted.journalId)
      .execute();
    expect(references).toEqual([{ documentLineReference: null }]);
    expect((await paySupplier(f, invoiceId, 400)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });

  test("clear the value the opening balance holds, whatever line brought the units in", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    // Two lines of one part, 5 and 3, at 6 in the opening balance (48).
    const invoiceId = await enterInvoice(f, "direct", [
      parts(f, 5, 0),
      parts(f, 3, 0)
    ]);
    await f.db
      .insertInto("accountingCutoverItemCost")
      .values({
        itemId: f.partId,
        unitCost: 6,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await enable(f, [
      { account: "inventory", debit: 48, credit: 0 },
      { account: "retained-earnings", debit: 0, credit: 48 }
    ]);
    await priceAfterCutover(f, invoiceId, 50);

    const posted = unwrap(await postToLedger(f, invoiceId));

    expect(await journalAmounts(f, posted.journalId)).toEqual({
      [f.account("payables")]: 400,
      [f.account("migration-clearing")]: -48,
      [f.account("inventory")]: 352
    });
    expect(await inventoryLedgerValue(f)).toBe(400);
    expect(await glBalance(f, "inventory")).toBeCloseTo(400, 6);
  });

  test("are taken as the stock the cutover counted when they came in by hand", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    const invoiceId = await enterInvoice(f, "direct", [parts(f, 2, 0)], {
      skipReceiptPost: true
    });
    await deleteDraftReceipts(f);
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Positive Adjmt.",
          itemId: f.partId,
          locationId: f.locationId,
          quantity: 2
        },
        postInventoryAdjustment
      )
    );
    await enable(f, []);
    await priceAfterCutover(f, invoiceId, 200);

    const posted = unwrap(await postToLedger(f, invoiceId));

    expect(await journalAmounts(f, posted.journalId)).toMatchObject({
      [f.account("payables")]: 400,
      [f.account("inventory")]: 400
    });
    expect(await onHand(f)).toBe(2);
    expect(await inventoryLedgerValue(f)).toBe(400);
  });

  // 2 x 0.453592 = 0.907184 and 3 x 0.453592 = 1.360776: the item ledger holds
  // 0.90718 and 1.36078.
  test.for([2, 3])(
    "came into stock at the ledger's precision, not the conversion's (%i boxes)",
    async (boxes, { db }) => {
      const f = await createUnbookedCompany(db);
      const invoiceId = await enterInvoice(f, "direct", [
        { ...parts(f, boxes, 0), conversionFactor: 0.453592 }
      ]);
      await enable(f, []);
      await priceAfterCutover(f, invoiceId, 1200 / boxes);

      const posted = unwrap(await postToLedger(f, invoiceId));

      expect(await journalAmounts(f, posted.journalId)).toMatchObject({
        [f.account("payables")]: 1200,
        [f.account("inventory")]: 1200
      });
      expect(await outOfBalance(f, posted.journalId)).toBe(0);
    }
  );

  test("come back out of inventory at their value when the invoice is force deleted after", async ({
    db,
    client
  }) => {
    const f = await createUnbookedCompany(db);
    const invoiceId = await enterInvoice(f, "direct", [parts(f, 8, 0)]);
    await enable(f, []);
    await priceAfterCutover(f, invoiceId, 50);
    unwrap(await postToLedger(f, invoiceId));

    await forceDelete(f, client, "purchaseInvoice", invoiceId, "DIRECT");

    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
    expect(await glBalance(f, "inventory")).toBeCloseTo(0, 6);
    expect(await inventoryLedgerValue(f)).toBe(0);
  });
});

test("expenses a service on no purchase order", async ({ db }) => {
  const f = await createUnbookedCompany(db);
  const invoiceId = await enterInvoice(f, "service", [
    {
      invoiceLineType: "Service",
      itemId: f.serviceId,
      quantity: 2,
      unitPrice: 0
    }
  ]);
  await enable(f, []);
  await priceAfterCutover(f, invoiceId, 50);

  const posted = unwrap(await postToLedger(f, invoiceId));

  expect(await journalAmounts(f, posted.journalId)).toEqual({
    [f.account("payables")]: 100,
    [(await indirectCostAccount(f))!]: 100
  });
});

// The invoice cannot be voided or changed, so each refusal names what can be
// done, and doing it leaves the supplier paid.
describe("an invoice it cannot post is force deleted and entered again", () => {
  /** An item line on a fixed asset's order line, which a receipt of the
   *  order cannot bring into stock. */
  async function toolOnAssetOrder(f: Fixture) {
    const order = await orderMachine(f, 0);
    const invoiceId = await invoiceAtNoPrice(f, order);
    await enable(f, []);
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("purchaseInvoiceLine")
        .set({ quantity: 0 })
        .where("companyId", "=", f.companyId)
        .where("invoiceId", "=", invoiceId)
        .execute();
      await addLines(trx, f, invoiceId, [
        { ...parts(f, 2, 200), invoiceLineType: "Tool", order }
      ]);
    });
    return { invoiceId, again: parts(f, 2, 200) };
  }

  /** Goods whose receipt was left Draft, then deleted: none of them reached
   *  stock. */
  async function receiptNeverPosted(f: Fixture) {
    const invoiceId = await enterInvoice(
      f,
      "purchase-invoice",
      [parts(f, 2, 0)],
      { skipReceiptPost: true }
    );
    await deleteDraftReceipts(f);
    await enable(f, []);
    await priceAfterCutover(f, invoiceId, 200);
    return { invoiceId, again: parts(f, 2, 200) };
  }

  /** A part billed on a service's order line, which no receipt fulfils. */
  async function partOnServiceOrder(f: Fixture) {
    const order = await orderParts(f, 2, 0, { service: true });
    const invoiceId = await enterInvoice(f, "purchase-invoice", [
      { ...parts(f, 0, 0), order }
    ]);
    await enable(f, []);
    await seed(f, (trx) =>
      addLines(trx, f, invoiceId, [{ ...parts(f, 2, 200), order }])
    );
    return { invoiceId, again: parts(f, 2, 200) };
  }

  async function twoLinesOnOneOrderLine(f: Fixture) {
    const order = await orderParts(f, 2, 0);
    await receive(f, order);
    const invoiceId = await invoiceAtNoPrice(f, order, { quantity: 1 });
    await enable(f, []);
    await seed(f, (trx) =>
      addLines(trx, f, invoiceId, [{ ...parts(f, 1, 0), order }])
    );
    await priceAfterCutover(f, invoiceId, 200);
    // One line on the order line: its goods are already in stock.
    return { invoiceId, again: { ...parts(f, 2, 200), order } };
  }

  test.for([
    {
      name: "an item on a fixed asset's order line",
      invoice: toolOnAssetOrder,
      refusal: /bills a Fixed Asset purchase order line/,
      inventory: 400,
      variance: 0
    },
    {
      name: "a part on a service's order line",
      invoice: partOnServiceOrder,
      refusal: /bills a Service purchase order line/,
      inventory: 400,
      variance: 0
    },
    {
      name: "goods whose receipt was never posted",
      invoice: receiptNeverPosted,
      refusal: /never came into stock/,
      inventory: 400,
      variance: 0
    },
    {
      name: "two lines on one order line",
      invoice: twoLinesOnOneOrderLine,
      refusal: /Two lines bill the same purchase order line/,
      // The order line was received before the cutover, so the opening
      // balance keeps its value and the whole invoice is variance.
      inventory: 0,
      variance: 400
    }
  ])("$name", async ({ invoice, refusal, ...books }, { db, client }) => {
    const f = await createUnbookedCompany(db);
    const { invoiceId, again } = await invoice(f);

    const refused = (await postToLedger(f, invoiceId)).error;
    expect(refused).toMatchObject({
      status: 400,
      message: expect.stringMatching(refusal)
    });
    expect(refused?.message).toMatch(
      /Force Delete the invoice, then enter it again/
    );

    await forceDelete(
      f,
      client,
      "purchaseInvoice",
      invoiceId,
      "PURCHASE-INVOICE"
    );
    const enteredId = await enterInvoice(f, "again", [again]);

    expect(await onHand(f)).toBe(2);
    expect(await inventoryLedgerValue(f)).toBe(books.inventory);
    expect(await glBalance(f, "inventory")).toBeCloseTo(books.inventory, 6);
    expect(await varianceBalance(f)).toBe(books.variance);
    expect((await paySupplier(f, enteredId, 400)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });
});

describe("an invoice paid in full before the cutover, whose payment is reversed after it", () => {
  /** An invoice of 100 for a service, paid by `payments`, all before the
   *  cutover: the opening balance holds nothing of it. */
  async function paidInvoice(
    f: Fixture,
    payments: Record<string, number>,
    { journals = true, voided }: { journals?: boolean; voided?: string } = {}
  ) {
    const invoiceId = await enterInvoice(f, "paid", [
      {
        invoiceLineType: "Service",
        itemId: f.serviceId,
        quantity: 1,
        unitPrice: 100
      }
    ]);
    for (const [key, amount] of Object.entries(payments)) {
      unwrap(await paySupplier(f, invoiceId, amount, key));
      if (key === voided) await voidPayment(f, key);
    }
    if (!journals) await deleteJournals(f, ["Purchase Invoice", "Payment"]);
    await enable(f, [
      { account: "bank", debit: 0, credit: 100 },
      { account: "retained-earnings", debit: 100, credit: 0 }
    ]);
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
    return invoiceId;
  }

  const voidPayment = async (f: Fixture, key: string) =>
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-payment",
        { type: "void", paymentId: `${f.prefix}-${key}` },
        postPayment
      )
    );

  test.for([
    { reversal: "void", journals: true },
    { reversal: "force delete", journals: true },
    // Posted before Carbon kept journals.
    { reversal: "force delete", journals: false }
  ])(
    "is paid again after a $reversal, and not posted to the GL a second time (own journal: $journals)",
    async ({ reversal, journals }, { db, client }) => {
      const f = await createUnbookedCompany(db);
      const invoiceId = await paidInvoice(f, { first: 100 }, { journals });
      if (reversal === "void") await voidPayment(f, "first");
      else
        await forceDelete(f, client, "payment", `${f.prefix}-first`, "FIRST");
      expect(await glBalance(f, "payables")).toBeCloseTo(100, 6);

      const refused = "The invoice's payable is already in the GL.";
      expect(
        await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)
      ).toEqual({ eligible: false, reason: refused });
      expect((await postToLedger(f, invoiceId)).error?.message).toBe(refused);

      expect((await paySupplier(f, invoiceId, 100, "again")).error).toBeNull();
      expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
    }
  );

  test("owes only what the reversed payments had settled", async ({ db }) => {
    const f = await createUnbookedCompany(db);
    const invoiceId = await paidInvoice(f, { first: 40, second: 60 });
    await voidPayment(f, "first");
    expect(
      (await paySupplier(f, invoiceId, 41, "too-much")).error?.message
    ).toMatch(/exceed|remaining|balance/i);
    expect((await paySupplier(f, invoiceId, 40, "third")).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);

    await voidPayment(f, "second");
    expect((await paySupplier(f, invoiceId, 60, "fourth")).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });

  // Its settlement kept the day it was entered, as those posted by older
  // versions did.
  test("is paid again when its settlement is dated after the payment", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    const invoiceId = await paidInvoice(f, { first: 100 }, { journals: false });
    await f.db
      .updateTable("invoiceSettlement")
      .set({ appliedDate: f.cutoverDate })
      .where("companyId", "=", f.companyId)
      .execute();
    await voidPayment(f, "first");

    expect((await postToLedger(f, invoiceId)).error?.message).toBe(
      "The invoice's payable is already in the GL."
    );
    expect((await paySupplier(f, invoiceId, 100, "again")).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });

  // The line's price went from 100 to 150 after the cutover: the payable of
  // the other 50 never reached the GL.
  describe("priced again since", () => {
    const refused = "Target is missing its original control account";

    test("refuses a payment of the rest", async ({ db }) => {
      const f = await createUnbookedCompany(db);
      const invoiceId = await paidInvoice(f, { first: 100 });
      await priceAfterCutover(f, invoiceId, 150);

      expect((await paySupplier(f, invoiceId, 50, "rest")).error?.message).toBe(
        refused
      );
      expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
    });

    test("counts a payment voided and entered again before the cutover once", async ({
      db
    }) => {
      const f = await createUnbookedCompany(db);
      const invoiceId = await paidInvoice(
        f,
        { first: 100, second: 100 },
        { voided: "first" }
      );
      await priceAfterCutover(f, invoiceId, 150);

      expect((await paySupplier(f, invoiceId, 50, "rest")).error?.message).toBe(
        refused
      );
    });

    test("takes a payment of what the voided one had settled, and no more", async ({
      db
    }) => {
      const f = await createUnbookedCompany(db);
      const invoiceId = await paidInvoice(f, { first: 100 });
      await voidPayment(f, "first");
      await priceAfterCutover(f, invoiceId, 150);

      expect((await paySupplier(f, invoiceId, 150, "all")).error?.message).toBe(
        refused
      );
      expect((await paySupplier(f, invoiceId, 100, "again")).error).toBeNull();
      expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
      expect((await paySupplier(f, invoiceId, 50, "rest")).error?.message).toBe(
        refused
      );
    });
  });
});

describe("an invoice a debit memo settled before the cutover", () => {
  const post = async (
    f: Fixture,
    name: "post-payment" | "post-memo",
    type: "post" | "void",
    id: string
  ) =>
    unwrap(
      name === "post-payment"
        ? await invokePosting(
            handlesOf(f.ctx),
            name,
            { type, paymentId: id },
            postPayment
          )
        : await invokePosting(
            handlesOf(f.ctx),
            name,
            { type, memoId: id },
            postMemo
          )
    );

  /** A payment that settles with a memo: the memo applied through it at no
   *  cash, or refunded by it. */
  async function settleMemo(
    f: Fixture,
    key: string,
    settlement: { memoId: string; invoiceId?: string; amount: number }
  ) {
    const paymentId = `${f.prefix}-${key}`;
    const { memoId, invoiceId, amount } = settlement;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("payment")
        .values({
          id: paymentId,
          paymentId: key.toUpperCase(),
          paymentType: invoiceId ? "Disbursement" : "Receipt",
          supplierId: f.supplierId,
          paymentDate: f.today,
          postingDate: f.today,
          currencyCode: "USD",
          totalAmount: invoiceId ? 0 : amount,
          exchangeRate: 1,
          bankAccount: f.account("bank"),
          status: "Draft",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("invoiceSettlement")
        .values({
          ...(invoiceId
            ? {
                memoId,
                appliedViaPaymentId: paymentId,
                targetPurchaseInvoiceId: invoiceId
              }
            : { paymentId, targetMemoId: memoId }),
          sourceAmount: amount,
          appliedAmount: amount,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: f.today,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    await post(f, "post-payment", "post", paymentId);
    return paymentId;
  }

  async function postedDebitMemo(f: Fixture, amount: number) {
    const memoId = `${f.prefix}-memo`;
    await f.db
      .insertInto("memo")
      .values({
        id: memoId,
        memoId: "DEBIT-1",
        companyId: f.companyId,
        supplierId: f.supplierId,
        direction: "Debit",
        memoDate: f.today,
        currencyCode: "USD",
        exchangeRate: 1,
        amount,
        createdBy: USER
      })
      .execute();
    await post(f, "post-memo", "post", memoId);
    return memoId;
  }

  /** An invoice of 100 for a service and a debit memo of 100 applied to it,
   *  all before the cutover: the opening balance holds nothing of either. */
  async function settledByMemo(f: Fixture, { journals = true } = {}) {
    const invoiceId = await enterInvoice(f, "settled", [
      {
        invoiceLineType: "Service",
        itemId: f.serviceId,
        quantity: 1,
        unitPrice: 100
      }
    ]);
    const memoId = await postedDebitMemo(f, 100);
    const paymentId = await settleMemo(f, "apply", {
      memoId,
      invoiceId,
      amount: 100
    });
    if (!journals) {
      await deleteJournals(f, ["Purchase Invoice", "Debit Memo", "Payment"]);
    }
    await enable(f, []);
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
    return { invoiceId, memoId, paymentId };
  }

  const refused = "The invoice's payable is already in the GL.";

  test("is paid once the memo is unapplied, and not posted to the GL a second time", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    const { invoiceId, memoId, paymentId } = await settledByMemo(f);
    // The invoice owes 100 and the memo is worth 100: payables stay at zero.
    await post(f, "post-payment", "void", paymentId);
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
    expect(
      await purchaseInvoiceLedgerGap(f.db, f.companyId, invoiceId)
    ).toEqual({ eligible: false, reason: refused });

    expect((await paySupplier(f, invoiceId, 100)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(-100, 6);
    await post(f, "post-memo", "void", memoId);
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });

  test("is paid once the memo is voided too", async ({ db }) => {
    const f = await createUnbookedCompany(db);
    const { invoiceId, memoId, paymentId } = await settledByMemo(f);
    await post(f, "post-payment", "void", paymentId);
    await post(f, "post-memo", "void", memoId);
    expect(await glBalance(f, "payables")).toBeCloseTo(100, 6);
    expect((await postToLedger(f, invoiceId)).error?.message).toBe(refused);

    expect((await paySupplier(f, invoiceId, 100)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(0, 6);
  });

  // The force delete takes the application with it, and its journal has no
  // line: the invoice's own journal is all that shows it once was payable.
  test("is paid once the payment that applied the memo is force deleted", async ({
    db,
    client
  }) => {
    const f = await createUnbookedCompany(db);
    const { invoiceId, paymentId } = await settledByMemo(f);
    await forceDelete(f, client, "payment", paymentId, "APPLY");
    expect((await postToLedger(f, invoiceId)).error?.message).toBe(refused);

    expect((await paySupplier(f, invoiceId, 100)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(-100, 6);
  });

  // Such documents were posted before Carbon kept journals.
  test("is paid once the memo is unapplied when neither ever had a journal", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    const { invoiceId, paymentId } = await settledByMemo(f, {
      journals: false
    });
    await post(f, "post-payment", "void", paymentId);
    expect((await postToLedger(f, invoiceId)).error?.message).toBe(refused);

    expect((await paySupplier(f, invoiceId, 100)).error).toBeNull();
    expect(await glBalance(f, "payables")).toBeCloseTo(-100, 6);
  });

  test("leaves the unapplied memo to be refunded, and refunded again after a void", async ({
    db
  }) => {
    const f = await createUnbookedCompany(db);
    const { memoId, paymentId } = await settledByMemo(f);
    await post(f, "post-payment", "void", paymentId);

    const refund = await settleMemo(f, "refund", { memoId, amount: 100 });
    expect(await glBalance(f, "payables")).toBeCloseTo(100, 6);
    await post(f, "post-payment", "void", refund);
    await settleMemo(f, "refund-again", { memoId, amount: 100 });
    expect(await glBalance(f, "payables")).toBeCloseTo(100, 6);
  });
});
