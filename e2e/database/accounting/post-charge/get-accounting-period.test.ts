// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCompanyTimeZone } from "@carbon/database";
import { datetime } from "@carbon/utils/datetime";
import { endOfMonth, parseDate, startOfMonth } from "@internationalized/date";
import { sql } from "kysely";
import {
  getAccountingPeriodForDate,
  getCurrentAccountingPeriod
} from "~/modules/shared/shared.service";
import { createCharge } from "../../../helpers/charge";
import { expect, test } from "../../../helpers/test";

for (const [name, resolve] of [
  ["historical", getAccountingPeriodForDate],
  ["current", getCurrentAccountingPeriod]
] as const) {
  test(`${name} period resolution sees the caller's uncommitted period`, async ({
    db
  }) => {
    const charge = await createCharge(db);
    await db
      .deleteFrom("accountingPeriod")
      .where("companyId", "=", charge.companyId)
      .execute();
    await db.transaction().execute(async (trx) => {
      const period = await trx
        .insertInto("accountingPeriod")
        .values({
          companyId: charge.companyId,
          startDate: "2024-02-01",
          endDate: "2024-02-29",
          fiscalYear: 2024,
          periodNumber: 2,
          status: "Active",
          closeStatus: "Open",
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      expect(await resolve(charge.companyId, trx, "2024-02-29")).toEqual(
        period.id
      );
    });
  });
}

test("period creation uses the fiscal start and leap-month boundary", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", charge.companyId)
    .execute();
  await db
    .insertInto("fiscalYearSettings")
    .values({
      companyId: charge.companyId,
      startMonth: "July",
      updatedBy: "system"
    })
    .onConflict((oc) =>
      oc.column("companyId").doUpdateSet({ startMonth: "July" })
    )
    .execute();
  const id = await getCurrentAccountingPeriod(
    charge.companyId,
    db,
    "2024-02-29"
  );
  const period = await db
    .selectFrom("accountingPeriod")
    .select([
      sql<string>`"startDate"::text`.as("startDate"),
      sql<string>`"endDate"::text`.as("endDate"),
      "fiscalYear",
      "periodNumber",
      "status"
    ])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  expect(period).toEqual({
    startDate: "2024-02-01",
    endDate: "2024-02-29",
    fiscalYear: 2024,
    periodNumber: 8,
    // 2024-02-29 is not today, so the new period is not the Active one.
    status: "Inactive"
  });
});

test("a posting dated in another month leaves the Active period alone", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", charge.companyId)
    .execute();
  const today = datetime
    .today(await getCompanyTimeZone(db, charge.companyId))
    .toString();
  const month = parseDate(today);
  const current = await db
    .insertInto("accountingPeriod")
    .values({
      companyId: charge.companyId,
      startDate: startOfMonth(month).toString(),
      endDate: endOfMonth(month).toString(),
      fiscalYear: month.year,
      periodNumber: month.month,
      status: "Active",
      closeStatus: "Open",
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const backDated = await getCurrentAccountingPeriod(
    charge.companyId,
    db,
    "2024-02-29"
  );

  const statuses = await db
    .selectFrom("accountingPeriod")
    .select(["id", "status"])
    .where("companyId", "=", charge.companyId)
    .execute();
  expect(new Map(statuses.map((p) => [p.id, p.status]))).toEqual(
    new Map([
      [current.id, "Active"],
      [backDated, "Inactive"]
    ])
  );
});

test("concurrent first-period resolution converges to one row", async ({
  connect,
  db
}) => {
  const charge = await createCharge(db);
  const left = await connect();
  const right = await connect();
  await db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", charge.companyId)
    .execute();
  const periods = await Promise.all([
    getAccountingPeriodForDate(charge.companyId, left, "2024-02-29"),
    getAccountingPeriodForDate(charge.companyId, right, "2024-02-29")
  ]);
  expect(periods[0]).toEqual(periods[1]);
  expect(
    (
      await db
        .selectFrom("accountingPeriod")
        .select("id")
        .where("companyId", "=", charge.companyId)
        .execute()
    ).length
  ).toEqual(1);
});
