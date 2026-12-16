// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Activating a Draft rental agreement reserves its units and cuts their
// billing periods, or changes nothing. A rental that is really a sale also
// takes the unit off the register. Cancelling frees the units again.

import { endOfMonth, parseDate } from "@internationalized/date";
import {
  type Company,
  seed,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  activateRentalAgreement,
  createRentalAgreement,
  createRentalAgreementLine,
  deleteRentalAgreement,
  releaseRentalUnit,
  setRentalAgreementStatus
} from "~/modules/sales/sales.server";

type Client = Parameters<typeof operationContext>[1];

/** A fleet of serial units that each cost 1,500, less 100 of depreciation, and
 *  the accounts a rental that is a sale books to. */
async function fleet(f: Company, client: Client) {
  const { companyId, prefix } = f;
  const id = (name: string) => `${prefix}-${name}`;
  const account = (name: string) => id(name);
  await seed(f, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        (
          [
            ["fleet", "Asset"],
            ["accumulated", "Asset"],
            ["net-investment", "Asset"],
            ["lease-revenue", "Revenue"],
            ["lease-interest", "Revenue"]
          ] as const
        ).map(([name, accountClass]) => ({
          id: account(name),
          name,
          class: accountClass,
          incomeBalance:
            accountClass === "Asset"
              ? ("Balance Sheet" as const)
              : ("Income Statement" as const),
          companyGroupId: f.groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        netInvestmentInLeasesAccount: account("net-investment"),
        leaseRevenueAccount: account("lease-revenue"),
        leaseInterestIncomeAccount: account("lease-interest")
      })
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "rentalAgreement",
        name: "Rental Agreement",
        prefix: "RA",
        companyId
      })
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: id("lift"),
        readableId: id("LIFT"),
        name: "Scissor lift",
        type: "Part",
        itemTrackingType: "Serial",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: id("class"),
        name: "Rental Fleet",
        assetAccountId: account("fleet"),
        accumulatedDepreciationAccountId: account("accumulated"),
        depreciationExpenseAccountId: account("fleet"),
        writeOffAccountId: account("fleet"),
        writeDownAccountId: account("fleet"),
        lossOnDisposalAccountId: account("fleet"),
        gainOnDisposalAccountId: account("fleet"),
        companyId,
        createdBy: USER
      })
      .execute();
  });

  const ctx = operationContext(f, client, USER);
  return {
    ctx,
    account,
    /** An available unit. */
    unit: async (name: string) => {
      await seed(f, async (trx) => {
        await trx
          .insertInto("trackedEntity")
          .values({
            id: id(`${name}-entity`),
            readableId: name,
            itemId: id("lift"),
            quantity: 1,
            sourceDocument: "Item",
            sourceDocumentId: id("lift"),
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("fixedAsset")
          .values({
            id: id(name),
            fixedAssetId: name,
            name: "Scissor lift",
            serialNumber: name,
            status: "Active",
            fixedAssetClassId: id("class"),
            acquisitionCost: 1500,
            accumulatedDepreciation: 100,
            locationId: f.locationId,
            itemId: id("lift"),
            trackedEntityId: id(`${name}-entity`),
            companyId,
            createdBy: USER
          })
          .execute();
      });
      return id(name);
    },
    /** A Draft agreement: a year of months from the 7th, unless said. */
    agreement: async (
      terms: Partial<Parameters<typeof createRentalAgreement>[1]> = {}
    ) =>
      unwrap(
        await createRentalAgreement(ctx, {
          customerId: f.customerId,
          locationId: f.locationId,
          startDate: "2026-10-07",
          endDate: "2027-10-06",
          billingCycle: "Monthly",
          billingTiming: "Advance",
          currencyCode: "USD",
          depositAmount: 0,
          taxPercent: 0,
          discountRate: 0,
          ...terms
        })
      ).id,
    addUnit: (
      rentalAgreementId: string,
      fixedAssetId: string,
      rate: number,
      inputs: { fairValue?: number } = {}
    ) =>
      createRentalAgreementLine(ctx, {
        rentalAgreementId,
        fixedAssetId,
        rateUnit: "Month",
        rate,
        ...inputs
      }),
    /** The agreement's status, and its units' with what each is in the fleet. */
    state: async (agreementId: string) => {
      const agreement = await f.db
        .selectFrom("rentalAgreement")
        .select("status")
        .where("id", "=", agreementId)
        .executeTakeFirstOrThrow();
      const lines = await f.db
        .selectFrom("rentalAgreementLine")
        .innerJoin(
          "fleetAssets",
          "fleetAssets.id",
          "rentalAgreementLine.fixedAssetId"
        )
        .select([
          "rentalAgreementLine.status",
          "lessorClassification",
          "fleetStatus"
        ])
        .where("rentalAgreementLine.rentalAgreementId", "=", agreementId)
        .execute();
      const periods = await f.db
        .selectFrom("rentalBillingPeriod")
        .select("id")
        .where("companyId", "=", companyId)
        .execute();
      return { status: agreement.status, lines, periods: periods.length };
    },
    fleetStatus: async (fixedAssetId: string) =>
      (
        await f.db
          .selectFrom("fleetAssets")
          .select("fleetStatus")
          .where("id", "=", fixedAssetId)
          .executeTakeFirstOrThrow()
      ).fleetStatus
  };
}

const DRAFT_LINE = {
  status: "Pending",
  lessorClassification: null,
  fleetStatus: "Reserved"
};

test("an agreement with a unit at no rate stays a Draft, and none of its units are activated", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const id = await f.agreement();
  unwrap(await f.addUnit(id, await f.unit("FA-1"), 1500));
  unwrap(await f.addUnit(id, await f.unit("FA-2"), 0));

  const result = await activateRentalAgreement(f.ctx, { id });

  expect(result).toBeRefused({
    category: "rule",
    message: expect.stringContaining("FA-2")
  });
  expect(result.isErr() && result.error.message).not.toContain("FA-1");
  expect(await f.state(id)).toEqual({
    status: "Draft",
    lines: [DRAFT_LINE, DRAFT_LINE],
    periods: 0
  });
});

