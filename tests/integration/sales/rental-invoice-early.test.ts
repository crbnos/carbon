// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Invoicing a rental agreement's next periods early, against the live
// database: the preview, the period caps, the charges-only invoice, the
// automation hold, and deleting an early invoice.

import { createServiceContext } from "@carbon/api/service-fn.server";
import type { ExpandedClaims } from "@carbon/database/access";
import {
  RENTAL_HOLD_CHARGES,
  RENTAL_HOLD_EARLY_INVOICE,
  RENTAL_HOLD_UNSCHEDULED
} from "@carbon/utils/rental-invoice-plan";
import { findInvoicesToAutomate } from "@packages/jobs/src/invoicing/automate-invoice";
import { seedBatch } from "@tests/helpers/company";
import { createRental } from "@tests/helpers/rental";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { salesInvoiceState } from "~/modules/invoicing/invoicing.utils";
import * as sales from "~/modules/sales/sales.server";
import {
  createRentalInvoices,
  deleteSalesInvoiceReleasingRentals,
  draftEarlyRentalInvoice,
  previewEarlyRentalInvoice,
  RentalEarlyInvoiceRefusal
} from "~/modules/sales/sales.service";
import { invokePosting } from "~/modules/shared/shared.service";

type RentalFixture = Awaited<ReturnType<typeof createRental>>;

/** The early invoice arguments for the fixture's agreement on 2026-10-05. */
function earlyArgs(
  f: RentalFixture,
  periods: number,
  fromPeriodStart?: string | null
) {
  return {
    companyId: f.companyId,
    userId: "system",
    today: "2026-10-05",
    rentalAgreementId: f.agreementId,
    periods,
    fromPeriodStart,
    canDraftCreditMemo: true
  };
}

/** An early invoice of the fixture's agreement on 2026-10-05. Without a
 *  `fromPeriodStart` it sends the preview's first period, as the dialog does. */
async function earlyInvoice(
  f: RentalFixture,
  periods: number,
  fromPeriodStart?: string | null
) {
  const from =
    fromPeriodStart !== undefined || periods === 0
      ? fromPeriodStart
      : (await previewEarlyRentalInvoice(f.db, earlyArgs(f, periods)))
          .firstPeriodStart;
  return draftEarlyRentalInvoice(f.db, earlyArgs(f, periods, from));
}

/** Every billing period, invoice and charge of the fixture's company, so a
 *  refused call can be shown to have written nothing. */
async function writtenRows(f: RentalFixture) {
  const periods = await f.db
    .selectFrom("rentalBillingPeriod")
    .select(["id", "status", "salesInvoiceLineId"])
    .where("companyId", "=", f.companyId)
    .orderBy("id")
    .execute();
  const invoices = await f.db
    .selectFrom("salesInvoice")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();
  const memos = await f.db
    .selectFrom("memo")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();
  return { periods, invoices, memos };
}

/** The period starts an invoice's Rent lines bill, in order. */
async function rentStarts(f: RentalFixture, invoiceId: string) {
  const rows = await f.db
    .selectFrom("salesInvoiceLine as sil")
    .innerJoin("rentalBillingPeriod as p", (join) =>
      join
        .onRef("p.id", "=", "sil.rentalBillingPeriodId")
        .onRef("p.companyId", "=", "sil.companyId")
    )
    .select(sql<string>`p."periodStart"::text`.as("periodStart"))
    .where("sil.companyId", "=", f.companyId)
    .where("sil.invoiceId", "=", invoiceId)
    .where("sil.rentalLineType", "=", "Rent")
    .orderBy("p.periodStart")
    .execute();
  return rows.map((row) => row.periodStart);
}

/** Each period of the first unit by start: its status, and whether it is
 *  stamped with an invoice line. */
async function periodStates(f: RentalFixture) {
  const rows = await f.db
    .selectFrom("rentalBillingPeriod")
    .select([
      sql<string>`"periodStart"::text`.as("periodStart"),
      "status",
      "salesInvoiceLineId"
    ])
    .where("companyId", "=", f.companyId)
    .where("rentalAgreementLineId", "=", f.lineIds[0]!)
    .where("isAdjustment", "=", false)
    .orderBy("periodStart")
    .execute();
  return Object.fromEntries(
    rows.map((row) => [
      row.periodStart,
      `${row.status}${row.salesInvoiceLineId ? " (stamped)" : ""}`
    ])
  );
}

