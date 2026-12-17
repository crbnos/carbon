// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { handlesOf } from "@tests/helpers/handles";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@tests/helpers/payment";
import { holdInDraftRun } from "@tests/helpers/run";
import { expect, test } from "@tests/helpers/test";
import { previewRevenueRecognitionRun } from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function deferral(
  f: InvoicedCompany,
  key: string,
  scheduledDate: string,
  amount: number,
  rentalAgreementLineId: string | null = null
) {
  const line = await f.db
    .selectFrom("salesInvoiceLine")
    .select("id")
    .where("invoiceId", "=", f.invoiceId)
    .executeTakeFirstOrThrow();
  const id = `${f.companyId}-${key}`;
  await f.db
    .insertInto("revenueRecognitionSchedule")
    .values({
      id,
      type: "Deferral",
      status: "Planned",
      salesInvoiceLineId: line.id,
      rentalAgreementLineId,
      periodStart: `${scheduledDate.slice(0, 8)}01`,
      periodEnd: scheduledDate,
      scheduledDate,
      amount,
      debitAccountId: f.account("control"),
      creditAccountId: f.account("sales"),
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  return id;
}

async function preview(
  f: InvoicedCompany,
  periodEnd: string,
  type: "Revenue Recognition" | "Lease" = "Revenue Recognition"
) {
  const result = await invokePosting(
    handlesOf({
      db: f.db,
      companyId: f.companyId,
      userId: "system"
    }),
    "preview-revenue-recognition-run",
    { periodEnd, type },
    previewRevenueRecognitionRun
  );
  if (result.error) throw result.error;
  return result.data;
}

async function counts(f: InvoicedCompany) {
  const [schedule, runs] = await Promise.all([
    f.db
      .selectFrom("revenueRecognitionSchedule")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow(),
    f.db
      .selectFrom("revenueRecognitionRun")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ]);
  return { schedule: Number(schedule.n), runs: Number(runs.n) };
}

test("the preview counts what a new run would claim, and leaves nothing behind", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const held = await deferral(company, "aug", "2026-08-31", 100);
  await holdInDraftRun(db, company.companyId, [held]);
  await deferral(company, "sep", "2026-09-30", 50);
  await deferral(company, "oct", "2026-10-31", 70);
  const before = await counts(company);

  // The September row is due and unclaimed; August is held by a run and
  // October is not due yet.
  expect(await preview(company, "2026-09-30")).toEqual({
    count: 1,
    amount: 50
  });
  expect(await counts(company)).toEqual(before);
});

test("the preview of a period with nothing due is empty", async ({ db }) => {
  const company = await createInvoicedCompany(db);
  await deferral(company, "oct", "2026-10-31", 70);
  expect(await preview(company, "2026-09-30")).toEqual({ count: 0, amount: 0 });
});

test("a rental row is previewed by the lease run, never by the revenue run", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await deferral(
    company,
    "rent",
    "2026-09-30",
    40,
    `${company.companyId}-rental-line`
  );
  await deferral(company, "service", "2026-09-30", 60);

  expect(await preview(company, "2026-09-30")).toEqual({
    count: 1,
    amount: 60
  });
  expect(await preview(company, "2026-09-30", "Lease")).toEqual({
    count: 1,
    amount: 40
  });
});
