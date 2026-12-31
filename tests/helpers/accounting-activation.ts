// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The company and documents the accounting enable tests share: a company
// with no cutover, documents it posts before and after the cutover date, and
// the reads the tests assert with.

import type { PostingHandles } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import {
  getCutoverInventory,
  getLegacyDocumentCounts,
  hasLegacyDocuments,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import type { KyselyDatabase } from "@carbon/database/client";
import { OPTIONAL_DEFAULT_ROLES } from "@carbon/database/journal-posting-status";
import { datetime } from "@carbon/utils/datetime";
import { type Kysely, sql } from "kysely";
import { expect } from "vitest";
import {
  postReimbursement,
  activateAccounting,
  type LegacyJournalCounts
} from "~/modules/accounting/accounting.service";
import {
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  postPayment,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";
import {
  insertCompany,
  locationOf,
  newCompany,
  TIME_ZONE,
  unwrap,
  USER,
  seedBatch
} from "./company";
import type { Db } from "./database";
import { handlesOf } from "./handles";
type SourceType = Database["public"]["Enums"]["journalEntrySourceType"];

const ACCOUNTS = {
  filler: "Asset",
  inventory: "Asset",
  "finished-goods": "Asset",
  wip: "Asset",
  receivables: "Asset",
  bank: "Asset",
  grni: "Liability",
  payables: "Liability",
  "employee-payable": "Liability",
  card: "Liability",
  "retained-earnings": "Equity",
  "migration-clearing": "Equity",
  sales: "Revenue",
  "shipping-revenue": "Revenue",
  cogs: "Expense",
  travel: "Expense",
  scrap: "Expense",
  "fixed-assets": "Asset",
  "accumulated-depreciation": "Asset",
  depreciation: "Expense",
  "loss-on-disposal": "Expense",
  "deferred-revenue": "Liability"
} as const;

export type AccountName = keyof typeof ACCOUNTS;

/** A company with no accounting cutover: every account default set except
 *  the scrap account, fiscal year settings, a FIFO stock part, a service
 *  item, a customer and a supplier. */
export async function createUnbookedCompany(db: Db) {
  const company = newCompany<AccountName>();
  const { prefix, companyId, groupId, account } = company;
  const locationId = `${prefix}-location`;
  const partId = `${prefix}-part`;
  const serviceId = `${prefix}-service`;
  const customerId = `${prefix}-customer`;
  const supplierId = `${prefix}-supplier`;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      defaults: {
        ...Object.fromEntries(
          OPTIONAL_DEFAULT_ROLES.map((column) => [column, "filler" as const])
        ),
        otherwise: "filler",
        rawMaterialsAccount: "inventory",
        finishedGoodsAccount: "finished-goods",
        workInProgressAccount: "wip",
        receivablesAccount: "receivables",
        bankCashAccount: "bank",
        bankLocalCurrencyAccount: "bank",
        bankForeignCurrencyAccount: "bank",
        goodsReceivedNotInvoicedAccount: "grni",
        payablesAccount: "payables",
        employeeReimbursementsPayableAccount: "employee-payable",
        retainedEarningsAccount: "retained-earnings",
        salesAccount: "sales",
        salesShippingRevenueAccount: "shipping-revenue",
        costOfGoodsSoldAccount: "cogs",
        migrationClearingAccount: "migration-clearing",
        // Empty: a scrap falls back to the variance account, and the enable
        // refuses until it is set.
        scrapAccount: null
      },
      sequences: { receipt: "RCV-", shipment: "SHP-", journalEntry: "JE-" }
    });
    await trx
      .updateTable("account")
      .set({ accountType: "Bank" })
      .where("companyGroupId", "=", groupId)
      .where("id", "=", account("bank"))
      .execute();
    await trx
      .insertInto("fiscalYearSettings")
      .values({ companyId, startMonth: "January", updatedBy: USER })
      .onConflict((oc) => oc.column("companyId").doNothing())
      .execute();
    await trx
      .insertInto("unitOfMeasure")
      .values({ code: "EA", name: "Each", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("location")
      .values(locationOf(company, locationId))
      .execute();
    await trx
      .insertInto("item")
      .values([
        {
          id: partId,
          readableId: `${prefix}-PART`,
          name: "Bracket",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        },
        {
          id: serviceId,
          readableId: `${prefix}-SVC`,
          name: "Installation",
          type: "Service",
          itemTrackingType: "Non-Inventory",
          companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 10 })
      .where("itemId", "=", partId)
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .insertInto("customer")
      .values({ id: customerId, name: `${prefix} customer`, companyId })
      .execute();
    await trx
      .insertInto("supplier")
      .values({ id: supplierId, name: `${prefix} supplier`, companyId })
      .execute();
  });

  const ctx = { db, companyId, userId: USER, companyGroupId: groupId };
  const today = datetime.today(TIME_ZONE);
  // The first day of the current period: on or before today, and the
  // documents moved to the day before it are in the previous period.
  const cutover = today.set({ day: 1 });

  return {
    db,
    ctx,
    today: today.toString(),
    cutoverDate: cutover.toString(),
    beforeCutover: cutover.subtract({ days: 1 }).toString(),
    prefix,
    companyName: prefix,
    companyId,
    groupId,
    locationId,
    partId,
    serviceId,
    customerId,
    supplierId,
    account
  };
}

/** What the enable's wizard shows before the enable: the legacy documents
 *  per family (`getLegacyDocumentCounts`). Every read also checks that the
 *  wizard's cheap test (`hasLegacyDocuments`) agrees with the counts. */
export async function legacyDocumentCounts(f: UnbookedCompany) {
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const counts = await getLegacyDocumentCounts(f.db, args);
  expect(await hasLegacyDocuments(f.db, args)).toBe(
    Object.values(counts).some((count) => count > 0)
  );
  return counts;
}

/** The enable's counts without the cost rows: one per family the wizard
 *  counts. */
export function journaledFamilies({
  movementCostRows: _,
  ...families
}: LegacyJournalCounts) {
  return families;
}

/** Receives 5 parts at `unitPrice` on a purchase order of its own. */
export async function receiveFiveParts(
  f: UnbookedCompany,
  { id, unitPrice }: { id: string; unitPrice: number }
): Promise<string> {
  const purchaseOrderId = `${f.prefix}-${id}`;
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
        purchaseOrderId: id.toUpperCase(),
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
        purchaseOrderLineType: "Part",
        itemId: f.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );
  return line.id;
}

