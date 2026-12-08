// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { handlesOf } from "@tests/helpers/handles";
import { createLease, type Lease } from "@tests/helpers/lease";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postLeaseAction as postLease,
  createLeaseInvoices
} from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function draft(f: Lease, asOf: string) {
  const result = await invokePosting(
    handlesOf(f.ctx),
    "create-lease-invoices",
    { asOf },
    createLeaseInvoices
  );
  expect(result.error).toBeNull();
  return result.data!;
}

async function payments(f: Lease) {
  return f.db
    .selectFrom("leasePayment")
    .select(["id", "status", "purchaseInvoiceLineId"])
    .where("leaseId", "=", f.leaseId)
    .orderBy("dueDate")
    .execute();
}

test("drafts one invoice per due date, once, and never a skipped row", async ({
  db
}) => {
  const lease = await createLease(db);
  expect(
    (
      await invokePosting(
        handlesOf(lease.ctx),
        "post-lease",
        { type: "activate", leaseId: lease.leaseId },
        postLease
      )
    ).error
  ).toBeNull();
  // The first month was paid outside Carbon.
  const [first] = await payments(lease);
  await db
    .updateTable("leasePayment")
    .set({ status: "Skipped" })
    .where("id", "=", first!.id)
    .execute();

  // Arrears: months 2 and 3 are due by the end of March.
  const result = await draft(lease, "2027-03-31");
  expect(result.failures).toEqual([]);
  expect(result.invoices).toHaveLength(2);

  const lines = await db
    .selectFrom("purchaseInvoiceLine")
    .innerJoin(
      "purchaseInvoice",
      "purchaseInvoice.id",
      "purchaseInvoiceLine.invoiceId"
    )
    .select([
      "purchaseInvoice.status",
      "purchaseInvoice.dateIssued",
      "purchaseInvoice.supplierId",
      "purchaseInvoiceLine.id",
      "purchaseInvoiceLine.invoiceLineType",
      "purchaseInvoiceLine.leasePaymentId",
      "purchaseInvoiceLine.supplierUnitPrice",
      "purchaseInvoiceLine.description"
    ])
    .where("purchaseInvoiceLine.companyId", "=", lease.companyId)
    .orderBy("purchaseInvoice.dateIssued")
    .execute();
  expect(lines).toHaveLength(2);
  expect(lines.map((line) => line.dateIssued)).toEqual([
    "2027-02-28",
    "2027-03-31"
  ]);
  for (const line of lines) {
    expect(line.status).toBe("Draft");
    expect(line.supplierId).toBe(lease.supplierId);
    expect(line.invoiceLineType).toBe("Lease");
    expect(Number(line.supplierUnitPrice)).toBe(10000);
  }
  expect(lines[0]!.description).toBe(
    "Forklift FL-12 — 2027-02-01 to 2027-02-28"
  );

  const rows = await payments(lease);
  expect(rows[0]!.status).toBe("Skipped");
  expect(rows.slice(1, 3)).toEqual([
    {
      id: lines[0]!.leasePaymentId,
      status: "Invoiced",
      purchaseInvoiceLineId: lines[0]!.id
    },
    {
      id: lines[1]!.leasePaymentId,
      status: "Invoiced",
      purchaseInvoiceLineId: lines[1]!.id
    }
  ]);
  expect(rows[3]!.status).toBe("Pending");

  // A second run for the same day drafts nothing.
  expect((await draft(lease, "2027-03-31")).invoices).toHaveLength(0);
});

test("a Draft lease is never invoiced", async ({ db }) => {
  const lease = await createLease(db);
  expect((await draft(lease, "2027-03-31")).invoices).toHaveLength(0);
});

