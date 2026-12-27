// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Demo data applied over a company wipes its business data first. A row a
// trigger keeps from being deleted must stop it before it writes anything.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  applyDatasetTiers,
  type Ctx,
  DATASETS,
  resolveCompanyTimeZone
} from "@carbon/database/datasets";
import { today } from "@internationalized/date";
import { seedCompanyReferenceData } from "@packages/database/src/datasets/bootstrap";
import { createItem } from "@packages/database/src/datasets/helpers/items";
import {
  insertId,
  insertRow,
  one,
  quote
} from "@packages/database/src/datasets/sql";
import { buildCtx } from "@packages/database/src/datasets/types";
import { expect, test as base } from "@tests/helpers/test";
import { type Kysely, sql } from "kysely";
import type { PoolClient } from "pg";

const USER = "system";
const DATE = "2026-09-11";

type Db = Kysely<KyselyDatabase>;
type Company = Awaited<ReturnType<typeof seedCompanyReferenceData>>;

/** A company with its reference data and no business data, and its wipe. */
const test = base.extend("demo", async ({ transaction: { db, client } }) => {
  const pg = client as unknown as PoolClient;
  await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(db);
  const seedCompany = (companyName: string) =>
    seedCompanyReferenceData(pg, { userId: USER, companyName });
  const company = await seedCompany("Wipe Test");
  const other = await seedCompany("Wipe Test Other");
  const run = async (wipeFirst: boolean, tiers: number[] | null) =>
    applyDatasetTiers(pg, {
      companyId: company.companyId,
      userId: USER,
      dataset: DATASETS.satellite,
      timeZone: await resolveCompanyTimeZone(pg, company.companyId),
      wipeFirst,
      tiers
    });
  /** The dataset helpers' handle on the company, for rows a tier would write. */
  const ctx = async () => {
    const timeZone = await resolveCompanyTimeZone(pg, company.companyId);
    return buildCtx(
      pg,
      company.companyId,
      USER,
      DATASETS.satellite,
      today(timeZone),
      timeZone,
      () => undefined
    );
  };
  return {
    db,
    company,
    other,
    ctx,
    wipe: () => run(true, []),
    apply: () => run(false, null)
  };
});

async function employee(db: Db, companyId: string) {
  const { id } = await db
    .selectFrom("employeeType")
    .select("id")
    .where("companyId", "=", companyId)
    .where("systemType", "=", "Admin")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("employee")
    .values({ id: USER, companyId, employeeTypeId: id, active: true })
    .onConflict((oc) => oc.doNothing())
    .execute();
}

type Status = "Draft" | "Posted" | "Voided";

/** Posts, and then voids, the company's Draft document as its triggers allow:
 *  a document is created Draft and only a Posted one is voided. */
async function advance(
  db: Db,
  table: "reimbursement" | "charge",
  companyId: string,
  status: Status
) {
  if (status === "Draft") return;
  await sql`UPDATE ${sql.table(table)}
    SET "status" = 'Posted', "postingDate" = ${DATE}, "postedAt" = ${DATE},
      "postedBy" = ${USER}
    WHERE "companyId" = ${companyId}`.execute(db);
  if (status === "Posted") return;
  await sql`UPDATE ${sql.table(table)}
    SET "status" = 'Voided', "voidedAt" = ${DATE}, "voidedBy" = ${USER}
    WHERE "companyId" = ${companyId}`.execute(db);
}

async function insertReimbursement(db: Db, companyId: string, status: Status) {
  await employee(db, companyId);
  await db
    .insertInto("reimbursement")
    .values({
      reimbursementId: "REIMB-1",
      employeeId: USER,
      reimbursementDate: DATE,
      currencyCode: "USD",
      amount: 10,
      companyId,
      createdBy: USER
    })
    .execute();
  await advance(db, "reimbursement", companyId, status);
}

