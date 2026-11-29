// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

import { unitOfMeasureCatalog } from "@carbon/database/units-of-measure";
import { seedCompany } from "~/modules/settings/settings.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { testId } from "./fixtures/database";
import { expect, test } from "./test";

test("seeds a company inserted without a group, as creating a company does", async ({
  transaction: { db }
}) => {
  const prefix = testId();
  const companyId = `${prefix}-company`;
  const userId = `${prefix}-user`;

  // A signed-up user: the seed adds the company to its permissions.
  await db
    .insertInto("user")
    .values({
      id: userId,
      email: `${prefix}@example.com`,
      firstName: "Seed",
      lastName: "Test"
    })
    .execute();
  await db
    .insertInto("userPermission")
    .values({ id: userId, permissions: {} })
    .execute();
  await db
    .insertInto("company")
    .values({
      id: companyId,
      name: prefix,
      baseCurrencyCode: "USD",
      timezone: "America/New_York"
    })
    .execute();
  const handles = { db: db, companyId, userId };

  // Any other posting refuses a company with no group, as our bug.
  const other = await invokePosting(
    handles,
    "test-posting",
    {},
    async () => "ran"
  );
  expect(other.error).toMatchObject({ status: 500 });

  const seeded = await invokePosting(
    handles,
    "seed-company",
    { identityOnly: false },
    seedCompany
  );
  expect(seeded).toEqual({ data: { success: true }, error: null });

  const company = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  expect(company.companyGroupId).toEqual(expect.any(String));
});

// Country decides; with no country, the base currency does.
const MEASUREMENT = [
  { countryCode: "NO", baseCurrencyCode: "NOK", metric: true },
  { countryCode: "US", baseCurrencyCode: "USD", metric: false },
  { countryCode: "PR", baseCurrencyCode: "USD", metric: false },
  { countryCode: "EC", baseCurrencyCode: "USD", metric: true },
  { countryCode: null, baseCurrencyCode: "EUR", metric: true },
  { countryCode: null, baseCurrencyCode: "USD", metric: false }
];

test.for(MEASUREMENT)(
  "seeds every standard unit, $measures: those of its measurement system active",
  async (
    { countryCode, baseCurrencyCode, metric },
    { transaction: { db } }
  ) => {
    const prefix = testId();
    const companyId = `${prefix}-company`;
    const userId = `${prefix}-user`;

    await db
      .insertInto("user")
      .values({
        id: userId,
        email: `${prefix}@example.com`,
        firstName: "Seed",
        lastName: "Test"
      })
      .execute();
    await db
      .insertInto("userPermission")
      .values({ id: userId, permissions: {} })
      .execute();
    await db
      .insertInto("company")
      .values({
        id: companyId,
        name: prefix,
        countryCode,
        baseCurrencyCode,
        timezone: "UTC"
      })
      .execute();
    const seeded = await invokePosting(
      { db: db, companyId, userId },
      "seed-company",
      { identityOnly: false },
      seedCompany
    );
    expect(seeded.error).toBeNull();

    const settings = await db
      .selectFrom("companySettings")
      .select("useMetric")
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow();
    expect(settings.useMetric).toBe(metric);

    const units = await db
      .selectFrom("unitOfMeasure")
      .select(["code", "active"])
      .where("companyId", "=", companyId)
      .execute();
    const active = new Map(units.map((u) => [u.code, u.active]));
    expect([...active.keys()].sort()).toEqual(
      unitOfMeasureCatalog.map((u) => u.code).sort()
    );
    expect(active.get("EA")).toBe(true);
    expect(active.get("kg")).toBe(metric);
    expect(active.get("m2")).toBe(metric);
    expect(active.get("LB")).toBe(!metric);
    expect(active.get("INCH")).toBe(!metric);
    // Meter and Liter were in every company's list before.
    expect(active.get("m")).toBe(true);
    expect(active.get("L")).toBe(true);
  }
);