test("an early invoice of a fixed term bills the next periods on one Draft, and the daily run bills only the rest", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  const drafted = await earlyInvoice(f, 2);
  expect(drafted.invoiceId).not.toBeNull();
  expect(await rentStarts(f, drafted.invoiceId!)).toEqual([
    "2026-10-01",
    "2026-11-01"
  ]);
  expect(await periodStates(f)).toEqual({
    "2026-09-01": "Invoiced",
    "2026-10-01": "Invoiced (stamped)",
    "2026-11-01": "Invoiced (stamped)",
    "2026-12-01": "Pending"
  });

  const daily = await invokePosting(
    f.ctx,
    "create-rental-invoices",
    { asOf: "2026-12-05" },
    createRentalInvoices
  );
  expect(daily.error).toBeNull();
  expect(daily.data!.invoices).toHaveLength(1);
  expect(await rentStarts(f, daily.data!.invoices[0]!.invoiceId)).toEqual([
    "2026-12-01"
  ]);
});

test("a preview of an early invoice drafts nothing and counts the periods left", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  const preview = await previewEarlyRentalInvoice(f.db, earlyArgs(f, 1));
  expect(preview.firstPeriodStart).toBe("2026-10-01");
  expect(preview.remainingPeriods).toBe(3);
  expect(preview.lines).toHaveLength(1);
  expect(await periodStates(f)).toEqual({
    "2026-09-01": "Invoiced",
    "2026-10-01": "Pending",
    "2026-11-01": "Pending",
    "2026-12-01": "Pending"
  });
});

test("a retried early invoice with the preview's first period is refused, not billed again", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  const first = await earlyInvoice(f, 1, "2026-10-01");
  expect(await rentStarts(f, first.invoiceId!)).toEqual(["2026-10-01"]);
  await expect(earlyInvoice(f, 1, "2026-10-01")).rejects.toThrow(
    RentalEarlyInvoiceRefusal
  );
  expect(await periodStates(f)).toEqual({
    "2026-09-01": "Invoiced",
    "2026-10-01": "Invoiced (stamped)",
    "2026-11-01": "Pending",
    "2026-12-01": "Pending"
  });
});

// An API or MCP retry that omits the first period would otherwise bill the
// following periods: drafting periods requires it.
test("an early invoice of periods without the first period to bill is refused and writes nothing", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  const before = await writtenRows(f);
  await expect(draftEarlyRentalInvoice(f.db, earlyArgs(f, 1))).rejects.toThrow(
    RentalEarlyInvoiceRefusal
  );
  await expect(
    draftEarlyRentalInvoice(f.db, earlyArgs(f, 1, null))
  ).rejects.toThrow(RentalEarlyInvoiceRefusal);
  expect(await writtenRows(f)).toEqual(before);
});

// A unit treated as a sale bills its lease payments on their due dates (the
// daily run), so an early invoice bills only the operating units.
test("an early invoice bills only the units treated as a rental, never a unit treated as a sale", async ({
  db
}) => {
  const f = await createRental(db, { units: 2, endDate: "2026-12-31" });
  await f.db
    .updateTable("rentalAgreementLine")
    .set({ lessorClassification: "Sale" })
    .where("companyId", "=", f.companyId)
    .where("id", "=", f.lineIds[1]!)
    .execute();

  const drafted = await earlyInvoice(f, 2);
  expect(
    drafted.lines.map((line) => [
      line.serviceStartDate,
      line.rentalAgreementLineId
    ])
  ).toEqual([
    ["2026-10-01", f.lineIds[0]],
    ["2026-11-01", f.lineIds[0]]
  ]);
  const salePeriods = await f.db
    .selectFrom("rentalBillingPeriod")
    .select("status")
    .where("companyId", "=", f.companyId)
    .where("rentalAgreementLineId", "=", f.lineIds[1]!)
    .where("periodStart", ">", "2026-09-01")
    .execute();
  expect(salePeriods.map((row) => row.status)).toEqual([
    "Pending",
    "Pending",
    "Pending"
  ]);

  // The sale unit's three Pending periods do not count as left.
  const preview = await previewEarlyRentalInvoice(f.db, earlyArgs(f, 1));
  expect(preview.remainingPeriods).toBe(1);
  expect(preview.firstPeriodStart).toBe("2026-12-01");
  await expect(earlyInvoice(f, 2, "2026-12-01")).rejects.toThrow(
    "Only 1 periods are left to invoice"
  );
});