test("activating cuts every month of the term from the start date's day, due in advance", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const id = await f.agreement();
  unwrap(await f.addUnit(id, await f.unit("FA-1"), 1500));

  expect(await activateRentalAgreement(f.ctx, { id })).toBeOk();

  expect(await f.state(id)).toEqual({
    status: "Active",
    lines: [
      {
        status: "Pending",
        lessorClassification: "Rental",
        fleetStatus: "Reserved"
      }
    ],
    periods: 12
  });
  const periods = await company.db
    .selectFrom("rentalBillingPeriod")
    .select([
      sql<string>`"periodStart"::text`.as("start"),
      sql<string>`"periodEnd"::text`.as("end"),
      sql<string>`"dueOn"::text`.as("dueOn"),
      sql<number>`"amount"::float`.as("amount"),
      "status"
    ])
    .where("companyId", "=", company.companyId)
    .orderBy("periodStart")
    .execute();
  expect(
    periods.map(({ start, end, dueOn, amount, status }) =>
      [start, end, dueOn, amount, status].join(" ")
    )
  ).toEqual([
    "2026-10-07 2026-11-06 2026-10-07 1500 Pending",
    "2026-11-07 2026-12-06 2026-11-07 1500 Pending",
    "2026-12-07 2027-01-06 2026-12-07 1500 Pending",
    "2027-01-07 2027-02-06 2027-01-07 1500 Pending",
    "2027-02-07 2027-03-06 2027-02-07 1500 Pending",
    "2027-03-07 2027-04-06 2027-03-07 1500 Pending",
    "2027-04-07 2027-05-06 2027-04-07 1500 Pending",
    "2027-05-07 2027-06-06 2027-05-07 1500 Pending",
    "2027-06-07 2027-07-06 2027-06-07 1500 Pending",
    "2027-07-07 2027-08-06 2027-07-07 1500 Pending",
    "2027-08-07 2027-09-06 2027-08-07 1500 Pending",
    "2027-09-07 2027-10-06 2027-09-07 1500 Pending"
  ]);
  // A rental books nothing at activation.
  const journals = await company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(journals).toEqual([]);

  // Active once: the periods are not cut again.
  expect(await activateRentalAgreement(f.ctx, { id })).toBeRefused({
    category: "conflict"
  });
});

test("an agreement with no unit is not activated", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const id = await f.agreement();

  expect(await activateRentalAgreement(f.ctx, { id })).toBeRefused({
    category: "rule"
  });
  expect((await f.state(id)).status).toBe("Draft");
});

test("a unit taken out of service since it was added is not activated", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const id = await f.agreement();
  const unit = await f.unit("FA-1");
  unwrap(await f.addUnit(id, unit, 1500));
  await company.db
    .updateTable("fixedAsset")
    .set({ outOfServiceSince: company.today, outOfServiceReason: "Repair" })
    .where("id", "=", unit)
    .execute();

  expect(await activateRentalAgreement(f.ctx, { id })).toBeRefused({
    category: "rule",
    message: expect.stringContaining("Repair")
  });
  expect((await f.state(id)).status).toBe("Draft");
});

