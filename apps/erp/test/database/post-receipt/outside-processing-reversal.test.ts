// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What takes an outside processing receipt's journal back or settles it: the
// void, the admin force delete, and the supplier's invoice. Each one must
// leave the WIP and GR/IR accounts at what the receipt's journal undoes or
// settles.
// Runs against the local database (SUPABASE_DB_URL); skipped without one.
import {
  getForceDeleteDocument,
  postPurchaseInvoice,
  reverseDocumentByJournal
} from "~/modules/invoicing/invoicing.service";
import { resolveForceDeleteReversalAccounting } from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { type Company, seed, USER, unwrap } from "../fixtures/company";
import {
  outsideProcessingOrder,
  postReceiptOf,
  receive,
  wipAccount
} from "../fixtures/outside-processing";
import { operationContext } from "../fixtures/supabase";
import { expect, test } from "../test";

/** The balance of one of the fixture's accounts, from the ledger. */
async function balanceOf(
  company: Company,
  account: Parameters<Company["account"]>[0]
) {
  const row = await company.db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("balance"))
    .where("companyId", "=", company.companyId)
    .where("accountId", "=", company.account(account))
    .executeTakeFirstOrThrow();
  return row.balance ?? 0;
}

test("voiding an outside processing receipt takes its cost out of WIP and GR/IR", async ({
  company
}) => {
  // Our own operation follows, so the receipt does not complete the job.
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  const receiptId = await receive(company, order.purchaseOrderId, 10);
  expect(await wipAccount(company)).toBe(50);
  expect(await balanceOf(company, "grni")).toBe(50);

  await postReceiptOf(company, receiptId, "void");

  expect(await wipAccount(company)).toBe(0);
  expect(await balanceOf(company, "grni")).toBe(0);
});

test("a force delete of an outside processing receipt takes its cost out of WIP and GR/IR", async ({
  company,
  db
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  const receiptId = await receive(company, order.purchaseOrderId, 10);

  const document = await getForceDeleteDocument(db, {
    companyId: company.companyId,
    documentType: "receipt",
    documentId: receiptId
  });
  const reversal = await resolveForceDeleteReversalAccounting(db, {
    companyId: company.companyId,
    userId: USER
  });
  await reverseDocumentByJournal(db, {
    companyId: company.companyId,
    userId: USER,
    document: document!,
    reversal
  });

  expect(await wipAccount(company)).toBe(0);
  expect(await balanceOf(company, "grni")).toBe(0);
});

// The funds gate reads the order through PostgREST.
test("the supplier's invoice for an outside processing receipt clears GR/IR", async ({
  client,
  company
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  await receive(company, order.purchaseOrderId, 10);

  const invoiceId = `${company.prefix}-outside-invoice`;
  await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-OUTSIDE",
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
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: company.assemblyId,
        locationId: company.locationId,
        quantity: 10,
        supplierUnitPrice: 5,
        exchangeRate: 1,
        conversionFactor: 1,
        purchaseOrderId: order.purchaseOrderId,
        purchaseOrderLineId: order.lineIds[0],
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  unwrap(
    await invokePosting(
      operationContext(company, client, USER),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );

  expect(await balanceOf(company, "grni")).toBe(0);
  expect(await balanceOf(company, "payables")).toBe(50);
  // The invoice is at the receipt's price: the job's cost is unchanged.
  expect(await wipAccount(company)).toBe(50);
});