test("an early invoice bills the next periods of each unit, in period order", async ({
  db
}) => {
  const f = await createRental(db, { units: 2, endDate: "2026-12-31" });
  const drafted = await earlyInvoice(f, 2);
  // The invoice's own line order, not a sorted read back.
  expect(
    drafted.lines.map((line) => [
      line.serviceStartDate,
      line.rentalAgreementLineId
    ])
  ).toEqual([
    ["2026-10-01", f.lineIds[0]],
    ["2026-10-01", f.lineIds[1]],
    ["2026-11-01", f.lineIds[0]],
    ["2026-11-01", f.lineIds[1]]
  ]);
});

test("a unit with fewer periods left adds what it has, and the most left on a unit caps N", async ({
  db
}) => {
  const f = await createRental(db, { units: 2, endDate: "2026-12-31" });
  // The second unit owes only October: its later periods are billed.
  await f.db
    .updateTable("rentalBillingPeriod")
    .set({ status: "Invoiced" })
    .where("companyId", "=", f.companyId)
    .where("rentalAgreementLineId", "=", f.lineIds[1]!)
    .where("periodStart", ">", "2026-10-01")
    .execute();
  const drafted = await earlyInvoice(f, 3);
  expect(drafted.remainingPeriods).toBe(3);
  expect(await rentStarts(f, drafted.invoiceId!)).toEqual([
    "2026-10-01",
    "2026-10-01",
    "2026-11-01",
    "2026-12-01"
  ]);
});

test("an open-ended agreement is never invoiced more than 12 periods ahead, counting earlier early invoices", async ({
  db
}) => {
  const rental = await createRental(db);
  // October is the current period; November to September are 11 ahead.
  await earlyInvoice(rental, 12);
  await expect(earlyInvoice(rental, 2)).rejects.toThrow(
    RentalEarlyInvoiceRefusal
  );
  const twelfth = await earlyInvoice(rental, 1);
  expect(await rentStarts(rental, twelfth.invoiceId!)).toEqual(["2027-10-01"]);
});

test("a due early-return credit is drafted on its own credit memo, alone when nothing else is due", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-11-30" });
  await earlyInvoice(f, 2);
  const credit = await f.db
    .insertInto("rentalBillingPeriod")
    .values({
      rentalAgreementLineId: f.lineIds[0]!,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      days: 10,
      amount: -100,
      isAdjustment: true,
      dueOn: "2026-10-05",
      status: "Pending",
      companyId: f.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const drafted = await earlyInvoice(f, 0);
  expect(drafted.invoiceId).toBeNull();
  expect(drafted.earlyReturnCredit).toBe(100);
  const row = await f.db
    .selectFrom("rentalBillingPeriod")
    .select(["status", "memoId"])
    .where("companyId", "=", f.companyId)
    .where("id", "=", credit.id)
    .executeTakeFirstOrThrow();
  expect(row).toEqual({ status: "Invoiced", memoId: drafted.creditMemoId });
  // The credit lands on a Draft credit memo.
  expect(
    await f.db
      .selectFrom("memo")
      .select(["direction", "status"])
      .where("id", "=", drafted.creditMemoId!)
      .where("companyId", "=", f.companyId)
      .executeTakeFirst()
  ).toEqual({ direction: "Credit", status: "Draft" });
});

test("an open-ended agreement is invoiced at most 12 periods ahead, its missing periods cut first", async ({
  db
}) => {
  const rental = await createRental(db);
  await expect(earlyInvoice(rental, 13)).rejects.toThrow(
    RentalEarlyInvoiceRefusal
  );

  const drafted = await earlyInvoice(rental, 6);
  expect(await rentStarts(rental, drafted.invoiceId!)).toEqual([
    "2026-10-01",
    "2026-11-01",
    "2026-12-01",
    "2027-01-01",
    "2027-02-01",
    "2027-03-01"
  ]);
  expect(drafted.remainingPeriods).toBeNull();
  expect(await periodStates(rental)).toEqual({
    "2026-09-01": "Invoiced",
    "2026-10-01": "Invoiced (stamped)",
    "2026-11-01": "Invoiced (stamped)",
    "2026-12-01": "Invoiced (stamped)",
    "2027-01-01": "Invoiced (stamped)",
    "2027-02-01": "Invoiced (stamped)",
    "2027-03-01": "Invoiced (stamped)"
  });
});

test("a fixed term refuses more periods than it has left", async ({ db }) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  await expect(earlyInvoice(f, 4)).rejects.toThrow(
    "Only 3 periods are left to invoice"
  );
});