test("a lease with two assets drafts one invoice per due date with a line per asset", async ({
  db
}) => {
  const f = await createLease(db, { assets: [{}, { paymentAmount: 5000 }] });
  await invokePosting(
    handlesOf(f.ctx),
    "post-lease",
    { type: "activate", leaseId: f.leaseId },
    postLease
  );
  const result = await draft(f, "2027-01-31");
  expect(result.invoices).toHaveLength(1);

  const lines = await f.db
    .selectFrom("purchaseInvoiceLine")
    .select(["description", "supplierUnitPrice"])
    .where("invoiceId", "=", result.invoices[0]!.invoiceId)
    .orderBy("sortOrder")
    .execute();
  expect(lines).toEqual([
    {
      description: "Forklift FL-12 — 2027-01-01 to 2027-01-31",
      supplierUnitPrice: 10000
    },
    {
      description: "Forklift FL-13 — 2027-01-01 to 2027-01-31",
      supplierUnitPrice: 5000
    }
  ]);
});

test("an open-ended lease's rows roll forward as the invoices are drafted", async ({
  db
}) => {
  const f = await createLease(db, { endDate: null });
  await invokePosting(
    handlesOf(f.ctx),
    "post-lease",
    { type: "activate", leaseId: f.leaseId },
    postLease
  );
  // Set up through 2027-03 (Arrears: the March row is due 2027-03-31).
  expect(await payments(f)).toHaveLength(3);

  const result = await draft(f, "2027-05-10");
  // Due by May 10: January to April.
  expect(result.invoices).toHaveLength(4);
  const rows = await f.db
    .selectFrom("leasePayment")
    .select([
      sql<string>`"periodStart"::text`.as("periodStart"),
      "status",
      "amount"
    ])
    .where("leaseId", "=", f.leaseId)
    .orderBy("periodStart")
    .execute();
  // One period past May: rows through June, whole and unprorated.
  expect(rows.map((row) => row.periodStart)).toEqual([
    "2027-01-01",
    "2027-02-01",
    "2027-03-01",
    "2027-04-01",
    "2027-05-01",
    "2027-06-01"
  ]);
  expect(rows.every((row) => Number(row.amount) === 10000)).toBe(true);
  expect(rows.filter((row) => row.status === "Invoiced")).toHaveLength(4);

  // A second run the same day cuts and drafts nothing.
  expect((await draft(f, "2027-05-10")).invoices).toHaveLength(0);
  expect(await payments(f)).toHaveLength(6);
});

