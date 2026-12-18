// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { insertCompany, seedBatch } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { importPayrollTotals } from "~/modules/shared/shared.service";

const USER = "system";

const record = (overrides: Record<string, string> = {}) => ({
  employeeId: USER,
  periodStart: "2026-03-01",
  periodEnd: "2026-03-15",
  grossWages: "4,200.00",
  hoursPaid: "80",
  ...overrides
});

const emptySummary = () => ({
  inserted: 0,
  updated: 0,
  errors: [] as Array<{ row: number; reason: string }>,
  skipped: [] as Array<{ row: number; reason: string }>
});

test("a re-import of the same period updates the row and does not add a second", async ({
  connect
}) => {
  const db = await connect();
  const prefix = testId();
  const companyId = `${prefix}-company`;
  const groupId = `${prefix}-group`;
  await seedBatch({ db }, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await insertCompany(trx, {
      prefix,
      companyId,
      groupId
    });
    await trx
      .insertInto("employeeType")
      .values({ id: `${prefix}-type`, name: "Employee", companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: USER,
        companyId,
        employeeTypeId: `${prefix}-type`,
        active: true
      })
      .execute();
  });

  const first = emptySummary();
  await importPayrollTotals(db, {
    mappedRecords: [
      record(),
      record({ employeeId: "not-an-employee" }),
      record({ grossWages: "1.00" })
    ],
    companyId,
    userId: USER,
    summary: first
  });
  expect(first.inserted).toBe(1);
  expect(first.updated).toBe(0);
  expect(first.errors).toEqual([
    { row: 1, reason: "The employee was not found in this company" }
  ]);
  expect(first.skipped).toEqual([
    { row: 2, reason: "Repeats the employee and period of row 1" }
  ]);

  const second = emptySummary();
  await importPayrollTotals(db, {
    mappedRecords: [record({ grossWages: "4,350.50", hoursPaid: "82" })],
    companyId,
    userId: USER,
    summary: second
  });
  expect(second.inserted).toBe(0);
  expect(second.updated).toBe(1);

  const rows = await db
    .selectFrom("payrollPeriodTotal")
    .select(["grossWages", "hoursPaid", "importedBy", "updatedBy"])
    .where("companyId", "=", companyId)
    .execute();
  expect(
    rows.map((row) => [
      Number(row.grossWages),
      Number(row.hoursPaid),
      row.importedBy,
      row.updatedBy
    ])
  ).toEqual([[4350.5, 82, USER, USER]]);
});