/** A posted sales invoice with one service line of 100. */
export async function postServiceInvoice(f: UnbookedCompany): Promise<string> {
  const invoiceId = `${f.prefix}-invoice`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-1",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        itemId: f.serviceId,
        quantity: 1,
        unitPrice: 100,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
  return invoiceId;
}

/** The customer pays `amount`, and applies `applied` of it (all of it by
 *  default) to the invoice. The rest stays on account. */
export async function pay(
  f: UnbookedCompany,
  {
    id,
    invoiceId,
    amount,
    applied = amount
  }: { id: string; invoiceId: string; amount: number; applied?: number }
): Promise<string> {
  const paymentId = `${f.prefix}-${id}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: id.toUpperCase(),
        paymentType: "Receipt",
        customerId: f.customerId,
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
        targetSalesInvoiceId: invoiceId,
        sourceAmount: applied,
        appliedAmount: applied,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return paymentId;
}

/** Moves everything the company has posted so far to the day before the
 *  cutover, as if it had been posted then. */
export async function moveBeforeCutover(f: UnbookedCompany) {
  const date = f.beforeCutover;
  await seedBatch(f, async (trx) => {
    for (const table of [
      "journal",
      "itemLedger",
      "costLedger",
      "receipt",
      "salesInvoice",
      "memo"
    ] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: date })
        .where("companyId", "=", f.companyId)
        .execute();
    }
    await trx
      .updateTable("payment")
      .set({ postingDate: date, paymentDate: date })
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .updateTable("invoiceSettlement")
      .set({ appliedDate: date })
      .where("companyId", "=", f.companyId)
      .execute();
    // `reimbursement_draft_guard` refuses to change a Posted row's date.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("reimbursement")
      .set({ postingDate: date, reimbursementDate: date })
      .where("companyId", "=", f.companyId)
      .where("status", "=", "Posted")
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
  });
}

/** What the reimbursement helpers need of a test company. */
type ReimbursementCompany = {
  db: Kysely<KyselyDatabase>;
  ctx: PostingHandles;
  prefix: string;
  companyId: string;
  today: string;
};

/**
 * An employee to reimburse. `employee` and `employeeType` carry sync
 * interceptors that need a real user and a provisioned company, which a
 * journal does not, so the inserts run with triggers off
 * (post-reimbursement-test-fixture.ts does the same).
 */
export async function insertEmployee(f: ReimbursementCompany) {
  const employeeId = `${f.prefix}-employee`;
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({
        id: `${f.prefix}-employee-type`,
        name: "Employee",
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: employeeId,
        companyId: f.companyId,
        employeeTypeId: `${f.prefix}-employee-type`,
        active: true
      })
      .execute();
  });
  return employeeId;
}

/** A reimbursement of `amount` in base currency, coded to one expense
 *  account and posted with `post-reimbursement`. */
export async function postReimbursementOf(
  f: ReimbursementCompany,
  {
    id,
    employeeId,
    amount,
    expenseAccountId
  }: {
    id: string;
    employeeId: string;
    amount: number;
    expenseAccountId: string;
  }
): Promise<string> {
  const reimbursementId = `${f.prefix}-${id}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("reimbursement")
      .values({
        id: reimbursementId,
        reimbursementId: id.toUpperCase(),
        employeeId,
        status: "Draft",
        reimbursementDate: f.today,
        currencyCode: "USD",
        exchangeRate: 1,
        amount,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("reimbursementLine")
      .values({
        reimbursementId,
        accountId: expenseAccountId,
        amount,
        description: "Travel",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-reimbursement",
      { type: "post", reimbursementId },
      postReimbursement
    )
  );
  return reimbursementId;
}

/** Pays the employee `amount` against the reimbursement, posted with
 *  `post-payment`. */
export async function payOutReimbursement(
  f: ReimbursementCompany,
  {
    id,
    employeeId,
    reimbursementId,
    amount,
    bankAccountId
  }: {
    id: string;
    employeeId: string;
    reimbursementId: string;
    amount: number;
    bankAccountId: string;
  }
): Promise<string> {
  const paymentId = `${f.prefix}-${id}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: id.toUpperCase(),
        paymentType: "Disbursement",
        employeeId,
        paymentDate: f.today,
        postingDate: f.today,
        currencyCode: "USD",
        totalAmount: amount,
        exchangeRate: 1,
        bankAccount: bankAccountId,
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetReimbursementId: reimbursementId,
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
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
  return paymentId;
}

/** Ships 5 parts on a sales order, today. */
export async function shipFiveParts(f: UnbookedCompany): Promise<string> {
  const salesOrderId = `${f.prefix}-so`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: f.partId,
        saleQuantity: 5,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  return shipment.id;
}

/** Debit-signed value of a natural-balance-signed line. */
export function debitOf(
  f: UnbookedCompany,
  accountId: string | null,
  amount: number
) {
  const name = (accountId ?? "").slice(f.prefix.length + 1) as AccountName;
  const accountClass = ACCOUNTS[name];
  return accountClass === "Asset" || accountClass === "Expense"
    ? amount
    : -amount;
}

/** The balance of an account over the Posted and Reversed journals. */
export async function glBalance(f: UnbookedCompany, name: AccountName) {
  const row = await f.db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select(sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance"))
    .where("line.companyId", "=", f.companyId)
    .where("line.accountId", "=", f.account(name))
    .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
    .executeTakeFirstOrThrow();
  return Number(row.balance);
}

/**
 * Before the cutover: 5 parts at 8 and 5 at 12 received. After it: 5
 * shipped, then the shipment's "Sale" cost row, its relief of the layer and
 * its journal undone, as main left a shipment with accounting off.
 */
export async function legacyShipmentWithNoCostRow(f: UnbookedCompany) {
  await receiveFiveParts(f, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(f, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(f);
  await shipFiveParts(f);
  await f.db
    .deleteFrom("costLedger")
    .where("companyId", "=", f.companyId)
    .where("itemLedgerType", "=", "Sale")
    .execute();
  await f.db
    .updateTable("costLedger")
    .set({ remainingQuantity: sql`"quantity"` })
    .where("companyId", "=", f.companyId)
    .where("itemLedgerType", "=", "Purchase")
    .execute();
  await deleteJournals(f, ["Sales Shipment"]);
}

/** Enables with the opening stock (10 parts at 10) against GR/IR. */
export async function enableWithStockAtTen(f: UnbookedCompany) {
  await f.db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .execute();
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const [part] = await getCutoverInventory(f.db, args);
  expect(part!.unitCost).toBe(10);
  await saveOpeningTrialBalance(f.db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 100, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 100 }
    ]
  });
  // The wizard counts the documents before the enable journals them.
  const counted = await legacyDocumentCounts(f);
  const result = unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "activate-accounting",
      { ...args, confirmation: f.companyName },
      activateAccounting
    )
  );
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  return result;
}

/** The value of the cost layers still open. */
export async function openLayersValue(f: UnbookedCompany) {
  const row = await f.db
    .selectFrom("costLedger")
    .select(
      sql<number>`coalesce(sum("cost" * "remainingQuantity" / "quantity"), 0)`.as(
        "value"
      )
    )
    .where("companyId", "=", f.companyId)
    .where("remainingQuantity", ">", 0)
    .where("adjustment", "=", false)
    .executeTakeFirstOrThrow();
  return Number(row.value);
}

export function provisionalJournals(f: UnbookedCompany) {
  return f.db
    .selectFrom("journal")
    .select(["description", "sourceType"])
    .where("companyId", "=", f.companyId)
    .where("status", "=", "Provisional")
    .execute();
}

/** A made assembly and a job for one of it: one operation, and two of the
 *  part planned. */
export async function createJob(f: UnbookedCompany) {
  const assemblyId = `${f.prefix}-assembly`;
  const jobId = `${f.prefix}-job`;
  const processId = `${f.prefix}-process`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: assemblyId,
        readableId: `${f.prefix}-ASSY`,
        name: "Assembly",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: "J-1",
        itemId: assemblyId,
        quantity: 1,
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  // The job insert creates its top-level make method.
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const operation = await f.db
    .insertInto("jobOperation")
    .values({
      jobId,
      jobMakeMethodId: makeMethod.id,
      processId,
      description: "Assemble",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: operation.id,
      itemId: f.partId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Bracket",
      quantity: 2,
      estimatedQuantity: 2,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return {
    assemblyId,
    jobId,
    operationId: operation.id,
    materialId: material.id
  };
}

/** Deletes the journals of the given source types, as the reset did: the
 *  documents' journalId first, past the charge's draft guard. */
export async function deleteJournals(
  f: UnbookedCompany,
  sourceTypes: SourceType[]
) {
  await seedBatch(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    for (const table of ["payment", "memo", "charge"] as const) {
      await trx
        .updateTable(table)
        .set({ journalId: null })
        .where("companyId", "=", f.companyId)
        .execute();
    }
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    const journalIds = trx
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("sourceType", "in", sourceTypes);
    const lineIds = trx
      .selectFrom("journalLine")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("journalId", "in", journalIds);
    await trx
      .deleteFrom("taxLedger")
      .where("companyId", "=", f.companyId)
      .where("journalId", "in", journalIds)
      .execute();
    await trx
      .deleteFrom("journalLineDimension")
      .where("companyId", "=", f.companyId)
      .where("journalLineId", "in", lineIds)
      .execute();
    await trx
      .deleteFrom("journalLine")
      .where("companyId", "=", f.companyId)
      .where("journalId", "in", journalIds)
      .execute();
    await trx
      .deleteFrom("journal")
      .where("companyId", "=", f.companyId)
      .where("sourceType", "in", sourceTypes)
      .execute();
  });
}

/**
 * A Released project with one element under its default Unstarted state,
 * charged through `projectWorkInProgressAccount` = the WIP account when it
 * is Contract. A Capitalize project builds `fixedAssetId`.
 */
export async function addReleasedProject(
  f: UnbookedCompany,
  args: {
    costTreatment: "Contract" | "Capitalize";
    fixedAssetId?: string;
    fixedAssetClassId?: string;
  }
) {
  const projectId = `${f.prefix}-project`;
  const elementId = `${projectId}-root`;
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({ projectWorkInProgressAccount: f.account("wip") })
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .insertInto("project")
      .values({
        id: projectId,
        name: "Recost",
        identifier: "P1",
        status: "Released",
        costTreatment: args.costTreatment,
        fixedAssetId: args.fixedAssetId ?? null,
        fixedAssetClassId: args.fixedAssetClassId ?? null,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    const state = await trx
      .insertInto("projectState")
      .values({
        name: "Todo",
        group: "Unstarted",
        color: "#000000",
        sortOrder: 0,
        isDefault: true,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("projectElement")
      .values({
        id: elementId,
        projectId,
        readableId: "P1-1",
        sequence: 1,
        type: "Task",
        name: "Build",
        isBilling: true,
        stateId: state.id,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { projectId, elementId };
}

export type UnbookedCompany = Awaited<ReturnType<typeof createUnbookedCompany>>;
