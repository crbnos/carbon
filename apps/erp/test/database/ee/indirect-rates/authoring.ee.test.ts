// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @edition enterprise
// Runs against the local stack; skipped without one. Entering and reading the
// indirect rates: whose rows a write touches, and what it refuses.

import {
  deleteIndirectPool,
  getIndirectRates,
  INDIRECT_POOL_BASE_PROJECT_ACCOUNT,
  INDIRECT_POOL_IN_USE,
  INDIRECT_RATE_ACTUAL_REFUSED,
  setIndirectRate,
  upsertIndirectPool,
  upsertIndirectPoolAccount
} from "@carbon/ee/indirect-rates.server";
import { describe, expect } from "vitest";
import { postgrestTest } from "../../fixtures/local-supabase";
import {
  PROJECT_TEST_USER as USER,
  projectPostingFixture
} from "../../fixtures/project-posting";

type Fixture = Awaited<ReturnType<typeof projectPostingFixture>>;
type RateType = "Provisional" | "Target" | "Final" | "Actual";
const YEAR = 2026;

/** Two companies whose pools have the same ids. */
async function twoCompanies(
  run: (ours: Fixture, theirs: Fixture) => Promise<void>
) {
  const ours = await projectPostingFixture();
  const theirs = await projectPostingFixture();
  try {
    await run(ours, theirs);
  } finally {
    await ours.cleanup();
    await theirs.cleanup();
  }
}

const addPools = (f: Fixture, ids: string[]) =>
  f.db
    .insertInto("indirectPool")
    .values(
      ids.map((id, index) => ({
        id,
        name: id,
        poolType: "Overhead" as const,
        sequence: index + 1,
        baseType: "Direct Labor Dollars" as const,
        companyId: f.companyId,
        createdBy: USER
      }))
    )
    .execute();

const addRates = (
  f: Fixture,
  rates: {
    poolId: string;
    period: number;
    rateType?: RateType;
    rate?: number;
    fiscalYear?: number;
  }[]
) =>
  f.db
    .insertInto("indirectRate")
    .values(
      rates.map((rate) => ({
        indirectPoolId: rate.poolId,
        fiscalYear: rate.fiscalYear ?? YEAR,
        periodNumber: rate.period,
        rateType: rate.rateType ?? ("Provisional" as const),
        periodRate: rate.rate ?? 0.1,
        ytdRate: rate.rate ?? 0.1,
        baseAmount: 1,
        companyId: f.companyId,
        createdBy: USER
      }))
    )
    .execute();

const ratesOf = (f: Fixture) =>
  f.db
    .selectFrom("indirectRate")
    .select(["periodNumber", "rateType", "periodRate", "ytdRate"])
    .where("companyId", "=", f.companyId)
    .orderBy("rateType")
    .orderBy("periodNumber")
    .execute();

describe("setIndirectRate", () => {
  postgrestTest(
    "replaces the rate from the period on, for one company and rate type",
    (client) =>
      twoCompanies(async (ours, theirs) => {
        const poolId = `${ours.prefix}-pool`;
        for (const f of [ours, theirs]) {
          await addPools(f, [poolId]);
          await addRates(f, [
            { poolId, period: 9 },
            { poolId, period: 11 },
            { poolId, period: 11, rateType: "Target" }
          ]);
        }
        const entry = {
          companyId: ours.companyId,
          userId: USER,
          indirectPoolId: poolId,
          fiscalYear: YEAR,
          fromPeriod: 11,
          rate: 0.28
        };

        const set = await setIndirectRate(client, {
          ...entry,
          rateType: "Provisional"
        });
        expect(set.error).toBeNull();
        const row = (
          periodNumber: number,
          rateType: RateType,
          rate: number
        ) => ({ periodNumber, rateType, periodRate: rate, ytdRate: rate });
        const expected = [
          row(9, "Provisional", 0.1),
          row(11, "Provisional", 0.28),
          row(12, "Provisional", 0.28),
          row(11, "Target", 0.1)
        ];
        expect(await ratesOf(ours)).toEqual(expected);
        expect(await ratesOf(theirs)).toEqual([
          row(9, "Provisional", 0.1),
          row(11, "Provisional", 0.1),
          row(11, "Target", 0.1)
        ]);

        // Only the rate run may write an Actual rate.
        const refused = await setIndirectRate(client, {
          ...entry,
          rateType: "Actual"
        });
        expect(refused.error?.message).toBe(INDIRECT_RATE_ACTUAL_REFUSED);
        expect(await ratesOf(ours)).toEqual(expected);
      })
  );
});

