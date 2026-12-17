// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The accounting enable against the live database. A company with no cutover
// receives stock and invoices a customer before the cutover date, ships,
// scraps and invoices shipping with no shipping revenue default after it,
// enters a trial balance that ties, and enables. The
// Provisional ledger then splits at the cutover: Superseded before it, Posted
// in a period after it, with one Posted opening journal between them.

import {
  getCutoverInventory,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION } from "@carbon/database/accounting-posting";
import {
  debitOf,
  type UnbookedCompany,
  glBalance,
  insertEmployee,
  moveBeforeCutover,
  pay,
  payOutReimbursement,
  postReimbursementOf,
  postServiceInvoice,
  receiveFiveParts,
  shipFiveParts,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { postInventoryAdjustment } from "~/modules/inventory/inventory.service";
import {
  postPayment,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
test("enabling accounting splits the Provisional ledger at the cutover and opens it with one journal", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: 5 parts at 8 and 5 at 12 received and not
  // invoiced; an invoice of 100 with 40 paid.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  const invoiceId = await postServiceInvoice(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      {
        type: "post",
        paymentId: await pay(company, { id: "pay-1", invoiceId, amount: 40 })
      },
      postPayment
    )
  );
  await moveBeforeCutover(company);

  // On or after the cutover: ship 5 parts, and scrap 1 while the scrap
  // account default is empty.
  const shipmentId = await shipFiveParts(company);
  const scrapReason = await db
    .insertInto("scrapReason")
    .values({ name: "Damaged", companyId: company.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Scrap",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 1,
        scrapReasonId: scrapReason.id
      },
      postInventoryAdjustment
    )
  );
  // And invoice 15 of shipping while the shipping revenue default is
  // empty: the shipping line stands in on retained earnings.
  await db
    .updateTable("accountDefault")
    .set({ salesShippingRevenueAccount: null })
    .where("companyId", "=", company.companyId)
    .execute();
  await postShippingInvoice(company);
  await db
    .updateTable("accountDefault")
    .set({
      scrapAccount: company.account("scrap"),
      salesShippingRevenueAccount: company.account("shipping-revenue")
    })
    .where("companyId", "=", company.companyId)
    .execute();

  // The trial balance at the day before the cutover, tied to Carbon's
  // open items and its reviewed inventory value.
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  const [part] = await getCutoverInventory(db, args);
  expect(part).toMatchObject({ itemId: company.partId, quantity: 10 });
  const unitCost = part!.unitCost;
  const inventoryValue = 10 * unitCost;
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("receivables"), debit: 60, credit: 0 },
      {
        accountId: company.account("inventory"),
        debit: inventoryValue,
        credit: 0
      },
      { accountId: company.account("bank"), debit: 40, credit: 0 },
      { accountId: company.account("grni"), debit: 0, credit: 100 },
      {
        accountId: company.account("retained-earnings"),
        debit: 0,
        credit: inventoryValue
      }
    ]
  });

  // A wrong confirmation changes nothing.
  const refused = await invokePosting(
    handlesOf(company.ctx),
    "activate-accounting",
    {
      ...args,
      confirmation: "not the company"
    },
    activateAccounting
  );
  expect(refused.error?.message).toBe("Type the company name to confirm.");

  // No period is Active before the enable, so the enable must set it.
  await db
    .updateTable("accountingPeriod")
    .set({ status: "Inactive" })
    .where("companyId", "=", company.companyId)
    .execute();

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );

  const journals = await db
    .selectFrom("journal")
    .select([
      "id",
      "status",
      "postingDate",
      "sourceType",
      "description",
      "accountingPeriodId"
    ])
    .where("companyId", "=", company.companyId)
    .execute();

  // No Provisional journal remains; nothing is left Draft either (the
  // trial balance became the opening journal).
  expect(journals.map((journal) => journal.status).sort()).not.toContain(
    "Provisional"
  );
  expect(journals.map((journal) => journal.status)).not.toContain("Draft");

  const opening = journals.filter(
    (journal) => journal.sourceType === "Opening Balance"
  );
  expect(opening).toHaveLength(1);
  expect(opening[0]).toMatchObject({
    status: "Posted",
    postingDate: company.beforeCutover
  });
  // A journal on or after the cutover sits in the period that holds its date.
  const periodHolding = async (date: string) =>
    (
      await db
        .selectFrom("accountingPeriod")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("startDate", "<=", date)
        .where("endDate", ">=", date)
        .executeTakeFirst()
    )?.id;
  expect(opening[0]!.accountingPeriodId).toBe(
    await periodHolding(company.beforeCutover)
  );

  // Before the cutover: Superseded, with no period. On or after it:
  // Posted, in a period.
  for (const journal of journals) {
    if (journal.sourceType === "Opening Balance") continue;
    if (String(journal.postingDate) < company.cutoverDate) {
      expect(journal).toMatchObject({
        status: "Superseded",
        accountingPeriodId: null
      });
    } else {
      expect(journal.status).toBe("Posted");
      expect(journal.accountingPeriodId).toBe(
        await periodHolding(String(journal.postingDate))
      );
    }
  }
  expect(
    journals.filter((journal) => journal.status === "Superseded").length
  ).toBeGreaterThanOrEqual(4);

  // The opening journal balances, and Migration Clearing nets to zero.
  const openingLines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description", "documentLineReference"])
    .where("companyId", "=", company.companyId)
    .where("journalId", "=", opening[0]!.id)
    .execute();
  const imbalance = openingLines.reduce(
    (sum, line) => sum + debitOf(company, line.accountId, Number(line.amount)),
    0
  );
  expect(imbalance).toBeCloseTo(0, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);
  // 60 open at the cutover, and the shipping invoice after it.
  expect(await glBalance(company, "receivables")).toBeCloseTo(175, 6);
  expect(await glBalance(company, "grni")).toBeCloseTo(100, 6);

  // No Posted line is a stand-in: the shipping moved to the shipping
  // revenue account. An empty scrap default falls back to the variance
  // account when the scrap posts (`DEFAULT_FALLBACKS`), so setting it
  // afterwards moves nothing.
  const standIns = await db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select("line.id")
    .where("line.companyId", "=", company.companyId)
    .where("journal.status", "=", "Posted")
    .where("line.accountDefaultRole", "is not", null)
    .execute();
  expect(standIns).toEqual([]);
  expect(await glBalance(company, "shipping-revenue")).toBeCloseTo(15, 6);
  expect(await glBalance(company, "scrap")).toBeCloseTo(0, 6);

  // The shipment after the cutover costs 5 at the reset unit cost, in
  // its cost layer row and in its journals.
  const sale = await db
    .selectFrom("costLedger")
    .select(["cost", "quantity"])
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", shipmentId)
    .executeTakeFirstOrThrow();
  expect(Number(sale.cost)).toBeCloseTo(-5 * unitCost, 6);
  // The shipment relieved the 8-cost layer (40) and the scrap the
  // 12-cost layer. The reset values the 10 parts on hand at the cutover
  // at 5 × 8 + 5 × 12 = 100, so a recost journal moves each difference.
  expect(unitCost).toBe(10);
  expect(
    journals.filter(
      (journal) =>
        journal.description === "Cutover recost" && journal.status === "Posted"
    )
  ).toHaveLength(2);
  expect(await glBalance(company, "cogs")).toBeCloseTo(5 * unitCost, 6);
  // Opening stock less what left after the cutover, on the account and
  // on the one open layer.
  expect(await glBalance(company, "inventory")).toBeCloseTo(4 * unitCost, 6);
  const layers = await db
    .selectFrom("costLedger")
    .select(["quantity", "remainingQuantity", "postingDate"])
    .where("companyId", "=", company.companyId)
    .where("remainingQuantity", ">", 0)
    .execute();
  expect(
    layers.map((layer) => ({
      quantity: Number(layer.quantity),
      remainingQuantity: Number(layer.remainingQuantity),
      postingDate: layer.postingDate
    }))
  ).toEqual([
    { quantity: 10, remainingQuantity: 4, postingDate: company.cutoverDate }
  ]);

  // Every period before the cutover is Closed.
  const periods = await db
    .selectFrom("accountingPeriod")
    .select(["startDate", "endDate", "status", "closeStatus"])
    .where("companyId", "=", company.companyId)
    .execute();
  const before = periods.filter(
    (period) => String(period.endDate) < company.cutoverDate
  );
  expect(before.length).toBeGreaterThan(0);
  for (const period of before) expect(period.closeStatus).toBe("Closed");

  // The period that holds today is the one Active period.
  const active = periods.filter((period) => period.status === "Active");
  expect(active).toHaveLength(1);
  expect(String(active[0]!.startDate) <= company.today).toBe(true);
  expect(String(active[0]!.endDate) >= company.today).toBe(true);

  const settings = await db
    .selectFrom("companySettings")
    .select(["accountingCutoverDate", "accountingActivatedBy"])
    .where("id", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(settings).toEqual({
    accountingCutoverDate: company.cutoverDate,
    accountingActivatedBy: USER
  });

  // A payment of the rest posts against the opening line, and leaves
  // the shipping invoice open.
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      {
        type: "post",
        paymentId: await pay(company, { id: "pay-2", invoiceId, amount: 60 })
      },
      postPayment
    )
  );
  expect(await glBalance(company, "receivables")).toBeCloseTo(115, 6);

  // The enable is one-way.
  const again = await invokePosting(
    handlesOf(company.ctx),
    "activate-accounting",
    {
      ...args,
      confirmation: company.companyName
    },
    activateAccounting
  );
  expect(again.error?.message).toBe("Accounting is already set up.");
});

