// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The daily job's lease writes: stamping the reminded dates, and expiring the
// leases that have run their course.

import {
  dueLeaseReminders,
  expireLeases,
  stampLeaseReminders
} from "@packages/jobs/src/invoicing/lease-reminders";
import { type Company, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

/** An Active lease with one Active asset; `rouLeft` is the asset's last
 *  schedule line's closing right-of-use asset. */
async function insertLease(
  company: Company,
  args: {
    key: string;
    endDate: string;
    noticeDate?: string;
    pendingPayment?: boolean;
    rouLeft?: number;
  }
): Promise<string> {
  const { db, companyId, supplierId } = company;
  const id = `${company.prefix}-${args.key}`;
  const lineId = `${id}-line`;
  await db
    .insertInto("lease")
    .values({
      id,
      leaseId: args.key.toUpperCase(),
      name: args.key,
      supplierId,
      status: "Active",
      commencementDate: "2027-01-01",
      endDate: args.endDate,
      noticeDate: args.noticeDate ?? null,
      invoiceFromDate: "2027-01-01",
      discountRate: 6,
      currencyCode: "USD",
      companyId,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("leaseLine")
    .values({
      id: lineId,
      leaseId: id,
      description: args.key,
      paymentAmount: 1000,
      status: "Active",
      lesseeClassification: "Operating",
      companyId,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("leaseScheduleLine")
    .values({
      leaseId: id,
      leaseLineId: lineId,
      periodDate: args.endDate,
      openingLiability: 1000,
      paymentAmount: 1000,
      interestAmount: 0,
      principalAmount: 1000,
      closingLiability: 0,
      leaseCost: 1000,
      rouAmortization: 1000,
      closingRouAsset: args.rouLeft ?? 0,
      companyId,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("leasePayment")
    .values({
      leaseId: id,
      leaseLineId: lineId,
      periodStart: "2027-01-01",
      periodEnd: args.endDate,
      dueDate: "2027-01-01",
      amount: 1000,
      status: args.pendingPayment ? "Pending" : "Skipped",
      companyId,
      createdBy: USER
    })
    .execute();
  return id;
}

async function statusOf({ db, companyId }: Company, id: string) {
  const lease = await db
    .selectFrom("lease")
    .select("status")
    .where("companyId", "=", companyId)
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  const line = await db
    .selectFrom("leaseLine")
    .select("status")
    .where("companyId", "=", companyId)
    .where("leaseId", "=", id)
    .executeTakeFirstOrThrow();
  return [lease.status, line.status];
}

describe("lease writes of the daily job", () => {
  test("stamps the reminded dates, but not a date moved since it was read", async ({
    company
  }) => {
    const { db, companyId } = company;
    const id = await insertLease(company, {
      key: "remind",
      noticeDate: "2027-02-01",
      endDate: "2027-03-31",
      pendingPayment: true
    });
    const reminders = dueLeaseReminders(
      [
        {
          id,
          noticeDate: "2027-02-01",
          endDate: "2027-03-31",
          noticeRemindedFor: null,
          endRemindedFor: null
        }
      ],
      "2027-01-15",
      90
    );
    expect(reminders.map((r) => r.kind)).toEqual(["notice", "end"]);

    // The notice date moves after the job read it: the new date is still
    // to be reminded.
    await db
      .updateTable("lease")
      .set({ noticeDate: "2027-02-15" })
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .execute();
    await stampLeaseReminders(db, companyId, reminders);

    const lease = await db
      .selectFrom("lease")
      .select(["noticeRemindedFor", "endRemindedFor"])
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(lease).toEqual({
      noticeRemindedFor: null,
      endRemindedFor: "2027-03-31"
    });
  });

  test("expires a lease past its end only when nothing is left to bill or amortize", async ({
    company
  }) => {
    const { db, companyId } = company;
    const done = await insertLease(company, {
      key: "done",
      endDate: "2027-06-30"
    });
    // A residue under half a cent is fully amortized.
    const residue = await insertLease(company, {
      key: "residue",
      endDate: "2027-06-30",
      rouLeft: 0.001
    });
    const unbilled = await insertLease(company, {
      key: "unbilled",
      endDate: "2027-06-30",
      pendingPayment: true
    });
    const owned = await insertLease(company, {
      key: "owned",
      endDate: "2027-06-30",
      rouLeft: 4000
    });
    const running = await insertLease(company, {
      key: "running",
      endDate: "2027-07-01"
    });

    expect(await expireLeases(db, companyId, "2027-07-01")).toBe(2);

    expect(await statusOf(company, done)).toEqual(["Expired", "Expired"]);
    expect(await statusOf(company, residue)).toEqual(["Expired", "Expired"]);
    expect(await statusOf(company, unbilled)).toEqual(["Active", "Active"]);
    expect(await statusOf(company, owned)).toEqual(["Active", "Active"]);
    expect(await statusOf(company, running)).toEqual(["Active", "Active"]);
  });
});
