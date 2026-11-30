// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A lessee lease's liability at the cutover is read from its schedule, but a
// purchase invoice's Lease line takes each payment off the liability when it
// posts. The opening liability therefore adds back a payment the schedule has
// taken off whose invoice has not posted before the cutover, and takes off one
// invoiced before the cutover that a later schedule line takes off.

import { getCutoverOpenItems } from "@carbon/database/accounting-cutover-reads";
import { parseDate } from "@internationalized/date";
import { createUnbookedCompany } from "../../../../helpers/accounting-activation";
import { USER, seed } from "../../../../helpers/company";
import { expect, test } from "../../../../helpers/test";

test("the opening lease liability counts each payment once, by its invoice", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({
      leaseLiabilityAccount: company.account("card"),
      rightOfUseAssetAccount: company.account("fixed-assets"),
      accumulatedRightOfUseAmortizationAccount: company.account(
        "accumulated-depreciation"
      )
    })
    .where("companyId", "=", company.companyId)
    .execute();

  // Monthly rent in advance, from three months before the cutover: the
  // lines of months 0–2 are before it, month 3 starts on it.
  const cutover = parseDate(company.cutoverDate);
  const commenced = cutover.subtract({ months: 3 });
  const monthStart = (m: number) => commenced.add({ months: m }).toString();
  const monthEnd = (m: number) =>
    commenced
      .add({ months: m + 1 })
      .subtract({ days: 1 })
      .toString();

  const leaseId = `${company.prefix}-lease`;
  const leaseLineId = `${leaseId}-line`;
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("lease")
      .values({
        id: leaseId,
        leaseId: "LSE-PAY",
        supplierId: company.supplierId,
        locationId: company.locationId,
        status: "Active",
        commencementDate: commenced.toString(),
        endDate: commenced.add({ years: 3 }).subtract({ days: 1 }).toString(),
        invoiceFromDate: commenced.toString(),
        paymentTiming: "Advance",
        discountRate: 6,
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("leaseLine")
      .values({
        id: leaseLineId,
        leaseId,
        description: "Forklift",
        paymentAmount: 1000,
        lesseeClassification: "Operating",
        initialLiability: 33000,
        initialRouAsset: 33000,
        rouAssetCost: 33000,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("leaseScheduleLine")
      .values(
        [30000, 29100, 28200, 27300].map((closingLiability, m) => ({
          leaseId,
          leaseLineId,
          periodDate: monthEnd(m),
          openingLiability: 0,
          paymentAmount: 1000,
          interestAmount: 100,
          principalAmount: 900,
          closingLiability,
          leaseCost: 1000,
          rouAmortization: 900,
          closingRouAsset: 0,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();

    // Month 0 billed and posted before the cutover; month 2 billed on a
    // Draft invoice; month 3 billed and posted the day before the cutover.
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const invoices = [
      {
        key: "posted",
        status: "Open" as const,
        postingDate: monthStart(0)
      },
      { key: "draft", status: "Draft" as const, postingDate: null },
      {
        key: "early",
        status: "Open" as const,
        postingDate: company.beforeCutover
      }
    ];
    for (const invoice of invoices) {
      await trx
        .insertInto("purchaseInvoice")
        .values({
          id: `${company.prefix}-${invoice.key}`,
          invoiceId: `PI-${invoice.key}`,
          supplierId: company.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          status: invoice.status,
          postingDate: invoice.postingDate,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseInvoiceLine")
        .values({
          id: `${company.prefix}-${invoice.key}-line`,
          invoiceId: `${company.prefix}-${invoice.key}`,
          invoiceLineType: "Lease",
          leaseId,
          quantity: 1,
          supplierUnitPrice: 1000,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    const billedBy: Record<number, string> = {
      0: `${company.prefix}-posted-line`,
      2: `${company.prefix}-draft-line`,
      3: `${company.prefix}-early-line`
    };
    await trx
      .insertInto("leasePayment")
      .values(
        [0, 1, 2, 3, 4].map((m) => ({
          leaseId,
          leaseLineId,
          periodStart: monthStart(m),
          periodEnd: monthEnd(m),
          dueDate: monthStart(m),
          amount: 1000,
          status: billedBy[m] ? ("Invoiced" as const) : ("Pending" as const),
          purchaseInvoiceLineId: billedBy[m] ?? null,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  const items = await getCutoverOpenItems(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  // The last line before the cutover closes at 28,200. Month 1 (Pending)
  // and month 2 (Draft invoice) were taken off by the schedule and will
  // be again by their invoices: +2,000. Month 3 posted before the cutover
  // and is taken off by a line after it: −1,000. Month 0 and month 4 are
  // counted once already.
  expect(
    items.find(
      (item) =>
        item.documentId === leaseId && item.openItemType === "Lease Liability"
    )?.amount
  ).toBe(29200);
});

test("the opening net investment of a sales-type lease adds back rent the schedule took off and no invoice has", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({ netInvestmentInLeasesAccount: company.account("fixed-assets") })
    .where("companyId", "=", company.companyId)
    .execute();

  // Monthly periods from two months before the cutover: the lines of
  // months 0 and 1 are before it.
  const cutover = parseDate(company.cutoverDate);
  const commenced = cutover.subtract({ months: 2 });
  const monthStart = (m: number) => commenced.add({ months: m }).toString();
  const monthEnd = (m: number) =>
    commenced
      .add({ months: m + 1 })
      .subtract({ days: 1 })
      .toString();
  const agreementId = `${company.prefix}-ra`;
  const lineId = `${company.prefix}-ra-line`;
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: `${company.prefix}-class`,
        name: "Machinery",
        assetAccountId: company.account("fixed-assets"),
        accumulatedDepreciationAccountId: company.account(
          "accumulated-depreciation"
        ),
        depreciationExpenseAccountId: company.account("depreciation"),
        lossOnDisposalAccountId: company.account("loss-on-disposal"),
        gainOnDisposalAccountId: company.account("sales"),
        writeOffAccountId: company.account("loss-on-disposal"),
        writeDownAccountId: company.account("loss-on-disposal"),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id: `${company.prefix}-leased`,
        fixedAssetId: "LEASED",
        name: "Leased",
        fixedAssetClassId: `${company.prefix}-class`,
        status: "Disposed",
        disposalMethod: "Sale",
        disposalDate: monthStart(0),
        acquisitionCost: 1000,
        acquisitionDate: monthStart(0),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("rentalAgreement")
      .values({
        id: agreementId,
        rentalAgreementId: "RA-PAY",
        customerId: company.customerId,
        locationId: company.locationId,
        currencyCode: "USD",
        exchangeRate: 1,
        discountRate: 6,
        startDate: monthStart(0),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("rentalAgreementLine")
      .values({
        id: lineId,
        rentalAgreementId: agreementId,
        itemId: company.partId,
        fixedAssetId: `${company.prefix}-leased`,
        rate: 100,
        lessorClassification: "Sale",
        initialNetInvestment: 1000,
        status: "On Rent",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("rentalLeaseScheduleLine")
      .values(
        [950, 900, 850].map((closing, m) => ({
          rentalAgreementLineId: lineId,
          periodDate: monthEnd(m),
          openingNetInvestment: closing + 50,
          closingNetInvestment: closing,
          paymentAmount: 60,
          interestAmount: 10,
          principalAmount: 50,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    // Month 1 is not invoiced yet; month 2 is after the cutover.
    await trx
      .insertInto("rentalBillingPeriod")
      .values(
        [1, 2].map((m) => ({
          rentalAgreementLineId: lineId,
          periodStart: monthStart(m),
          periodEnd: monthEnd(m),
          days: 30,
          amount: 60,
          dueOn: monthStart(m),
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  const items = await getCutoverOpenItems(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  // Month 1's line closes at 900 having taken its 60 off; its invoice
  // will take it off again, so the opening adds it back.
  expect(
    items.find(
      (item) =>
        item.documentId === agreementId &&
        item.openItemType === "Lease Net Investment"
    )?.amount
  ).toBe(960);
});