async function insertCharge(db: Db, company: Company, status: Status) {
  const account = await db
    .selectFrom("account")
    .select("id")
    .where("companyGroupId", "=", company.companyGroupId)
    .executeTakeFirstOrThrow();
  await db
    .insertInto("charge")
    .values({
      chargeId: "CHG-1",
      cardAccountId: account.id,
      transactionDate: DATE,
      currencyCode: "USD",
      amount: 10,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  await advance(db, "charge", company.companyId, status);
}

const insertCustomer = (
  db: Db,
  companyId: string,
  intercompanyCompanyId: string | null
) =>
  db
    .insertInto("customer")
    .values({ name: "Partner", companyId, intercompanyCompanyId })
    .execute();

const insertSupplier = (
  db: Db,
  companyId: string,
  intercompanyCompanyId: string | null
) =>
  db
    .insertInto("supplier")
    .values({ name: "Partner", companyId, intercompanyCompanyId })
    .execute();

const count = async (
  db: Db,
  table:
    | "reimbursement"
    | "charge"
    | "customer"
    | "supplier"
    | "taxLedger"
    | "paymentRequest"
    | "purchaseInvoice"
    | "payment"
    | "lease"
    | "rentalAgreement"
    | "revenueRecognitionSchedule",
  companyId: string
) => {
  const row = await db
    .selectFrom(table)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  return Number(row.count);
};

for (const status of ["Posted", "Voided"] as const) {
  test(`refuses a company with a ${status} reimbursement`, async ({
    demo: { db, company, wipe }
  }) => {
    await insertReimbursement(db, company.companyId, status);
    await insertCustomer(db, company.companyId, null);
    await expect(wipe()).rejects.toThrow("posted or voided reimbursement");
    expect(await count(db, "customer", company.companyId)).toBe(1);
  });

  test(`refuses a company with a ${status} charge`, async ({
    demo: { db, company, wipe }
  }) => {
    await insertCharge(db, company, status);
    await expect(wipe()).rejects.toThrow("posted or voided charge");
  });
}

for (const [name, insert] of [
  ["customer", insertCustomer],
  ["supplier", insertSupplier]
] as const) {
  test(`refuses a company with an intercompany ${name}`, async ({
    demo: { db, company, other, wipe }
  }) => {
    await insert(db, company.companyId, other.companyId);
    await expect(wipe()).rejects.toThrow("intercompany partners");
    expect(await count(db, name, company.companyId)).toBe(1);
  });
}

test("wipes Draft documents and partners of its own, and nothing of another company", async ({
  demo: { db, company, other, wipe }
}) => {
  for (const c of [company, other]) {
    await insertReimbursement(db, c.companyId, "Draft");
    await insertCharge(db, c, "Draft");
    await insertCustomer(db, c.companyId, null);
  }
  // what a wipe refuses for, in the other company only
  await advance(db, "reimbursement", other.companyId, "Posted");
  await advance(db, "charge", other.companyId, "Posted");
  await insertSupplier(db, other.companyId, company.companyId);

  await wipe();

  const left = async (companyId: string) => ({
    reimbursements: await count(db, "reimbursement", companyId),
    charges: await count(db, "charge", companyId),
    customers: await count(db, "customer", companyId),
    suppliers: await count(db, "supplier", companyId)
  });
  expect(await left(company.companyId)).toEqual({
    reimbursements: 0,
    charges: 0,
    customers: 0,
    suppliers: 0
  });
  expect(await left(other.companyId)).toEqual({
    reimbursements: 1,
    charges: 1,
    customers: 1,
    suppliers: 1
  });
});

// A Paid request's CHECK keeps its paymentId and its FK keeps the payment, so
// the wipe deletes requests before payments.
for (const status of ["Planned", "Paid"] as const) {
  test(`wipes ${status} payment requests with their invoices and payments`, async ({
    demo: { db, company, wipe }
  }) => {
    const { companyId } = company;
    const supplier = await db
      .insertInto("supplier")
      .values({ name: "Wipe supplier", currencyCode: "USD", companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const interaction = await db
      .insertInto("supplierInteraction")
      .values({ supplierId: supplier.id, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const invoice = await db
      .insertInto("purchaseInvoice")
      .values({
        invoiceId: "AP-WIPE",
        supplierId: supplier.id,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    let paymentId: string | null = null;
    if (status === "Paid") {
      const bank = await db
        .selectFrom("account")
        .select("id")
        .where("companyGroupId", "=", company.companyGroupId)
        .where("number", "=", "1010")
        .executeTakeFirstOrThrow();
      const payment = await db
        .insertInto("payment")
        .values({
          paymentId: "PAY-WIPE",
          paymentType: "Disbursement",
          status: "Posted",
          supplierId: supplier.id,
          paymentDate: DATE,
          currencyCode: "USD",
          totalAmount: 100,
          bankAccount: bank.id,
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      paymentId = payment.id;
    }
    await db
      .insertInto("paymentRequest")
      .values({
        purchaseInvoiceId: invoice.id,
        requestNumber: 1,
        status,
        amount: status === "Paid" ? 100 : null,
        dueDate: status === "Paid" ? DATE : null,
        currencyCode: "USD",
        paymentId,
        companyId,
        createdBy: USER
      })
      .execute();

    await wipe();

    expect({
      requests: await count(db, "paymentRequest", companyId),
      invoices: await count(db, "purchaseInvoice", companyId),
      payments: await count(db, "payment", companyId)
    }).toEqual({ requests: 0, invoices: 0, payments: 0 });
  });
}

type OverrideScope = "customer" | "customerType" | "allCustomers";

function seedOverrides(...scopes: OverrideScope[]) {
  return async (ctx: Ctx): Promise<void> => {
    const item = await createItem(ctx, {
      readableId: "PRICE-WIPE-1",
      name: "PRICE-WIPE-1",
      type: "Part"
    });
    for (const [index, scope] of scopes.entries()) {
      const name = `Price Wipe ${index + 1}`;
      const target =
        scope === "customer"
          ? { customerId: await insertId(ctx, "customer", { name }) }
          : scope === "customerType"
            ? { customerTypeId: await insertId(ctx, "customerType", { name }) }
            : {};
      const overrideId = await insertId(ctx, "customerItemPriceOverride", {
        itemId: item.id,
        ...target
      });
      await insertRow(ctx, "customerItemPriceOverrideBreak", {
        customerItemPriceOverrideId: overrideId,
        quantity: 1,
        overridePrice: 10
      });
    }
  };
}

async function twoShifts(ctx: Ctx): Promise<string[]> {
  return [
    await insertId(ctx, "shift", {
      name: "Day",
      startTime: "06:00",
      endTime: "14:00",
      locationId: ctx.locationId
    }),
    await insertId(ctx, "shift", {
      name: "Evening",
      startTime: "14:00",
      endTime: "22:00",
      locationId: ctx.locationId
    })
  ];
}

async function seedTwoShiftAssignments(ctx: Ctx): Promise<void> {
  const workCenterId = await insertId(ctx, "workCenter", {
    name: "Assembly",
    locationId: ctx.locationId
  });
  for (const shiftId of await twoShifts(ctx)) {
    await insertRow(ctx, "peopleAssignment", {
      locationId: ctx.locationId,
      workCenterId,
      employeeId: ctx.userId,
      date: DATE,
      shiftId
    });
  }
}

async function seedTwoShiftAbsences(ctx: Ctx): Promise<void> {
  for (const shiftId of await twoShifts(ctx)) {
    await insertRow(ctx, "peopleAbsence", {
      employeeId: ctx.userId,
      date: DATE,
      shiftId
    });
  }
}

// One scrap of two lots: its rows share the idempotency key.
async function seedScrapOfTwoLots(ctx: Ctx): Promise<void> {
  const item = await createItem(ctx, {
    readableId: "SCRAP-WIPE-1",
    name: "SCRAP-WIPE-1",
    type: "Part",
    trackingType: "Batch"
  });
  const reason = await one<{ id: string }>(
    ctx.client,
    `SELECT id FROM "scrapReason" WHERE "companyId" = $1 ORDER BY id LIMIT 1`,
    [ctx.companyId]
  );
  for (const readableId of ["LOT-1", "LOT-2"]) {
    const trackedEntityId = await insertId(ctx, "trackedEntity", {
      itemId: item.id,
      readableId,
      quantity: 5,
      sourceDocument: "Item",
      sourceDocumentId: item.id
    });
    await insertRow(ctx, "jobMaterialScrap", {
      jobMaterialId: "scrap-wipe-material",
      jobOperationId: "scrap-wipe-operation",
      itemId: item.id,
      trackedEntityId,
      quantity: 1,
      scrapReasonId: reason.id,
      replacement: "Shelf",
      idempotencyKey: "scrap-wipe"
    });
  }
}

// An Ordered requisition's CHECK keeps the order line it was ordered on.
async function seedOrderedRequisition(ctx: Ctx): Promise<void> {
  const item = await createItem(ctx, {
    readableId: "REQ-WIPE-1",
    name: "REQ-WIPE-1",
    type: "Part"
  });
  const supplierId = await insertId(ctx, "supplier", {
    name: "Requisition supplier",
    currencyCode: "USD"
  });
  const supplierInteractionId = await insertId(ctx, "supplierInteraction", {
    supplierId
  });
  const purchaseOrderId = await insertId(ctx, "purchaseOrder", {
    purchaseOrderId: "PO-REQ-WIPE",
    supplierId,
    supplierInteractionId
  });
  const purchaseOrderLineId = await insertId(ctx, "purchaseOrderLine", {
    purchaseOrderId,
    purchaseOrderLineType: "Part",
    itemId: item.id,
    purchaseQuantity: 1
  });
  await insertRow(ctx, "purchaseRequisition", {
    locationId: ctx.locationId,
    itemId: item.id,
    quantity: 1,
    neededBy: DATE,
    status: "Ordered",
    purchaseOrderLineId
  });
}

// A method's change request, revision and draft each name exactly one root.
async function seedMethodHistory(ctx: Ctx): Promise<void> {
  const item = await createItem(ctx, {
    readableId: "METHOD-WIPE-1",
    name: "METHOD-WIPE-1",
    type: "Part",
    replenishment: "Make"
  });
  const makeMethodId = item.makeMethodId;
  if (!makeMethodId) throw new Error("a Make part has a make method");
  const changeRequestId = await insertId(ctx, "methodChangeRequest", {
    itemId: item.id,
    makeMethodId
  });
  await insertRow(ctx, "methodRevision", {
    makeMethodId,
    revision: 1,
    baseRevision: 0,
    source: "Editor",
    message: "Wipe test",
    changes: JSON.stringify([]),
    idempotencyKey: "method-wipe",
    changeRequestId
  });
  await insertRow(ctx, "methodDraft", {
    makeMethodId,
    userId: ctx.userId,
    baseRevision: 1,
    changes: JSON.stringify([])
  });
}

// Each of these CHECKs needs a foreign key the FK-nulling pass would clear,
// so the wipe deletes the rows before that pass.
test.for([
  ["an Ordered requisition", "purchaseRequisition", seedOrderedRequisition],
  ["a method's revisions", "methodRevision", seedMethodHistory],
  ["a method's change requests", "methodChangeRequest", seedMethodHistory],
  ["a method's drafts", "methodDraft", seedMethodHistory]
] as const)("wipes %s", async ([, table, seed], { demo: { ctx, wipe } }) => {
  const handle = await ctx();
  await seed(handle);

  await wipe();

  const left = await one<{ count: number }>(
    handle.client,
    `SELECT count(*)::int AS count FROM ${quote(table)} WHERE "companyId" = $1`,
    [handle.companyId]
  );
  expect(left.count).toBe(0);
});

// Nulling the foreign key gives these rows one index key, so the wipe deletes
// them before its FK-nulling pass.
test.for([
  [
    "two customers' overrides on one item",
    "customerItemPriceOverride",
    seedOverrides("customer", "customer")
  ],
  [
    "a customer's and a customer type's override on one item",
    "customerItemPriceOverride",
    seedOverrides("customer", "customerType")
  ],
  [
    "a customer's and an all-customers override on one item",
    "customerItemPriceOverride",
    seedOverrides("customer", "allCustomers")
  ],
  ["one scrap of two lots", "jobMaterialScrap", seedScrapOfTwoLots],
  [
    "a person's assignments to two shifts on one day",
    "peopleAssignment",
    seedTwoShiftAssignments
  ],
  [
    "a person's absences from two shifts on one day",
    "peopleAbsence",
    seedTwoShiftAbsences
  ]
] as const)("wipes %s", async ([, table, seed], { demo: { ctx, wipe } }) => {
  const handle = await ctx();
  await seed(handle);

  await wipe();

  const left = await one<{ count: number }>(
    handle.client,
    `SELECT count(*)::int AS count FROM ${quote(table)} WHERE "companyId" = $1`,
    [handle.companyId]
  );
  expect(left.count).toBe(0);
});

test("reverses the documents' posted journals and deletes their tax ledger rows", async ({
  demo: { db, company, other, wipe, apply }
}) => {
  // Every tier: tier 9 posts the documents' journals, and this is the suite's
  // one run of a whole dataset.
  await apply();
  const taxRow = async (companyId: string, journalId: string) =>
    db
      .insertInto("taxLedger")
      .values({
        source: "Sales",
        documentType: "Sales Invoice",
        documentId: "document",
        journalId,
        postingDate: DATE,
        companyId,
        createdBy: USER
      })
      .execute();
  const journal = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Sales Invoice")
    .executeTakeFirstOrThrow();
  await taxRow(company.companyId, journal.id);
  await taxRow(other.companyId, journal.id);

  // the GL by account, of the journals of documents
  const balances = async () => {
    const { rows } = await sql<{ amount: number }>`
          SELECT l."accountId", SUM(l."amount") AS "amount"
          FROM "journalLine" l
          JOIN "journal" j ON j."id" = l."journalId"
          WHERE j."companyId" = ${company.companyId}
            AND j."sourceType" IN ('Sales Invoice', 'Purchase Invoice',
              'Payment', 'Purchase Receipt', 'Sales Shipment')
          GROUP BY l."accountId"`.execute(db);
    return rows.map((row) => Number(row.amount)).filter((n) => n !== 0);
  };
  expect(await balances()).not.toEqual([]);

  await wipe();

  expect(await balances()).toEqual([]);
  expect(await count(db, "taxLedger", company.companyId)).toBe(0);
  expect(await count(db, "taxLedger", other.companyId)).toBe(1);
});

type LeaseDocument = {
  documentType: "Lease" | "Rental Agreement";
  documentId: string;
};

/** A Posted journal of two natural-signed legs that name the document. Given
 *  the journal it reverses, it marks that one Reversed, as Reverse Run does. */
async function postJournal(
  db: Db,
  company: Company,
  sourceType: "Lease" | "Lease Run",
  document: LeaseDocument,
  amount: number,
  reversalOfId: string | null = null
) {
  const { companyId, companyGroupId } = company;
  const account = await db
    .selectFrom("account")
    .select("id")
    .where("companyGroupId", "=", companyGroupId)
    .where("isGroup", "=", false)
    .orderBy("number")
    .executeTakeFirstOrThrow();
  const journalEntryId = `JE-WIPE-${sourceType}${reversalOfId ? "-REV" : ""}`;
  const { id } = await db
    .insertInto("journal")
    .values({
      journalEntryId,
      sourceType,
      status: "Posted",
      postingDate: "2026-01-31",
      reversalOfId,
      companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("journalLine")
    .values(
      [1, 2].map((leg) => ({
        journalId: id,
        accountId: account.id,
        amount,
        ...document,
        journalLineReference: `${journalEntryId}-${leg}`,
        companyId
      }))
    )
    .execute();
  if (reversalOfId) {
    await db
      .updateTable("journal")
      .set({ status: "Reversed", reversedById: id })
      .where("id", "=", reversalOfId)
      .where("companyId", "=", companyId)
      .execute();
  }
  return id;
}

/** What the lines naming that kind of document add up to in the GL, which
 *  counts Posted and Reversed journals: they survive the wipe, and a voided
 *  one nets to zero. */
async function ledgerBalance(
  db: Db,
  companyId: string,
  documentType: LeaseDocument["documentType"]
) {
  const { balance } = await db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select((eb) =>
      eb.fn
        .coalesce(eb.fn.sum<string>("journalLine.amount"), eb.lit(0))
        .as("balance")
    )
    .where("journalLine.companyId", "=", companyId)
    .where("journalLine.documentType", "=", documentType)
    .where("journal.status", "in", ["Posted", "Reversed"])
    .executeTakeFirstOrThrow();
  return Number(balance);
}

// A lessee lease's schedule rows name the lease and its schedule line together
// (revenueRecognitionSchedule_lease_pairing_check), and a posted lease run's
// lines restrict deleting them. The lease's journals outlive it.
test("wipes an activated lessee lease with a posted lease run, and voids its journals", async ({
  demo: { db, company, wipe }
}) => {
  const { companyId } = company;
  const periodEnd = "2026-01-31";
  const account = await db
    .selectFrom("account")
    .select("id")
    .where("companyGroupId", "=", company.companyGroupId)
    .where("isGroup", "=", false)
    .orderBy("number")
    .executeTakeFirstOrThrow();
  const supplier = await db
    .insertInto("supplier")
    .values({ name: "Lessor", companyId })
    .returning("id")
    .executeTakeFirstOrThrow();
  const lease = await db
    .insertInto("lease")
    .values({
      leaseId: "LSE-WIPE",
      status: "Active",
      supplierId: supplier.id,
      commencementDate: "2026-01-01",
      invoiceFromDate: "2026-01-01",
      discountRate: 6,
      currencyCode: "USD",
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const document = { documentType: "Lease", documentId: lease.id } as const;
  await postJournal(db, company, "Lease", document, 1000);
  const runJournalId = await postJournal(
    db,
    company,
    "Lease Run",
    document,
    90
  );
  const leaseLine = await db
    .insertInto("leaseLine")
    .values({
      leaseId: lease.id,
      description: "Office space",
      paymentAmount: 100,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const scheduleLine = await db
    .insertInto("leaseScheduleLine")
    .values({
      leaseId: lease.id,
      leaseLineId: leaseLine.id,
      periodDate: periodEnd,
      openingLiability: 1000,
      paymentAmount: 100,
      interestAmount: 5,
      principalAmount: 95,
      closingLiability: 905,
      leaseCost: 100,
      rouAmortization: 90,
      closingRouAsset: 910,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const schedule = await db
    .insertInto("revenueRecognitionSchedule")
    .values({
      type: "Amortization",
      status: "Posted",
      leaseId: lease.id,
      leaseScheduleLineId: scheduleLine.id,
      periodStart: "2026-01-01",
      periodEnd,
      scheduledDate: periodEnd,
      amount: 90,
      debitAccountId: account.id,
      creditAccountId: account.id,
      journalId: runJournalId,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const run = await db
    .insertInto("revenueRecognitionRun")
    .values({
      runId: "LR-WIPE",
      type: "Lease",
      status: "Posted",
      periodEnd,
      journalId: runJournalId,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("revenueRecognitionRunLine")
    .values({
      runId: run.id,
      scheduleId: schedule.id,
      amount: 90,
      companyId,
      createdBy: USER
    })
    .execute();

  await wipe();

  expect({
    leases: await count(db, "lease", companyId),
    schedules: await count(db, "revenueRecognitionSchedule", companyId),
    leaseBalance: await ledgerBalance(db, companyId, "Lease")
  }).toEqual({ leases: 0, schedules: 0, leaseBalance: 0 });
});

// The lessor side posts under the same two sources, but its lines name the
// rental agreement.
async function insertRentalAgreement(
  db: Db,
  companyId: string
): Promise<LeaseDocument> {
  await insertCustomer(db, companyId, null);
  const customer = await db
    .selectFrom("customer")
    .select("id")
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const location = await db
    .selectFrom("location")
    .select("id")
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const { id } = await db
    .insertInto("rentalAgreement")
    .values({
      rentalAgreementId: "RA-WIPE",
      customerId: customer.id,
      locationId: location.id,
      startDate: "2026-01-01",
      currencyCode: "USD",
      discountRate: 6,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { documentType: "Rental Agreement", documentId: id };
}

for (const sourceType of ["Lease", "Lease Run"] as const) {
  test(`voids a rental agreement's ${sourceType} journal`, async ({
    demo: { db, company, wipe }
  }) => {
    const { companyId } = company;
    const agreement = await insertRentalAgreement(db, companyId);
    await postJournal(db, company, sourceType, agreement, 500);
    expect(await ledgerBalance(db, companyId, "Rental Agreement")).toBe(1000);

    await wipe();

    expect({
      agreements: await count(db, "rentalAgreement", companyId),
      balance: await ledgerBalance(db, companyId, "Rental Agreement")
    }).toEqual({ agreements: 0, balance: 0 });
  });
}

test("keeps a reversed lease run's balance at zero", async ({
  demo: { db, company, wipe }
}) => {
  const { companyId } = company;
  const agreement = await insertRentalAgreement(db, companyId);
  const run = await postJournal(db, company, "Lease Run", agreement, 500);
  await postJournal(db, company, "Lease Run", agreement, -500, run);

  await wipe();

  expect(await ledgerBalance(db, companyId, "Rental Agreement")).toBe(0);
});
