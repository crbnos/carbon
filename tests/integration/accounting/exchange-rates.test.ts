// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The rate every foreign document stamps: units of the currency per one unit
// of the company's base currency.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import {
  type Company,
  insertCompany,
  newCompany,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  overrideExchangeRate,
  resetExchangeRate,
  updateCurrency
} from "~/modules/accounting/accounting.server";

describe("get_exchange_rate", () => {
  const rateOf = async (
    db: Db,
    companyId: string,
    currencyCode: string,
    asOf: string | null = null
  ) => {
    const { rows } = await sql<{ rate: string }>`
      SELECT get_exchange_rate(${companyId}, ${currencyCode}, ${asOf}::date) AS rate
    `.execute(db);
    return Number(rows[0]!.rate);
  };

  /** A USD company and market rates of 1990, before any others. */
  async function createCompanyOf1990(db: Db) {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(db);
    const company = newCompany();
    await insertCompany(db, company);
    await db
      .insertInto("exchangeRate")
      .values([
        { currencyCode: "USD", effectiveDate: "1990-01-01", rate: 2 },
        { currencyCode: "GBP", effectiveDate: "1990-01-01", rate: 5 },
        { currencyCode: "GBP", effectiveDate: "1990-02-01", rate: 6 }
      ])
      .execute();
    return company.companyId;
  }

  test("the base currency's rate is 1, with no market rate for it", async ({
    transaction: { db }
  }) => {
    const companyId = await createCompanyOf1990(db);
    expect(await rateOf(db, companyId, "USD", "1989-12-31")).toBe(1);
  });

  test("the market rate is the newest on or before the date, over the base's", async ({
    transaction: { db }
  }) => {
    const companyId = await createCompanyOf1990(db);
    // 5 / 2, until the 6 of 1 February: 6 / 2.
    expect(await rateOf(db, companyId, "GBP", "1990-01-01")).toBe(2.5);
    expect(await rateOf(db, companyId, "GBP", "1990-01-31")).toBe(2.5);
    expect(await rateOf(db, companyId, "GBP", "1990-02-01")).toBe(3);
  });

  test("the company's override beats the market rate at any date", async ({
    transaction: { db }
  }) => {
    const companyId = await createCompanyOf1990(db);
    await db
      .insertInto("exchangeRateOverride")
      .values({ companyId, currencyCode: "GBP", rate: 0.8, createdBy: USER })
      .execute();
    expect(await rateOf(db, companyId, "GBP", "1990-02-01")).toBe(0.8);
    expect(await rateOf(db, companyId, "GBP", "1989-12-31")).toBe(0.8);
    expect(await rateOf(db, companyId, "GBP")).toBe(0.8);
  });

  test("a currency with no rate on or before the date is refused, never 1", async ({
    transaction: { db }
  }) => {
    const companyId = await createCompanyOf1990(db);
    await expect(rateOf(db, companyId, "GBP", "1989-12-31")).rejects.toThrow(
      "GBP"
    );
  });

  test("a base currency with no rate on or before the date is refused, never 1", async ({
    transaction: { db }
  }) => {
    const companyId = await createCompanyOf1990(db);
    await db
      .insertInto("exchangeRate")
      .values({ currencyCode: "EUR", effectiveDate: "1989-01-01", rate: 4 })
      .execute();
    await expect(rateOf(db, companyId, "EUR", "1989-12-31")).rejects.toThrow(
      "EUR"
    );
  });
});

const RATES = { "accounting.exchangeRates": "all" } as const;

const overridesOf = async (f: Company) => {
  const rows = await f.db
    .selectFrom("exchangeRateOverride")
    .select(["currencyCode", "rate", "createdBy", "updatedBy"])
    .where("companyId", "=", f.companyId)
    .orderBy("currencyCode")
    .execute();
  return rows.map((row) => ({ ...row, rate: Number(row.rate) }));
};

const addOverride = (f: Company, currencyCode: string, rate: number) =>
  f.db
    .insertInto("exchangeRateOverride")
    .values({ companyId: f.companyId, currencyCode, rate, createdBy: USER })
    .execute();

