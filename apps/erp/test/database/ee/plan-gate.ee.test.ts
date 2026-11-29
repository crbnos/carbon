// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. The plan gate on Carbon
// Cloud, the one edition where it reads the company's plan.

import { companyHasFeature } from "@carbon/ee/plan.server";
import { expect, vi } from "vitest";
import { alwaysPostFixture } from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";
import { removeTestRows } from "../fixtures/local-database";

// `@carbon/env` reads these as it loads, so they are set before any import.
vi.hoisted(() => {
  vi.stubEnv("CARBON_EDITION", "cloud");
  vi.stubEnv("STRIPE_BYPASS_COMPANY_IDS", "");
});

postgrestTest(
  "companyHasFeature answers by each company's own plan, or by its Carbon owner, whatever the caller's client may read",
  async () => {
    const companies = await Promise.all([
      alwaysPostFixture(),
      alwaysPostFixture(),
      alwaysPostFixture(),
      alwaysPostFixture()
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
    const { db } = partner;
    try {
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
    } finally {
      for (const f of [starter, none, carbonOwned]) await f.cleanup();
      await removeTestRows(db, async (trx) => {
        await trx
          .updateTable("companyGroup")
          .set({ ownerId: null })
          .where("id", "in", companies.map((f) => f.groupId))
          .execute();
        await trx
          .deleteFrom("user")
          .where("id", "in", Object.values(owners))
          .execute();
      });
      await partner.cleanup();
    }
  }
);