postgrestTest(
  "getIndirectRates reads every rate of one company's year, past the API's row cap",
  (client) =>
    twoCompanies(async (ours, theirs) => {
      // 27 pools x 12 periods x 4 rate types: 1,296 rows, over a cap of 1,000.
      const pools = [...Array(27).keys()].map((n) => `${ours.prefix}-${n}`);
      const year = pools.flatMap((poolId) =>
        [...Array(12).keys()].flatMap((period) =>
          (["Actual", "Final", "Provisional", "Target"] as const).map(
            (rateType) => ({ poolId, period: period + 1, rateType })
          )
        )
      );
      await addPools(ours, pools);
      await addRates(ours, year);
      await addRates(ours, [{ ...year[0]!, fiscalYear: YEAR - 1 }]);
      await addPools(theirs, pools);
      await addRates(theirs, [{ ...year[0]! }]);

      const result = await getIndirectRates(client, {
        companyId: ours.companyId,
        fiscalYear: YEAR
      });

      expect(result.error).toBeNull();
      const read = (result.data ?? []).map((rate) =>
        [
          rate.companyId,
          rate.fiscalYear,
          rate.indirectPoolId,
          rate.periodNumber,
          rate.rateType
        ].join()
      );
      expect(read.sort()).toEqual(
        year
          .map((rate) =>
            [
              ours.companyId,
              YEAR,
              rate.poolId,
              rate.period,
              rate.rateType
            ].join()
          )
          .sort()
      );
    })
);

describe("indirect pools", () => {
  const exists = async (f: Fixture, id: string) =>
    Boolean(
      await f.db
        .selectFrom("indirectPool")
        .select("id")
        .where("id", "=", id)
        .where("companyId", "=", f.companyId)
        .executeTakeFirst()
    );

  postgrestTest(
    "deletes one company's unused pool, and refuses one with a rate",
    (client) =>
      twoCompanies(async (ours, theirs) => {
        const [unused, used] = [
          `${ours.prefix}-unused`,
          `${ours.prefix}-used`
        ];
        for (const f of [ours, theirs]) await addPools(f, [unused, used]);
        await addRates(ours, [{ poolId: used, period: 1 }]);
        // Another company's rates do not hold our pool.
        await addRates(theirs, [{ poolId: unused, period: 1 }]);
        const remove = (id: string) =>
          deleteIndirectPool(client, { id, companyId: ours.companyId });

        expect((await remove(used)).error?.message).toBe(INDIRECT_POOL_IN_USE);
        expect((await remove(unused)).error).toBeNull();
        expect(await exists(ours, used)).toBe(true);
        expect(await exists(ours, unused)).toBe(false);
        expect(await exists(theirs, unused)).toBe(true);
      })
  );

  postgrestTest("edits one company's pool only", (client) =>
    twoCompanies(async (ours, theirs) => {
      const id = `${ours.prefix}-pool`;
      for (const f of [ours, theirs]) await addPools(f, [id]);

      const result = await upsertIndirectPool(client, {
        id,
        companyId: ours.companyId,
        userId: USER,
        name: "Fringe",
        poolType: "Fringe",
        sequence: 1,
        baseType: "Total Labor Dollars",
        appliesToProjects: true,
        offsetAbsorbedOverhead: false,
        active: true
      });

      expect(result.error).toBeNull();
      const names = async (f: Fixture) =>
        (
          await f.db
            .selectFrom("indirectPool")
            .select("name")
            .where("companyId", "=", f.companyId)
            .execute()
        ).map((pool) => pool.name);
      expect(await names(ours)).toEqual(["Fringe"]);
      expect(await names(theirs)).toEqual([id]);
    })
  );

  postgrestTest(
    "refuses a project account as a pool's base, and takes it as a cost",
    (client) =>
      twoCompanies(async (ours) => {
        const indirectPoolId = `${ours.prefix}-pool`;
        await addPools(ours, [indirectPoolId]);
        const add = (accountId: string, role: "Base" | "Cost") =>
          upsertIndirectPoolAccount(client, {
            companyId: ours.companyId,
            userId: USER,
            indirectPoolId,
            accountId,
            role
          });

        for (const key of ["project-expense", "project-wip"]) {
          expect(
            (await add(ours.account(key), "Base")).error?.message
          ).toBe(INDIRECT_POOL_BASE_PROJECT_ACCOUNT);
        }
        expect(
          (await add(ours.account("project-expense"), "Cost")).error
        ).toBeNull();
        expect((await add(ours.account("misc"), "Base")).error).toBeNull();
      })
  );
});