// Drafted as "system" (as an MCP or API caller is): who drafted it must not
// decide whether the daily automation posts and emails it.
/** What an early invoice was drafted with: its hold and the day it is posted. */
async function automation(f: RentalFixture, invoiceId: string | null) {
  return f.db
    .selectFrom("salesInvoice")
    .select([
      "status",
      "automationHoldReason",
      sql<string | null>`"automateOn"::text`.as("automateOn")
    ])
    .where("companyId", "=", f.companyId)
    .where("id", "=", invoiceId!)
    .executeTakeFirstOrThrow();
}

// The customer gets an invoice raised ahead on its due date, as any other.
test("an early invoice under a mode that posts is automated on its first period's due date, never before", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Post and Email" });
  // October was due on 2026-10-01: invoiced on 2026-10-05, it is due now.
  const october = await earlyInvoice(f, 1);
  const november = await earlyInvoice(f, 1);
  expect(await automation(f, october.invoiceId)).toEqual({
    status: "Draft",
    automationHoldReason: null,
    automateOn: "2026-10-05"
  });
  expect(await automation(f, november.invoiceId)).toEqual({
    status: "Draft",
    automationHoldReason: null,
    automateOn: "2026-11-01"
  });

  const automated = (today: string) =>
    findInvoicesToAutomate(f.db, f.companyId, today).then((invoices) =>
      invoices.map((invoice) => invoice.invoiceId).sort()
    );
  expect(await automated("2026-10-31")).toEqual([october.invoiceId]);
  expect(await automated("2026-11-01")).toEqual(
    [october.invoiceId!, november.invoiceId!].sort()
  );
});

// A person who picks Draft posts it: the agreement's Invoicing must not post
// and email it on its due date.
test("an early invoice drafted without scheduling, under a mode that posts, is held and never automated", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Post and Email" });
  const preview = await previewEarlyRentalInvoice(f.db, earlyArgs(f, 1));
  const drafted = await draftEarlyRentalInvoice(f.db, {
    ...earlyArgs(f, 1, preview.firstPeriodStart),
    schedule: false
  });

  expect(drafted.postsOn).toBeNull();
  expect(await automation(f, drafted.invoiceId)).toEqual({
    status: "Draft",
    automationHoldReason: RENTAL_HOLD_UNSCHEDULED,
    automateOn: null
  });
  expect(await findInvoicesToAutomate(f.db, f.companyId, "2027-01-01")).toEqual(
    []
  );
});

// Draft Only already leaves it a draft: no hold, so it does not read Needs Review.
test("an early invoice drafted without scheduling under Draft Only carries no hold", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Draft Only" });
  const preview = await previewEarlyRentalInvoice(f.db, earlyArgs(f, 1));
  const drafted = await draftEarlyRentalInvoice(f.db, {
    ...earlyArgs(f, 1, preview.firstPeriodStart),
    schedule: false
  });

  expect((await automation(f, drafted.invoiceId)).automationHoldReason).toBe(
    null
  );
});

/** How the invoice list shows an invoice. The view's "scheduled" and
 *  "needsReview" restate salesInvoiceState in SQL: each read checks they
 *  agree with it. */
