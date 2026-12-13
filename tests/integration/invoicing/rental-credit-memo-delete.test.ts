// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Deleting a Draft rental credit memo returns the billing period it credits to
// Pending, so the next invoice run credits it again. The two writes are one:
// a period that cannot be released keeps the memo.

import { callersOf } from "@tests/helpers/callers";
import { USER, seedBatch } from "@tests/helpers/company";
import { type Db, withRefusedWrites } from "@tests/helpers/database";
import { createRental } from "@tests/helpers/rental";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { deleteDraftMemo } from "~/modules/invoicing/invoicing.server";

/** A rental agreement with a Draft credit memo for its invoiced September period. */
async function creditedRental(db: Db) {
  const rental = await createRental(db);
  const memoId = `${rental.companyId}-memo`;
  await seedBatch(rental, async (trx) => {
    await trx
      .insertInto("memo")
      .values({
        id: memoId,
        memoId: "CM-1",
        customerId: rental.customerId,
        direction: "Credit",
        memoDate: "2026-10-05",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 300,
        rentalAgreementId: rental.agreementId,
        companyId: rental.companyId,
        createdBy: USER
      })
      .execute();
    // The early-return adjustment the memo bills.
    await trx
      .insertInto("rentalBillingPeriod")
      .values({
        rentalAgreementLineId: rental.lineIds[0]!,
        periodStart: "2026-09-01",
        periodEnd: "2026-09-30",
        days: 30,
        amount: -300,
        isAdjustment: true,
        dueOn: "2026-09-01",
        status: "Invoiced",
        memoId,
        companyId: rental.companyId,
        createdBy: USER
      })
      .execute();
  });
  const { companyGroupId } = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", rental.companyId)
    .executeTakeFirstOrThrow();
  const as = callersOf(
    { companyId: rental.companyId, groupId: companyGroupId!, db },
    getTestServiceRoleClient()
  );
  return { ...rental, memoId, ctx: as.employee({ invoicing: "all" }) };
}

type CreditedRental = Awaited<ReturnType<typeof creditedRental>>;

const memosOf = (f: CreditedRental) =>
  f.db
    .selectFrom("memo")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();

const adjustmentOf = (f: CreditedRental) =>
  f.db
    .selectFrom("rentalBillingPeriod")
    .select(["status", "memoId"])
    .where("rentalAgreementLineId", "=", f.lineIds[0]!)
    .where("isAdjustment", "=", true)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

test("deleting a Draft rental credit memo returns its adjustment to Pending", async ({
  db
}) => {
  const f = await creditedRental(db);

  const result = await deleteDraftMemo(f.ctx, { memoId: f.memoId });

  expect(result).toBeOk({ memoId: f.memoId, party: "customer" });
  expect(await memosOf(f)).toEqual([]);
  expect(await adjustmentOf(f)).toEqual({ status: "Pending", memoId: null });
});

test("a rental credit memo whose period cannot be released is not deleted", async ({
  db
}) => {
  const f = await creditedRental(db);

  const result = await withRefusedWrites(
    f.db,
    "rentalBillingPeriod",
    sql`"memoId" IS NULL`,
    () => deleteDraftMemo(f.ctx, { memoId: f.memoId })
  );

  // The caller is told the delete failed; the cause's text is for the log.
  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to delete memo"
  });
  expect(await memosOf(f)).toEqual([{ id: f.memoId }]);
  expect(await adjustmentOf(f)).toEqual({
    status: "Invoiced",
    memoId: f.memoId
  });
});