test("a rental that is a sale takes the unit off the register and books the sale and its interest", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  // A sale runs whole months, and starts in the month it is activated or later.
  const start = parseDate(company.today).set({ day: 1 }).add({ months: 1 });
  const secondMonth = start.add({ months: 1 });
  const id = await f.agreement({
    startDate: start.toString(),
    endDate: endOfMonth(secondMonth).toString(),
    billingCycle: "Calendar Month",
    billingTiming: "Arrears",
    specializedAsset: true,
    // 25% a month, so the sums are exact.
    discountRate: 300
  });
  const unit = await f.unit("FA-1");
  unwrap(await f.addUnit(id, unit, 1000, { fairValue: 1440 }));

  expect(await activateRentalAgreement(f.ctx, { id })).toBeOk();

  expect(await f.state(id)).toMatchObject({
    status: "Active",
    lines: [{ status: "Pending", lessorClassification: "Sale" }],
    periods: 2
  });
  // Two payments of 1,000: 1000 / 1.25 + 1000 / 1.25² = 800 + 640 = 1,440.
  const line = await company.db
    .selectFrom("rentalAgreementLine")
    .select(["initialNetInvestment", "sellingProfit", "commencementJournalId"])
    .where("rentalAgreementId", "=", id)
    .executeTakeFirstOrThrow();
  expect(Number(line.initialNetInvestment)).toBe(1440);
  // The unit was carried at 1,500 − 100 = 1,400.
  expect(Number(line.sellingProfit)).toBe(40);
  const asset = await company.db
    .selectFrom("fixedAsset")
    .select(["status", "disposalMethod", "saleProceeds"])
    .where("id", "=", unit)
    .executeTakeFirstOrThrow();
  expect({ ...asset, saleProceeds: Number(asset.saleProceeds) }).toEqual({
    status: "Disposed",
    disposalMethod: "Sale",
    saleProceeds: 1440
  });
  // Debits 1,440 + 1,400 + 100 = 2,940; credits 1,440 + 1,500 = 2,940. An
  // amount is in its account's natural sign, so revenue is positive.
  const journalLines = await company.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", line.commencementJournalId!)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(journalLines).toHaveLength(5);
  expect(
    Object.fromEntries(
      journalLines.map((row) => [row.accountId, Number(row.amount)])
    )
  ).toEqual({
    [f.account("net-investment")]: 1440,
    [company.account("cogs")]: 1400,
    [f.account("accumulated")]: 100,
    [f.account("lease-revenue")]: 1440,
    [f.account("fleet")]: -1500
  });
  // Month 1 earns 25% of 1,440 = 360, leaving 1,440 + 360 − 1,000 = 800;
  // month 2 earns 25% of 800 = 200 and leaves nothing.
  const interest = await company.db
    .selectFrom("revenueRecognitionSchedule")
    .select([
      "type",
      "status",
      sql<string>`"periodStart"::text`.as("start"),
      sql<number>`"amount"::float`.as("amount"),
      "debitAccountId",
      "creditAccountId"
    ])
    .where("companyId", "=", company.companyId)
    .orderBy("periodStart")
    .execute();
  const planned = {
    type: "Interest",
    status: "Planned",
    debitAccountId: f.account("net-investment"),
    creditAccountId: f.account("lease-interest")
  };
  expect(interest).toEqual([
    { ...planned, start: start.toString(), amount: 360 },
    { ...planned, start: secondMonth.toString(), amount: 200 }
  ]);

  // Ending a sale early is a manual journal.
  expect(
    await setRentalAgreementStatus(f.ctx, { id, intent: "cancel" })
  ).toBeRefused({ category: "rule" });
});

test("one of two agreements that take the same unit at once gets it", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const unit = await f.unit("FA-1");
  const agreements = [await f.agreement(), await f.agreement()];

  const results = await Promise.all(
    agreements.map((id) => f.addUnit(id, unit, 1500))
  );

  expect(results.filter((result) => result.isOk())).toHaveLength(1);
  const lines = await company.db
    .selectFrom("rentalAgreementLine")
    .select("rentalAgreementId")
    .where("fixedAssetId", "=", unit)
    .execute();
  expect(lines).toEqual([
    { rentalAgreementId: agreements[results[0]!.isErr() ? 1 : 0] }
  ]);
});

test("cancelling drops the units that never left and their periods, so they can be rented again", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const id = await f.agreement();
  const unit = await f.unit("FA-1");
  unwrap(await f.addUnit(id, unit, 1500));
  unwrap(await activateRentalAgreement(f.ctx, { id }));

  unwrap(await setRentalAgreementStatus(f.ctx, { id, intent: "cancel" }));

  expect(await f.state(id)).toEqual({
    status: "Cancelled",
    lines: [],
    periods: 0
  });
  expect(await f.fleetStatus(unit)).toBe("Available");
  expect(await f.addUnit(await f.agreement(), unit, 1500)).toBeOk();
});

