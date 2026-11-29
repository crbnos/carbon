// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. Five
// screens that bypass RLS filter on the location `resolveLocationId` returns,
// with no company predicate of their own (`get_jobs_by_date_range`,
// `get_unscheduled_jobs`, `get_active_job_operations_by_location`, the
// `workCenters` reads): it must belong to the caller's company.

import { sql } from "kysely";
import { expect } from "vitest";
import { resolveLocationId } from "~/modules/shared/shared.service";
import { seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

twoCompanyTest("a ?location= is taken only from the caller's company; any other falls back", async ({ ours, theirs, client }) => {
  const resolve = (location?: string) =>
    resolveLocationId(client, new Request("https://erp.test/x/priority/dates"), {
      searchParams: new URLSearchParams(location ? { location } : {}),
      userId: USER,
      companyId: ours.companyId,
      onDefaultsError: "/x/production",
      onNoLocations: "/x/production"
    });

  expect(await resolve(ours.otherLocationId)).toBe(ours.otherLocationId);
  // With no default, the company's first location.
  expect(await resolve()).toBe(ours.locationId);
  expect(await resolve(theirs.locationId)).toBe(ours.locationId);

  // The user's default is the location of their job.
  await seed(ours, async (trx) => {
    // No triggers: an employee wants the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeJob")
      .values({
        id: USER,
        companyId: ours.companyId,
        locationId: ours.otherLocationId
      })
      .execute();
  });
  expect(await resolve()).toBe(ours.otherLocationId);
  expect(await resolve(theirs.locationId)).toBe(ours.otherLocationId);
  expect(await resolve("no-such-location")).toBe(ours.otherLocationId);
});
