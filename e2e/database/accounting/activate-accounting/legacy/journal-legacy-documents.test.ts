// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The repair for a company enabled before the enable wrote the journals of
// legacy documents (spec section 5a). The company enables with nothing to
// journal, then posts after the cutover, and the journals and the shipment's
// "Sale" cost row are taken away again, as an enable that predates step 1a
// left them. `journal-legacy-documents` writes them: Posted, in a period,
// with the shipment costed from the FIFO layers open now.

import type { Database } from "@carbon/database";
import { LEGACY_DOCUMENT_FAMILIES } from "@carbon/database/legacy-documents";
import { formatPeriodLabel } from "@carbon/utils/accounting";
import {
  type UnbookedCompany,
  glBalance,
  journaledFamilies,
  legacyDocumentCounts,
  openLayersValue,
  pay,
  postServiceInvoice,
  provisionalJournals,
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
import {
  postPayment,
  postPurchaseInvoice
} from "~/modules/invoicing/invoicing.service";
import {
  ACCOUNTING_NOT_STARTED,
  invokePosting
} from "~/modules/shared/shared.service";

type SourceType = Database["public"]["Enums"]["journalEntrySourceType"];

const LEGACY_SOURCES: SourceType[] = [
  "Purchase Receipt",
  "Purchase Invoice",
  "Sales Shipment",
  "Sales Invoice"
];

test("writing the missing journals after the enable journals legacy documents and relieves the FIFO layers", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Nothing to repair before accounting is set up.
  const notSetUp = await invokePosting(
    handlesOf(company.ctx),
    "journal-legacy-documents",
    {},
    journalLegacyDocuments
  );
  expect(notSetUp.error?.message).toBe(ACCOUNTING_NOT_STARTED);

  // Enabled with no legacy documents.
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

  // After the cutover: 5 parts received at 8 and invoiced at 9, 5 at 12
  // received, 5 shipped (FIFO: the ones at 9), a sales invoice of 100.
  const purchaseOrderLineId = await receiveFiveParts(company, {
    id: "po-1",
    unitPrice: 8
  });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await postPartsInvoice(company, purchaseOrderLineId);
  await shipFiveParts(company);
  const salesInvoiceId = await postServiceInvoice(company);

  // As an enable that predates step 1a left them.
  await forgetJournalsAndSaleCost(company);
  expect(await glBalance(company, "receivables")).toBeCloseTo(0, 6);
  const counted = await legacyDocumentCounts(company);
  expect(counted).toMatchObject({
    salesInvoices: 1,
    purchaseInvoices: 1,
    purchaseReceipts: 2,
    salesShipments: 1
  });

  // A closed period refuses the whole call, and writes nothing.
  await setPeriodCloseStatus(company, "Closed");
  const refused = await invokePosting(
    handlesOf(company.ctx),
    "journal-legacy-documents",
    {},
    journalLegacyDocuments
  );
  expect(refused.error?.message).toBe(
    `The period ${formatPeriodLabel(company.cutoverDate)} is closed. Reopen it, then write the missing journals.`
  );
  expect(await legacyDocumentCounts(company)).toEqual(counted);
  expect(await provisionalJournals(company)).toEqual([]);

  // So does a Locked one.
  await setPeriodCloseStatus(company, "Locked");
  const locked = await invokePosting(
    handlesOf(company.ctx),
    "journal-legacy-documents",
    {},
    journalLegacyDocuments
  );
  expect(locked.error?.message).toBe(
    `The period ${formatPeriodLabel(company.cutoverDate)} is locked. Unlock it, then write the missing journals.`
  );
  expect(locked.error?.status).toBe(400);
  expect(await legacyDocumentCounts(company)).toEqual(counted);
  expect(await provisionalJournals(company)).toEqual([]);
  await setPeriodCloseStatus(company, "Open");

  const result = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "journal-legacy-documents",
      {},
      journalLegacyDocuments
    )
  );
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  // The shipment's "Sale" row.
  expect(result.legacyJournals.movementCostRows).toBe(1);

  // Posted, each in the period of its date.
  const journals = await db
    .selectFrom("journal")
    .leftJoin("accountingPeriod as period", (join) =>
      join
        .onRef("period.id", "=", "journal.accountingPeriodId")
        .onRef("period.companyId", "=", "journal.companyId")
    )
    .select([
      "journal.sourceType",
      "journal.status",
      sql<string>`"journal"."postingDate"::text`.as("postingDate"),
      sql<string | null>`"period"."startDate"::text`.as("periodStart"),
      sql<string | null>`"period"."endDate"::text`.as("periodEnd")
    ])
    .where("journal.companyId", "=", company.companyId)
    .where("journal.sourceType", "in", LEGACY_SOURCES)
    .execute();
  expect(journals.map((journal) => journal.sourceType).sort()).toEqual([
    "Purchase Invoice",
    "Purchase Receipt",
    "Purchase Receipt",
    "Sales Invoice",
    "Sales Shipment"
  ]);
  for (const journal of journals) {
    expect(journal.status).toBe("Posted");
    expect(journal.periodStart).not.toBeNull();
    expect(journal.periodStart! <= journal.postingDate).toBe(true);
    expect(journal.periodEnd! >= journal.postingDate).toBe(true);
  }
  expect(await provisionalJournals(company)).toEqual([]);

  expect(await glBalance(company, "receivables")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "sales")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "payables")).toBeCloseTo(45, 6);
  // Received 100, of which the invoice cleared the 40 of po-1.
  expect(await glBalance(company, "grni")).toBeCloseTo(60, 6);

  // The shipment relieved the po-1 layer and its invoice write-up: 5 at 9.
  const sale = await db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Sale")
    .executeTakeFirstOrThrow();
  expect([Number(sale.quantity), Number(sale.cost)]).toEqual([-5, -45]);
  expect(await glBalance(company, "cogs")).toBeCloseTo(45, 6);
  const open = await db
    .selectFrom("costLedger")
    .select(["adjustment", "remainingQuantity", "cost", "quantity"])
    .where("companyId", "=", company.companyId)
    .where("remainingQuantity", ">", 0)
    .execute();
  expect(
    open.map((row) => [row.adjustment, Number(row.remainingQuantity)])
  ).toEqual([[false, 5]]);
  expect(await openLayersValue(company)).toBeCloseTo(60, 4);
  expect(await glBalance(company, "inventory")).toBeCloseTo(60, 6);

  // A payment against the sales invoice finds its control line.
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

  // Nothing is left to write.
  expect(await legacyDocumentCounts(company)).toEqual(
    Object.fromEntries(LEGACY_DOCUMENT_FAMILIES.map((family) => [family, 0]))
  );
  const again = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "journal-legacy-documents",
      {},
      journalLegacyDocuments
    )
  );
  expect(again.legacyJournals).toEqual({
    ...Object.fromEntries(
      LEGACY_DOCUMENT_FAMILIES.map((family) => [family, 0])
    ),
    movementCostRows: 0
  });
  expect(await glBalance(company, "inventory")).toBeCloseTo(60, 6);
});