test.for(["On Rent", "invoiced"] as const)(
  "an agreement with a unit %s is not cancelled",
  async (state, { company, client }) => {
    const f = await fleet(company, client);
    const id = await f.agreement();
    unwrap(await f.addUnit(id, await f.unit("FA-1"), 1500));
    unwrap(await activateRentalAgreement(f.ctx, { id }));
    await seedBatch(company, async (trx) => {
      if (state === "On Rent") {
        await trx
          .updateTable("rentalAgreementLine")
          .set({ status: "On Rent" })
          .where("rentalAgreementId", "=", id)
          .execute();
      } else {
        await trx
          .updateTable("rentalBillingPeriod")
          .set({ status: "Invoiced" })
          .where("companyId", "=", company.companyId)
          .where("periodStart", "=", "2026-10-07")
          .execute();
      }
    });

    expect(
      await setRentalAgreementStatus(f.ctx, { id, intent: "cancel" })
    ).toBeRefused({ category: "rule" });
    expect(await f.state(id)).toMatchObject({ status: "Active", periods: 12 });
  }
);

test("a Draft, or a cancelled agreement with no unit left, is deleted; one keeping a returned unit, or holding a deposit, is kept", async ({
  company,
  client
}) => {
  const f = await fleet(company, client);
  const remove = (rentalAgreementId: string) =>
    deleteRentalAgreement(f.ctx, { rentalAgreementId });
  const refusalOf = async (rentalAgreementId: string) => {
    const removed = await remove(rentalAgreementId);
    return removed.isErr() ? removed.error : null;
  };
  const exists = async (id: string) =>
    (await company.db
      .selectFrom("rentalAgreement")
      .select("id")
      .where("id", "=", id)
      .executeTakeFirst()) !== undefined;

  // A Draft with no deposit is deleted, not cancelled.
  const draft = await f.agreement();
  const cancelled = await setRentalAgreementStatus(f.ctx, {
    id: draft,
    intent: "cancel"
  });
  expect(cancelled.isErr() && cancelled.error).toMatchObject({
    category: "rule"
  });
  unwrap(await remove(draft));
  expect(await exists(draft)).toBe(false);

  // Cancelled after activation: the unit never left, so cancelling dropped it
  // and its periods, and nothing is left to keep.
  const activated = await f.agreement();
  unwrap(await f.addUnit(activated, await f.unit("FA-1"), 1500));
  unwrap(await activateRentalAgreement(f.ctx, { id: activated }));
  unwrap(
    await setRentalAgreementStatus(f.ctx, { id: activated, intent: "cancel" })
  );
  unwrap(await remove(activated));
  expect(await exists(activated)).toBe(false);

  // A released unit stays on the cancelled agreement as its Returned record,
  // so the agreement is kept.
  const released = await f.agreement();
  unwrap(await f.addUnit(released, await f.unit("FA-2"), 1500));
  unwrap(await activateRentalAgreement(f.ctx, { id: released }));
  const line = await company.db
    .selectFrom("rentalAgreementLine")
    .select("id")
    .where("rentalAgreementId", "=", released)
    .executeTakeFirstOrThrow();
  unwrap(
    await releaseRentalUnit(f.ctx, {
      rentalAgreementId: released,
      rentalAgreementLineId: line.id,
      returnedAt: "2026-10-07"
    })
  );
  unwrap(
    await setRentalAgreementStatus(f.ctx, { id: released, intent: "cancel" })
  );
  expect(await refusalOf(released)).toMatchObject({ category: "rule" });
  expect(await exists(released)).toBe(true);

  // A Draft holding a deposit is cancelled and kept until the deposit is voided.
  const deposited = await f.agreement();
  const paymentId = `${company.prefix}-deposit`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-1",
        paymentType: "Receipt",
        customerId: company.customerId,
        paymentDate: "2026-10-01",
        currencyCode: "USD",
        totalAmount: 500,
        exchangeRate: 1,
        bankAccount: f.account("fleet"),
        status: "Posted",
        rentalAgreementId: deposited,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  expect(await refusalOf(deposited)).toMatchObject({
    category: "rule",
    message: expect.stringContaining("deposit")
  });
  unwrap(
    await setRentalAgreementStatus(f.ctx, { id: deposited, intent: "cancel" })
  );
  expect(await refusalOf(deposited)).toMatchObject({ category: "rule" });

  await seed(company, (trx) =>
    trx
      .updateTable("payment")
      .set({ status: "Voided" })
      .where("id", "=", paymentId)
      .execute()
  );
  unwrap(await remove(deposited));
  expect(await exists(deposited)).toBe(false);
});