async function listed(f: RentalFixture, invoiceId: string) {
  const row = await f.db
    .selectFrom("salesInvoices")
    .select([
      "status",
      "postingDate",
      "automationHoldReason",
      sql<string | null>`"automateOn"::text`.as("automateOn"),
      "agreementInvoiceAutomation",
      "sentAt",
      "sentTo",
      "sendError",
      sql<string | null>`"sendQueuedAt"::text`.as("sendQueuedAt"),
      "sendVia",
      "scheduled",
      "needsReview"
    ])
    .where("companyId", "=", f.companyId)
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  // A draft's state reads no clock.
  const state = salesInvoiceState(row, "2026-10-01T00:00:00Z");
  expect(row.scheduled).toBe(state === "Scheduled");
  expect(row.needsReview).toBe(state === "Needs Review");
  return state;
}

// The invoice reads Scheduled only while the daily run would still post it.
test("an early invoice reads Scheduled while its agreement posts, and Draft once its Invoicing is Draft Only", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Post and Email" });
  const { invoiceId } = await earlyInvoice(f, 1);
  const state = () => listed(f, invoiceId!);
  expect(await state()).toBe("Scheduled");

  await f.db
    .updateTable("rentalAgreement")
    .set({ invoiceAutomation: "Draft Only" })
    .where("id", "=", f.agreementId)
    .where("companyId", "=", f.companyId)
    .execute();

  expect(await state()).toBe("Draft");
  expect(await findInvoicesToAutomate(f.db, f.companyId, "2027-01-01")).toEqual(
    []
  );
});

// A hold a person chose keeps the draft from the daily run, and nothing about
// it needs review; any other hold does.
test("a draft held to post by hand reads Draft, and one held for another reason reads Needs Review", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Post and Email" });
  const preview = await previewEarlyRentalInvoice(f.db, earlyArgs(f, 1));
  const drafted = await draftEarlyRentalInvoice(f.db, {
    ...earlyArgs(f, 1, preview.firstPeriodStart),
    schedule: false
  });
  const invoiceId = drafted.invoiceId!;
  const heldFor = async (reason: string) => {
    await f.db
      .updateTable("salesInvoice")
      .set({ automationHoldReason: reason })
      .where("id", "=", invoiceId)
      .where("companyId", "=", f.companyId)
      .execute();
    return listed(f, invoiceId);
  };

  expect(await listed(f, invoiceId)).toBe("Draft");
  expect(await heldFor(RENTAL_HOLD_EARLY_INVOICE)).toBe("Draft");
  expect(await heldFor(RENTAL_HOLD_CHARGES)).toBe("Needs Review");
});