test("a supplier with a tax code taxes each line at the rate of its due date", async ({
  db
}) => {
  const lease = await createLease(db);
  // 10% throughout, plus 5% from March: Jan and Feb at 10%, March at 15%.
  const taxCode = await db
    .insertInto("taxCode")
    .values({
      name: "Lease VAT",
      companyId: lease.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("taxCodeComponent")
    .values([
      {
        taxCodeId: taxCode.id,
        name: "State",
        taxPercent: 0.1,
        sequence: 1,
        companyId: lease.companyId,
        createdBy: "system"
      },
      {
        taxCodeId: taxCode.id,
        name: "City",
        taxPercent: 0.05,
        sequence: 2,
        effectiveDate: "2027-03-01",
        companyId: lease.companyId,
        createdBy: "system"
      }
    ])
    .execute();
  await db
    .insertInto("supplierTax")
    .values({
      supplierId: lease.supplierId,
      companyId: lease.companyId,
      taxCodeId: taxCode.id
    })
    .onConflict((oc) =>
      oc.column("supplierId").doUpdateSet({ taxCodeId: taxCode.id })
    )
    .execute();

  expect(
    (
      await invokePosting(
        handlesOf(lease.ctx),
        "post-lease",
        { type: "activate", leaseId: lease.leaseId },
        postLease
      )
    ).error
  ).toBeNull();
  const result = await draft(lease, "2027-03-31");
  expect(result.failures).toEqual([]);
  expect(result.invoices).toHaveLength(3);

  const lines = await db
    .selectFrom("purchaseInvoiceLine")
    .innerJoin(
      "purchaseInvoice",
      "purchaseInvoice.id",
      "purchaseInvoiceLine.invoiceId"
    )
    .select([
      "purchaseInvoice.dateIssued",
      "purchaseInvoice.totalTax",
      "purchaseInvoice.totalAmount",
      "purchaseInvoiceLine.taxCodeId",
      "purchaseInvoiceLine.taxPercent",
      "purchaseInvoiceLine.supplierTaxAmount"
    ])
    .where("purchaseInvoiceLine.companyId", "=", lease.companyId)
    .orderBy("purchaseInvoice.dateIssued")
    .execute();
  expect(
    lines.map((line) => ({
      dateIssued: line.dateIssued,
      taxCodeId: line.taxCodeId,
      taxPercent: Number(line.taxPercent),
      supplierTaxAmount: Number(line.supplierTaxAmount),
      totalTax: Number(line.totalTax),
      totalAmount: Number(line.totalAmount)
    }))
  ).toEqual([
    {
      dateIssued: "2027-01-31",
      taxCodeId: taxCode.id,
      taxPercent: 0.1,
      supplierTaxAmount: 1000,
      totalTax: 1000,
      totalAmount: 11000
    },
    {
      dateIssued: "2027-02-28",
      taxCodeId: taxCode.id,
      taxPercent: 0.1,
      supplierTaxAmount: 1000,
      totalTax: 1000,
      totalAmount: 11000
    },
    {
      dateIssued: "2027-03-31",
      taxCodeId: taxCode.id,
      taxPercent: 0.15,
      supplierTaxAmount: 1500,
      totalTax: 1500,
      totalAmount: 11500
    }
  ]);
});

test("a Reverse Charge supplier code drafts no supplier tax: posting self-assesses it", async ({
  db
}) => {
  const lease = await createLease(db);
  // US use tax: the lessor charges none, the company accrues 8.25%.
  const taxCode = await db
    .insertInto("taxCode")
    .values({
      name: "Use Tax 8.25%",
      calculationType: "Reverse Charge",
      companyId: lease.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("taxCodeComponent")
    .values({
      taxCodeId: taxCode.id,
      name: "Use Tax",
      taxPercent: 0.0825,
      sequence: 1,
      companyId: lease.companyId,
      createdBy: "system"
    })
    .execute();
  await db
    .insertInto("supplierTax")
    .values({
      supplierId: lease.supplierId,
      companyId: lease.companyId,
      taxCodeId: taxCode.id
    })
    .onConflict((oc) =>
      oc.column("supplierId").doUpdateSet({ taxCodeId: taxCode.id })
    )
    .execute();

  expect(
    (
      await invokePosting(
        handlesOf(lease.ctx),
        "post-lease",
        { type: "activate", leaseId: lease.leaseId },
        postLease
      )
    ).error
  ).toBeNull();
  const result = await draft(lease, "2027-01-31");
  expect(result.failures).toEqual([]);
  expect(result.invoices).toHaveLength(1);

  const line = await db
    .selectFrom("purchaseInvoiceLine")
    .innerJoin(
      "purchaseInvoice",
      "purchaseInvoice.id",
      "purchaseInvoiceLine.invoiceId"
    )
    .select([
      "purchaseInvoice.totalTax",
      "purchaseInvoice.totalAmount",
      "purchaseInvoiceLine.taxCodeId",
      "purchaseInvoiceLine.taxPercent",
      "purchaseInvoiceLine.supplierTaxAmount"
    ])
    .where("purchaseInvoiceLine.companyId", "=", lease.companyId)
    .executeTakeFirstOrThrow();
  expect({
    taxCodeId: line.taxCodeId,
    taxPercent: Number(line.taxPercent),
    supplierTaxAmount: Number(line.supplierTaxAmount),
    totalTax: Number(line.totalTax),
    totalAmount: Number(line.totalAmount)
  }).toEqual({
    taxCodeId: taxCode.id,
    taxPercent: 0,
    supplierTaxAmount: 0,
    totalTax: 0,
    totalAmount: 10000
  });
});