/** Invoices the 5 parts of po-1 at 9. */
async function postPartsInvoice(
  company: UnbookedCompany,
  purchaseOrderLineId: string
): Promise<string> {
  const invoiceId = `${company.prefix}-purchase-invoice`;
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
        invoiceId: "PI-1",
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
      })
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
 * Takes away the journals of the documents posted after the enable, and the
 * shipment's "Sale" cost row with its relief of the layers, past the posted
 * journal's immutability.
 */
async function forgetJournalsAndSaleCost(company: UnbookedCompany) {
  await fixtureDatabase(company.db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const journalIds = trx
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "in", LEGACY_SOURCES);
      const lineIds = trx
        .selectFrom("journalLine")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("journalId", "in", journalIds);
      await trx
        .deleteFrom("journalLineDimension")
        .where("companyId", "=", company.companyId)
        .where("journalLineId", "in", lineIds)
        .execute();
      await trx
        .deleteFrom("journalLine")
        .where("companyId", "=", company.companyId)
        .where("journalId", "in", journalIds)
        .execute();
      await trx
        .deleteFrom("journal")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "in", LEGACY_SOURCES)
        .execute();
      await trx
        .deleteFrom("costLedger")
        .where("companyId", "=", company.companyId)
        .where("itemLedgerType", "=", "Sale")
        .execute();
      // The layers and the invoice's write-up of po-1, as before the shipment.
      await trx
        .updateTable("costLedger")
        .set({ remainingQuantity: sql`"quantity"` })
        .where("companyId", "=", company.companyId)
        .where("quantity", ">", 0)
        .execute();
    });
}

async function setPeriodCloseStatus(
  company: UnbookedCompany,
  status: "Open" | "Locked" | "Closed"
) {
  await company.db
    .updateTable("accountingPeriod")
    .set({
      closeStatus: status,
      closedAt: status === "Closed" ? sql`now()` : null
    })
    .where("companyId", "=", company.companyId)
    .where("startDate", "=", company.cutoverDate)
    .execute();
}
