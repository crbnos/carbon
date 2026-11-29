// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.

import { describe, expect } from "vitest";
import { createFiscalYearPeriods } from "~/modules/accounting/accounting.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { clientRefusing, twoCompanyTest } from "./two-companies";

const ACCOUNTING = { accounting: "all" } as const;

const periodsOf = (f: Fixture) =>
  f.db
    .selectFrom("accountingPeriod")
    .select(["id", "periodNumber"])
    .where("companyId", "=", f.companyId)
    .where("fiscalYear", "=", 2026)
    .orderBy("periodNumber")
    .execute();

async function fiscalYear(f: Fixture) {
  await seed(f, (trx) =>
    trx
      .insertInto("fiscalYearSettings")
      .values({
        companyId: f.companyId,
        startMonth: "January",
        taxStartMonth: "January",
        updatedBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
}

describe("creating a fiscal year's periods", () => {
  twoCompanyTest("answers the ids of the periods it created", async ({ ours, as }) => {
    await fiscalYear(ours);
    const create = () =>
      createFiscalYearPeriods(as.employee(ACCOUNTING), { fiscalYear: 2026 });

    const first = await create();
    const periods = await periodsOf(ours);
    expect(periods.map((period) => period.periodNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
    ]);
    expect([...first.data!.ids].sort()).toEqual(
      periods.map((period) => period.id).sort()
    );

    await seed(ours, (trx) =>
      trx
        .deleteFrom("accountingPeriod")
        .where("companyId", "=", ours.companyId)
        .where("periodNumber", ">", 10)
        .execute()
    );
    const second = await create();
    expect([...second.data!.ids].sort()).toEqual(
      (await periodsOf(ours))
        .filter((period) => period.periodNumber! > 10)
        .map((period) => period.id)
        .sort()
    );
  });

  // A failed read of the start month must not start the year in January.
  twoCompanyTest("creates none when its settings cannot be read", async ({ ours, as }) => {
    await fiscalYear(ours);
    const refusing = clientRefusing(
      ({ path }) => path === "fiscalYearSettings"
    );

    const result = await createFiscalYearPeriods(
      as.employee(ACCOUNTING, { caller: refusing, system: refusing }),
      { fiscalYear: 2026 }
    );

    expect(result.error).not.toBeNull();
    expect(await periodsOf(ours)).toEqual([]);
  });
});
