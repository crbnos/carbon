// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Five
// screens that bypass RLS filter on the location `resolveLocationId` returns,
// with no company predicate of their own (`get_jobs_by_date_range`,
// `get_unscheduled_jobs`, `get_active_job_operations_by_location`, the
// `workCenters` reads): it must belong to the caller's company.

import { seed, USER } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import { resolveLocationId } from "~/modules/shared/shared.service";

test("a ?location= is taken only from the caller's company; any other falls back", async ({
  client,
  company,
  otherCompany
}) => {
  const resolve = (location?: string) =>
    resolveLocationId(
      client,
      new Request("https://erp.test/x/priority/dates"),
      {
        searchParams: new URLSearchParams(location ? { location } : {}),
        userId: USER,
        companyId: company.companyId,
        onDefaultsError: "/x/production",
        onNoLocations: "/x/production"
      }
    );

  expect(await resolve(company.otherLocationId)).toBe(company.otherLocationId);
  // With no default, the company's first location.
  expect(await resolve()).toBe(company.locationId);
  expect(await resolve(otherCompany.locationId)).toBe(company.locationId);

  // The user's default is the location of their job.
  await seed({ db: fixtureDatabase(company.db) }, async (trx) => {
    // No triggers: an employee wants the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeJob")
      .values({
        id: USER,
        companyId: company.companyId,
        locationId: company.otherLocationId
      })
      .execute();
  });
  expect(await resolve()).toBe(company.otherLocationId);
  expect(await resolve(otherCompany.locationId)).toBe(company.otherLocationId);
  expect(await resolve("no-such-location")).toBe(company.otherLocationId);
});
