// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Every ICE schedule against the local database: each reader runs its SQL,
// and Schedules A, B, G and H read the seeded values back.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createBillingCompany } from "@tests/helpers/project-billing";

import { ICE_SCHEDULES } from "@carbon/ee/indirect-rates";
import { buildIceSchedule } from "@carbon/ee/indirect-rates.server";
import { expect, test } from "@tests/helpers/test";

// Read only by the plan check, which an enterprise company skips.
const client = {} as SupabaseClient;

test("every ICE schedule reads its year, and A, B, G and H show the seeded values", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  await company.addAccounting();
  const project = await company.addProject("ice", "ICE");
  await db
    .updateTable("project")
    .set({ costObjective: "Direct" })
    .where("id", "=", project.projectId)
    .where("companyId", "=", company.companyId)
    .execute();
  await company.addContract({
    key: "ice",
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Cost Plus"
  });
  const [wip] = await company.addJournalLines([
    { account: "wip", amount: 10000 }
  ]);
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.rootId,
      costType: "Labor",
      amount: 10000,
      quantity: 100,
      journalLineId: wip
    }
  ]);

  const pool = await db
    .insertInto("indirectPool")
    .values({
      name: "Overhead",
      poolType: "Overhead",
      sequence: 1,
      baseType: "Direct Labor Dollars",
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("indirectRate")
    .values({
      indirectPoolId: pool.id,
      fiscalYear: 2026,
      periodNumber: 2,
      rateType: "Actual",
      periodRate: 0.5,
      ytdRate: 0.5,
      poolCost: 5000,
      unallowableCost: 0,
      baseAmount: 10000,
      companyId: company.companyId,
      createdBy: company.userId
    })
    .execute();
  await db
    .insertInto("indirectExpenseStatement")
    .values({
      indirectPoolId: pool.id,
      fiscalYear: 2026,
      periodNumber: 2,
      lineType: "Account",
      accountId: company.account("expense"),
      amount: 5600,
      unallowableAmount: 600,
      companyId: company.companyId,
      createdBy: company.userId
    })
    .execute();

  const tables = new Map<
    string,
    Awaited<ReturnType<typeof buildIceSchedule>>
  >();
  for (const schedule of ICE_SCHEDULES) {
    tables.set(
      schedule,
      await buildIceSchedule(db, client, {
        companyId: company.companyId,
        fiscalYear: 2026,
        schedule
      })
    );
  }

  expect(tables.get("A")?.rows).toEqual([
    ["Overhead", "Overhead", "Direct Labor Dollars", 10000, 5000, 0.5]
  ]);
  // Overhead is not a G&A pool: Schedule C lists its expenses, B none.
  expect(tables.get("B")?.rows).toEqual([]);
  expect(tables.get("C")?.rows).toEqual([
    ["Overhead", "", expect.stringContaining("expense"), 5600, 600, 5000]
  ]);
  expect(tables.get("E")?.rows).toEqual([["Overhead", "Labor", 10000]]);
  expect(tables.get("G")?.rows.at(-1)).toEqual(["Difference", 0]);
  expect(tables.get("H")?.rows).toEqual([
    ["CON-ice", expect.any(String), 10000, 0, 0, 0, 10000, 5000, 15000]
  ]);
  expect(tables.get("I")?.rows).toEqual([
    ["CON-ice", 15000, 0, 15000, 0, 15000]
  ]);
  expect(tables.get("K")?.rows).toEqual([]);
  expect(tables.get("L")?.rows).toEqual([]);
});
