// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Draft lease's terms and assets are saved together with the payment rows
// cut from them, in one transaction.

import { sql } from "kysely";
import {
  leaseOpeningAsOf,
  regenerateLeasePayments,
  saveDraftLeaseLine,
  updateDraftLease
} from "~/modules/purchasing/purchasing.service";
import { type Lease, createLease } from "../../../helpers/lease";
import { expect, test } from "../../../helpers/test";

/** The terms the fixture's lease was created with, as the validator gives
 *  them. */
const TERMS = {
  supplierId: "",
  commencementDate: "2027-01-01",
  endDate: "2029-12-31",
  invoiceFromDate: "2027-01-01",
  paymentFrequency: "Monthly" as const,
  paymentTiming: "Arrears" as const,
  annualEscalationPercent: 0,
  discountRate: 6,
  currencyCode: "USD"
};

async function rows(f: Lease, leaseLineId?: string) {
  let query = f.db
    .selectFrom("leasePayment")
    .select([
      "id",
      "leaseLineId",
      "amount",
      "status",
      sql<string>`"dueDate"::text`.as("dueDate")
    ])
    .where("leaseId", "=", f.leaseId);
  if (leaseLineId) query = query.where("leaseLineId", "=", leaseLineId);
  return query.orderBy("dueDate").execute();
}

test("moving the commencement saves it and cuts the rows again, invoicing with it", async ({
  db
}) => {
  const f = await createLease(db);
  const { paymentsCut } = await updateDraftLease(f.db, {
    leaseId: f.leaseId,
    companyId: f.companyId,
    userId: "system",
    terms: {
      ...TERMS,
      supplierId: f.supplierId,
      commencementDate: "2027-03-01",
      endDate: "2030-02-28"
    }
  });
  expect(paymentsCut).toBe(true);

  const lease = await f.db
    .selectFrom("lease")
    .select([
      sql<string>`"commencementDate"::text`.as("commencementDate"),
      sql<string>`"invoiceFromDate"::text`.as("invoiceFromDate")
    ])
    .where("id", "=", f.leaseId)
    .executeTakeFirstOrThrow();
  expect(lease).toEqual({
    commencementDate: "2027-03-01",
    invoiceFromDate: "2027-03-01"
  });
  const cut = await rows(f);
  expect(cut).toHaveLength(36);
  expect(cut[0]!.dueDate).toBe("2027-03-31");
  expect(cut.every((row) => row.status === "Pending")).toBe(true);
});

test("a change to a term the rows are not cut from keeps the edited rows", async ({
  db
}) => {
  const lease = await createLease(db);
  const [first] = await rows(lease);
  await db
    .updateTable("leasePayment")
    .set({ amount: 0.01 })
    .where("id", "=", first!.id)
    .execute();

  const { paymentsCut } = await updateDraftLease(db, {
    leaseId: lease.leaseId,
    companyId: lease.companyId,
    userId: "system",
    terms: { ...TERMS, supplierId: lease.supplierId, name: "Renamed" }
  });
  expect(paymentsCut).toBe(false);
  expect((await rows(lease))[0]!.amount).toBe(0.01);
});

test("a lease that is no longer a Draft is refused, and nothing is written", async ({
  db
}) => {
  const lease = await createLease(db);
  await db
    .updateTable("lease")
    .set({ status: "Active" })
    .where("id", "=", lease.leaseId)
    .execute();
  await expect(
    updateDraftLease(db, {
      leaseId: lease.leaseId,
      companyId: lease.companyId,
      userId: "system",
      terms: {
        ...TERMS,
        supplierId: lease.supplierId,
        commencementDate: "2027-03-01"
      }
    })
  ).rejects.toThrow(/only while the lease is Draft/);
  await expect(
    saveDraftLeaseLine(db, {
      leaseId: lease.leaseId,
      companyId: lease.companyId,
      userId: "system",
      line: {
        description: "Forklift FL-99",
        paymentAmount: 500,
        ownershipTransfers: false,
        specializedAsset: false,
        purchaseOptionReasonablyCertain: false
      }
    })
  ).rejects.toThrow(/only while the lease is Draft/);
  expect(
    (
      await db
        .selectFrom("lease")
        .select(sql<string>`"commencementDate"::text`.as("commencementDate"))
        .where("id", "=", lease.leaseId)
        .executeTakeFirstOrThrow()
    ).commencementDate
  ).toBe("2027-01-01");
});

