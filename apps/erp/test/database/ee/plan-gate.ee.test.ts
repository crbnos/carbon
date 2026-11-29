// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. The plan gate on Carbon
// Cloud, the one edition where it reads the company's plan.

import { companyHasFeature } from "@carbon/ee/plan.server";
import { vi } from "vitest";
import { createCompany } from "../fixtures/company";
import { expect, test } from "../test";

// `@carbon/env` reads these as it loads, so they are set before any import.
vi.hoisted(() => {
  vi.stubEnv("CARBON_EDITION", "cloud");
  vi.stubEnv("STRIPE_BYPASS_COMPANY_IDS", "");
});

test("companyHasFeature answers by each company's own plan, or by its Carbon owner, whatever the caller's client may read", async ({
  client,
  db
}) => {
  const companies = await Promise.all([
    createCompany(db),
    createCompany(db),
    createCompany(db),
    createCompany(db)
  ]);
  const [partner, starter, none, carbonOwned] = companies as [
    (typeof companies)[0],
    (typeof companies)[0],
    (typeof companies)[0],
    (typeof companies)[0]
  ];
  const owners = {
    customer: `${partner.prefix}-customer-owner`,
    carbon: `${partner.prefix}-carbon-owner`
  };

  await db
    .insertInto("user")
    .values([
      {
        id: owners.customer,
        email: `${owners.customer}@example.com`,
        firstName: "A",
        lastName: "B"
      },
      {
        id: owners.carbon,
        email: `${owners.carbon}@carbon.ms`,
        firstName: "A",
        lastName: "B"
      }
    ])
    .execute();
  for (const f of [starter, none]) {
    await db
      .updateTable("companyGroup")
      .set({ ownerId: owners.customer })
      .where("id", "=", f.groupId)
      .execute();
  }
  await db
    .updateTable("companyGroup")
    .set({ ownerId: owners.carbon })
    .where("id", "=", carbonOwned.groupId)
    .execute();
  await db
    .insertInto("companyPlan")
    .values([
      {
        id: partner.companyId,
        planId: "PARTNER-300",
        subscriptionStartDate: "2026-01-01"
      },
      {
        id: starter.companyId,
        planId: "STARTER",
        subscriptionStartDate: "2026-01-01"
      }
    ])
    .execute();

  // An API key's client cannot read the plan row: the gate must not ask it.
  const callerThatReadsNothing = {} as never;
  const hasMcp = (f: { companyId: string }) =>
    companyHasFeature(callerThatReadsNothing, f.companyId, {
      feature: "MCP"
    });
  expect(
    await Promise.all([partner, starter, none, carbonOwned].map(hasMcp))
  ).toEqual([true, false, false, true]);
});