async function addColleague(f: Company) {
  const { id } = await f.db
    .insertInto("user")
    .values({
      id: `${f.prefix}-colleague`,
      email: `${f.prefix}-colleague@example.com`
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

describe("overrideExchangeRate", () => {
  test("a second pin replaces the first's rate and keeps who made it", async ({
    company,
    as
  }) => {
    const colleague = await addColleague(company);
    await overrideExchangeRate(as.employee(RATES), {
      currencyCode: "EUR",
      rate: 0.8
    });
    const result = await overrideExchangeRate(
      as.employee(RATES, { userId: colleague }),
      { currencyCode: "EUR", rate: 0.75 }
    );

    expect(expectOk(result)).toEqual({ currencyCode: "EUR", rate: 0.75 });
    expect(await overridesOf(company)).toEqual([
      {
        currencyCode: "EUR",
        rate: 0.75,
        createdBy: USER,
        updatedBy: colleague
      }
    ]);
  });

  test("leaves another company's pin alone", async ({
    company,
    otherCompany,
    as
  }) => {
    await addOverride(otherCompany, "EUR", 0.5);
    await overrideExchangeRate(as.employee(RATES), {
      currencyCode: "EUR",
      rate: 0.8
    });

    expect((await overridesOf(company)).map((row) => row.rate)).toEqual([0.8]);
    expect((await overridesOf(otherCompany)).map((row) => row.rate)).toEqual([
      0.5
    ]);
  });

  test("the base currency cannot be pinned", async ({ company, as }) => {
    const result = await overrideExchangeRate(as.employee(RATES), {
      currencyCode: "USD",
      rate: 2
    });

    expect(expectRefusal(result)).toMatchObject({ category: "rule" });
    expect(await overridesOf(company)).toEqual([]);
  });
});

test("a reset removes this company's pin of that currency only", async ({
  company,
  otherCompany,
  as
}) => {
  await addOverride(company, "EUR", 0.8);
  await addOverride(company, "GBP", 0.7);
  await addOverride(otherCompany, "EUR", 0.5);

  const result = await resetExchangeRate(as.employee(RATES), {
    currencyCode: "EUR"
  });

  expect(expectOk(result)).toEqual({ currencyCode: "EUR" });
  expect(
    (await overridesOf(company)).map((row) => [row.currencyCode, row.rate])
  ).toEqual([["GBP", 0.7]]);
  expect(
    (await overridesOf(otherCompany)).map((row) => [row.currencyCode, row.rate])
  ).toEqual([["EUR", 0.5]]);
});

describe("updateCurrency", () => {
  /** EUR in the company's group, pinned at 0.8. */
  async function pinnedEuro(f: Company) {
    const { id } = await f.db
      .insertInto("currency")
      .values({ code: "EUR", companyGroupId: f.groupId, createdBy: USER })
      .returning("id")
      .executeTakeFirstOrThrow();
    await addOverride(f, "EUR", 0.8);
    return { currencyId: id, code: "EUR", decimalPlaces: 2 };
  }

  test.for([
    {
      why: "pins a rate that was edited",
      rate: 0.6,
      displayedRate: 0.8,
      pinned: 0.6
    },
    {
      // The rate in effect moved from 0.6 to 0.8 while the form was open.
      why: "pins nothing when the rate is as it was shown, though another is in effect",
      rate: 0.6,
      displayedRate: 0.6,
      pinned: 0.8
    },
    {
      why: "compares the shown rate at the internal scale",
      rate: 0.60000000001,
      displayedRate: 0.6,
      pinned: 0.8
    }
  ])("$why", async ({ rate, displayedRate, pinned }, { company, as }) => {
    const currency = await pinnedEuro(company);

    const result = await updateCurrency(as.employee(RATES), {
      ...currency,
      rate,
      displayedRate
    });

    expect(expectOk(result)).toEqual({ currencyId: currency.currencyId });
    expect((await overridesOf(company)).map((row) => row.rate)).toEqual([
      pinned
    ]);
  });

  test("pins nothing when the edited rate is the one in effect", async ({
    company,
    as
  }) => {
    const currency = await pinnedEuro(company);
    const colleague = await addColleague(company);

    await updateCurrency(as.employee(RATES, { userId: colleague }), {
      ...currency,
      rate: 0.8,
      displayedRate: 0.6
    });

    expect(await overridesOf(company)).toEqual([
      { currencyCode: "EUR", rate: 0.8, createdBy: USER, updatedBy: null }
    ]);
  });

  test("never pins the base currency", async ({ company, as }) => {
    const usd = await company.db
      .selectFrom("currency")
      .select("id")
      .where("companyGroupId", "=", company.groupId)
      .where("code", "=", "USD")
      .executeTakeFirstOrThrow();

    await updateCurrency(as.employee(RATES), {
      currencyId: usd.id,
      code: "USD",
      decimalPlaces: 2,
      rate: 2,
      displayedRate: 1
    });

    expect(await overridesOf(company)).toEqual([]);
  });

  test("saves nothing for another group's currency", async ({
    company,
    otherCompany,
    as
  }) => {
    const currency = await pinnedEuro(otherCompany);

    const result = await updateCurrency(as.employee(RATES), {
      ...currency,
      decimalPlaces: 4,
      rate: 0.6,
      displayedRate: 0.8
    });

    expect(expectRefusal(result)).toMatchObject({ category: "notFound" });
    expect(await overridesOf(company)).toEqual([]);
    expect((await overridesOf(otherCompany)).map((row) => row.rate)).toEqual([
      0.8
    ]);
  });
});