/** `read` as `userId` through the API's role, so RLS applies; rolled back. */
async function asUser<T>(
  f: RentalFixture,
  userId: string,
  read: (trx: typeof f.db) => Promise<T>
) {
  let result: T | undefined;
  await f.db
    .transaction()
    .execute(async (trx) => {
      await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`.execute(
        trx
      );
      await sql`SET LOCAL ROLE authenticated`.execute(trx);
      result = await read(trx);
      throw new Error("rollback");
    })
    .catch((error: Error) => {
      if (error.message !== "rollback") throw error;
    });
  return result as T;
}

// Reading invoices is enough to see one is Scheduled; the agreement's mode is
// read past the rental rules, so the read answers only to invoice readers.
test("an invoicing-only reader sees an early invoice's agreement mode, and an employee who cannot read invoices gets none", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Post and Email" });
  const { invoiceId } = await earlyInvoice(f, 1);
  const invoicing = crypto.randomUUID();
  const noInvoicing = crypto.randomUUID();
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("user")
      .values([
        { id: invoicing, email: `${invoicing}@example.test` },
        { id: noInvoicing, email: `${noInvoicing}@example.test` }
      ])
      .execute();
    await trx
      .insertInto("userToCompany")
      .values([
        { userId: invoicing, companyId: f.companyId, role: "employee" },
        { userId: noInvoicing, companyId: f.companyId, role: "employee" }
      ])
      .execute();
    await trx
      .insertInto("permission")
      .values({
        companyId: f.companyId,
        userId: invoicing,
        module: "Invoicing",
        level: "View",
        createdBy: "system"
      })
      .execute();
  });

  expect(
    await asUser(f, invoicing, (trx) =>
      trx
        .selectFrom("salesInvoices")
        .select("agreementInvoiceAutomation")
        .where("companyId", "=", f.companyId)
        .where("id", "=", invoiceId!)
        .executeTakeFirst()
    )
  ).toEqual({ agreementInvoiceAutomation: "Post and Email" });
  expect(
    await asUser(f, noInvoicing, (trx) =>
      sql<{
        mode: string | null;
      }>`SELECT sales_invoice_agreement_automation(${invoiceId}, ${f.companyId}) AS mode`
        .execute(trx)
        .then((r) => r.rows[0])
    )
  ).toEqual({ mode: null });
});

// The day is kept whatever the mode, so a later switch to a mode that posts
// takes an early invoice on its day: never at once, as the run's own fresh
// drafts are, though an API caller's draft is `system`'s too.
test("an early invoice under Draft Only stays a draft, and after a switch to a mode that posts is automated on its day, never before", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Draft Only" });
  await earlyInvoice(f, 1);
  const november = await earlyInvoice(f, 1);
  expect(await automation(f, november.invoiceId)).toEqual({
    status: "Draft",
    automationHoldReason: null,
    automateOn: "2026-11-01"
  });
  const automated = (today: string) =>
    findInvoicesToAutomate(f.db, f.companyId, today).then((invoices) =>
      invoices.map((invoice) => invoice.invoiceId)
    );
  expect(await automated("2027-01-01")).toEqual([]);

  await f.db
    .updateTable("rentalAgreement")
    .set({ invoiceAutomation: "Post and Email" })
    .where("id", "=", f.agreementId)
    .where("companyId", "=", f.companyId)
    .execute();

  expect(await automated("2026-10-31")).not.toContain(november.invoiceId);
  expect(await automated("2026-11-01")).toContain(november.invoiceId);
});

test("an early invoice with a charge billed separately is held, as the daily run holds that charge", async ({
  db
}) => {
  const f = await createRental(db, { invoiceAutomation: "Post and Email" });
  await f.db
    .insertInto("rentalAgreementCharge")
    .values({
      rentalAgreementLineId: f.lineIds[0]!,
      description: "Damage",
      chargeDate: "2026-10-04",
      amount: 80,
      invoiceSeparately: true,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  const drafted = await earlyInvoice(f, 1);
  expect(await automation(f, drafted.invoiceId)).toEqual({
    status: "Draft",
    automationHoldReason: RENTAL_HOLD_CHARGES,
    automateOn: "2026-10-05"
  });
  expect(await findInvoicesToAutomate(f.db, f.companyId, "2027-01-01")).toEqual(
    []
  );
});

test("deleting an early invoice returns its periods to Pending", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  const drafted = await earlyInvoice(f, 2);
  await deleteSalesInvoiceReleasingRentals(f.db, {
    companyId: f.companyId,
    invoiceId: drafted.invoiceId!,
    userId: "system"
  });
  expect(await periodStates(f)).toEqual({
    "2026-09-01": "Invoiced",
    "2026-10-01": "Pending",
    "2026-11-01": "Pending",
    "2026-12-01": "Pending"
  });
});

test("a Closed agreement cannot be invoiced early", async ({ db }) => {
  const rental = await createRental(db);
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("rentalAgreement")
      .set({ status: "Closed" })
      .where("id", "=", rental.agreementId)
      .where("companyId", "=", rental.companyId)
      .execute();
  });
  await expect(earlyInvoice(rental, 1)).rejects.toThrow(
    "Only an active rental agreement can be invoiced"
  );
});

// The term ends on the daily horizon (2026-11-30 on 2026-10-05): an earlier
// end would get a holdover period cut, so a period would still be left.
test("with no period left, 0 periods bills the due charges alone", async ({
  db
}) => {
  const f = await createRental(db, {
    endDate: "2026-11-30",
    charges: [{ chargeDate: "2026-10-03", amount: 50 }]
  });
  await expect(earlyInvoice(f, 0)).rejects.toThrow(
    "Choose at least one period: periods are still left to invoice"
  );

  const first = await earlyInvoice(f, 2);
  expect(await rentStarts(f, first.invoiceId!)).toEqual([
    "2026-10-01",
    "2026-11-01"
  ]);
  expect(first.lines.map((line) => line.rentalLineType)).toEqual([
    "Rent",
    "Rent",
    "Charge"
  ]);

  const charge = await f.db
    .insertInto("rentalAgreementCharge")
    .values({
      rentalAgreementLineId: f.lineIds[0]!,
      description: "Damage",
      chargeDate: "2026-10-04",
      amount: 80,
      companyId: f.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const chargesOnly = await earlyInvoice(f, 0);
  expect(
    chargesOnly.lines.map((line) => [
      line.rentalLineType,
      line.rentalAgreementChargeId
    ])
  ).toEqual([["Charge", charge.id]]);
  const stamped = await f.db
    .selectFrom("rentalAgreementCharge as c")
    .innerJoin("salesInvoiceLine as sil", (join) =>
      join
        .onRef("sil.id", "=", "c.salesInvoiceLineId")
        .onRef("sil.companyId", "=", "c.companyId")
    )
    .select("sil.invoiceId")
    .where("c.companyId", "=", f.companyId)
    .where("c.id", "=", charge.id)
    .executeTakeFirstOrThrow();
  expect(stamped.invoiceId).toBe(chargesOnly.invoiceId);
});

test("with no period left and no charge due, 0 periods is refused", async ({
  db
}) => {
  const f = await createRental(db, {
    endDate: "2026-11-30",
    charges: [{ chargeDate: "2026-10-20", amount: 50 }]
  });
  await earlyInvoice(f, 2);
  await expect(earlyInvoice(f, 0)).rejects.toThrow(
    "Nothing is due to invoice on this agreement"
  );
});

/** A user's context for the fixture's company, holding every action on each
 *  of `pages` and nothing else. */
async function userContext(f: RentalFixture, pages: string[]) {
  const company = await f.db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const client = getTestServiceRoleClient();
  const permissions: ExpandedClaims = Object.fromEntries(
    pages.map((page) => [
      page,
      {
        view: [f.companyId],
        create: [f.companyId],
        update: [f.companyId],
        delete: [f.companyId]
      }
    ])
  );
  return createServiceContext({
    actor: { type: "user", userId: "system", role: "employee", permissions },
    company: { id: f.companyId, groupId: company.companyGroupId ?? "" },
    caller: client as never,
    system: () => client as never,
    pg: () => f.db as never,
    kv: () => {
      throw new Error("No kv in a database test");
    }
  });
}

test("an early invoice with an early-return credit due needs permission to create credit memos", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  // Open-ended, so the real "today" the operation reads still starts at
  // the October period and the credit (due 5 October) is due.
  await db
    .insertInto("rentalBillingPeriod")
    .values({
      rentalAgreementLineId: rental.lineIds[0]!,
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
      days: 10,
      amount: -100,
      isAdjustment: true,
      dueOn: "2026-10-05",
      status: "Pending",
      companyId: rental.companyId,
      createdBy: "system"
    })
    .execute();
  const input = {
    rentalAgreementId: rental.agreementId,
    periods: 1,
    fromPeriodStart: "2026-10-01"
  };
  const invoicing = ["sales.rentalAgreements", "invoicing.salesInvoices"];

  const before = await writtenRows(rental);
  const refused = await sales.invoiceRentalAgreementPeriods(
    await userContext(rental, invoicing),
    input
  );
  expect(refused).toBeRefused({ category: "forbidden" });
  expect(await writtenRows(rental)).toEqual(before);

  const drafted = await sales.invoiceRentalAgreementPeriods(
    await userContext(rental, [...invoicing, "invoicing.creditMemos"]),
    input
  );
  expect(drafted).toBeOk();
  expect(
    await rental.db
      .selectFrom("salesInvoiceLine")
      .select("rentalAgreementId")
      .distinct()
      .where("invoiceId", "=", drafted.unwrap().invoiceId ?? "")
      .where("companyId", "=", rental.companyId)
      .execute()
  ).toEqual([{ rentalAgreementId: rental.agreementId }]);
  expect(
    await rental.db
      .selectFrom("memo")
      .select(["direction", "status"])
      .where("id", "=", drafted.unwrap().creditMemoId ?? "")
      .where("companyId", "=", rental.companyId)
      .executeTakeFirst()
  ).toEqual({ direction: "Credit", status: "Draft" });
  expect(drafted.unwrap().earlyReturnCredit).toBe(100);
});
