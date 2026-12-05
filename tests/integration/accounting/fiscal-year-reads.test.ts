// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
import { expectRefusal } from "@carbon/testing/result";
import { clientRefusing } from "@tests/helpers/callers";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { createFiscalYearPeriods } from "~/modules/accounting/accounting.server";

const ACCOUNTING = { accounting: "all" } as const;

const periodsOf = (company: Company) =>
  company.db
    .selectFrom("accountingPeriod")
    .select(["id", "periodNumber"])
    .where("companyId", "=", company.companyId)
    .where("fiscalYear", "=", 2026)
    .orderBy("periodNumber")
    .execute();

async function fiscalYear(company: Company) {
  await seed(company, (trx) =>
    trx
      .insertInto("fiscalYearSettings")
      .values({
        companyId: company.companyId,
        startMonth: "January",
        taxStartMonth: "January",
        updatedBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
}

describe("creating a fiscal year's periods", () => {
  test("answers the ids of the periods it created", async ({ as, company }) => {
    await fiscalYear(company);
    const create = () =>
      createFiscalYearPeriods(as.employee(ACCOUNTING), { fiscalYear: 2026 });

    const first = await create();
    const periods = await periodsOf(company);
    expect(periods.map((period) => period.periodNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
    ]);
    expect([...first.unwrap()!.ids].sort()).toEqual(
      periods.map((period) => period.id).sort()
    );

    await seed(company, (trx) =>
      trx
        .deleteFrom("accountingPeriod")
        .where("companyId", "=", company.companyId)
        .where("periodNumber", ">", 10)
        .execute()
    );
    const second = await create();
    expect([...second.unwrap()!.ids].sort()).toEqual(
      (await periodsOf(company))
        .filter((period) => period.periodNumber! > 10)
        .map((period) => period.id)
        .sort()
    );
  });

  // A failed read of the start month must not start the year in January.
  test("creates none when its settings cannot be read", async ({
    as,
    company
  }) => {
    await fiscalYear(company);
    const refusing = clientRefusing(
      ({ path }) => path === "fiscalYearSettings"
    );

    const result = await createFiscalYearPeriods(
      as.employee(ACCOUNTING, { caller: refusing, system: refusing }),
      { fiscalYear: 2026 }
    );

    expect(expectRefusal(result)).toMatchObject({
      category: "internal",
      cause: { message: "refused" }
    });
    expect(await periodsOf(company)).toEqual([]);
  });
});