test("a reimbursement open at the cutover opens on its payable, and a payout after the enable clears it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: 100 owed to the employee, 40 of it paid out.
  const employeeId = await insertEmployee(company);
  const reimbursementId = await postReimbursementOf(company, {
    id: "re-1",
    employeeId,
    amount: 100,
    expenseAccountId: company.account("travel")
  });
  await payOutReimbursement(company, {
    id: "payout-1",
    employeeId,
    reimbursementId,
    amount: 40,
    bankAccountId: company.account("bank")
  });
  await moveBeforeCutover(company);

  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("employee-payable"), debit: 0, credit: 60 },
      { accountId: company.account("bank"), debit: 60, credit: 0 }
    ]
  });
  const { openingJournalId } = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );

  // The original amount on the payable under the description the payout
  // reads, and the part paid out before the cutover under one it ignores.
  const openingLines = await db
    .selectFrom("journalLine")
    .select(["amount", "description", "documentType", "documentId"])
    .where("companyId", "=", company.companyId)
    .where("journalId", "=", openingJournalId!)
    .where("accountId", "=", company.account("employee-payable"))
    .execute();
  expect(
    openingLines.map((line) => ({ ...line, amount: Number(line.amount) }))
  ).toEqual(
    expect.arrayContaining([
      {
        amount: 100,
        description: REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION,
        documentType: "Reimbursement",
        documentId: reimbursementId
      },
      {
        amount: -40,
        description: `${REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION} (settled before cutover)`,
        documentType: "Reimbursement",
        documentId: reimbursementId
      }
    ])
  );
  expect(openingLines).toHaveLength(2);
  expect(await glBalance(company, "employee-payable")).toBeCloseTo(60, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);

  // The rest paid out after the enable finds the opening line and nets
  // the payable to zero.
  await payOutReimbursement(company, {
    id: "payout-2",
    employeeId,
    reimbursementId,
    amount: 60,
    bankAccountId: company.account("bank")
  });
  expect(await glBalance(company, "employee-payable")).toBeCloseTo(0, 6);
});

/** A posted sales invoice dated today: a service line of 100 and 15 of
 *  header shipping. */
async function postShippingInvoice(company: UnbookedCompany) {
  const invoiceId = `${company.prefix}-shipping-invoice`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-SHIP",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 15,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        itemId: company.serviceId,
        quantity: 1,
        unitPrice: 100,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
}