test("an asset is added with its rows; when they cannot be cut, the asset is not added", async ({
  db
}) => {
  const lease = await createLease(db);
  const added = await saveDraftLeaseLine(db, {
    leaseId: lease.leaseId,
    companyId: lease.companyId,
    userId: "system",
    line: {
      description: "Forklift FL-13",
      paymentAmount: 500,
      ownershipTransfers: false,
      specializedAsset: false,
      purchaseOptionReasonablyCertain: false
    }
  });
  expect(added.paymentsCut).toBe(true);
  const cut = await rows(lease, added.id);
  expect(cut).toHaveLength(36);
  expect(cut.every((row) => row.amount === 500)).toBe(true);

  // A currency the company has not set up: the rows cannot be cut.
  await db
    .updateTable("lease")
    .set({ currencyCode: "XTS" })
    .where("id", "=", lease.leaseId)
    .execute();
  await expect(
    saveDraftLeaseLine(db, {
      leaseId: lease.leaseId,
      companyId: lease.companyId,
      userId: "system",
      line: {
        description: "Forklift FL-14",
        paymentAmount: 500,
        ownershipTransfers: false,
        specializedAsset: false,
        purchaseOptionReasonablyCertain: false
      }
    })
  ).rejects.toThrow(/XTS/);
  const descriptions = await db
    .selectFrom("leaseLine")
    .select("description")
    .where("leaseId", "=", lease.leaseId)
    .execute();
  expect(descriptions.map((line) => line.description)).not.toContain(
    "Forklift FL-14"
  );
});

test("an asset's payment cuts its rows again; its description does not", async ({
  db
}) => {
  const lease = await createLease(db);
  const leaseLineId = lease.lineIds[0]!;
  const asset = {
    description: "Forklift FL-12",
    paymentAmount: 10000,
    ownershipTransfers: false,
    specializedAsset: false,
    purchaseOptionReasonablyCertain: false
  };
  const renamed = await saveDraftLeaseLine(db, {
    leaseId: lease.leaseId,
    leaseLineId,
    companyId: lease.companyId,
    userId: "system",
    line: { ...asset, description: "Forklift FL-12B" }
  });
  expect(renamed.paymentsCut).toBe(false);

  const repriced = await saveDraftLeaseLine(db, {
    leaseId: lease.leaseId,
    leaseLineId,
    companyId: lease.companyId,
    userId: "system",
    line: { ...asset, paymentAmount: 12000 }
  });
  expect(repriced.paymentsCut).toBe(true);
  const cut = await rows(lease, leaseLineId);
  expect(cut).toHaveLength(36);
  expect(cut.every((row) => row.amount === 12000)).toBe(true);
});

test("a lease with no asset has no rows to cut", async ({ db }) => {
  const lease = await createLease(db);
  await db
    .deleteFrom("leaseLine")
    .where("leaseId", "=", lease.leaseId)
    .execute();
  expect(
    await regenerateLeasePayments(db, {
      leaseId: lease.leaseId,
      companyId: lease.companyId,
      userId: "system"
    })
  ).toEqual({ count: 0 });
});

test("an opening balance opens on the cutover, or the first open period after a locked one", async ({
  db
}) => {
  const lease = await createLease(db);
  const asOf = () =>
    leaseOpeningAsOf(db, {
      companyId: lease.companyId,
      cutoverDate: "2026-01-01"
    });
  expect(await asOf()).toBe("2026-01-01");

  await db
    .insertInto("accountingPeriod")
    .values([
      {
        startDate: "2026-01-01",
        endDate: "2026-01-31",
        fiscalYear: 2026,
        periodNumber: 1,
        status: "Inactive",
        closeStatus: "Locked",
        companyId: lease.companyId,
        createdBy: "system"
      },
      {
        startDate: "2026-02-01",
        endDate: "2026-02-28",
        fiscalYear: 2026,
        periodNumber: 2,
        status: "Inactive",
        closeStatus: "Open",
        companyId: lease.companyId,
        createdBy: "system"
      }
    ])
    .execute();
  expect(await asOf()).toBe("2026-02-01");
});
