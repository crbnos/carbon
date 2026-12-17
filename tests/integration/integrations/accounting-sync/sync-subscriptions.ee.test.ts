// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Which changes an accounting provider's outbound sync of one company listens to.

import {
  ensureProviderSubscriptions,
  ProviderID,
  REQUIRED_SYNC_SUBSCRIPTIONS
} from "@carbon/ee/accounting";
import { quickbooksOnInstall } from "@carbon/ee/quickbooks/hooks.server";
import {
  AUTH_FAILURE_DISABLE_THRESHOLD,
  recordIntegrationAuthFailure
} from "@packages/jobs/src/inngest/functions/integrations/accounting-auth-failure";
import { type Company } from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";

const subscriptions = (company: Company, name: string) =>
  company.db
    .selectFrom("eventSystemSubscription")
    .select(["id", "name", "table", "handlerType", "config", "active"])
    .where("companyId", "=", company.companyId)
    .where("name", "=", name)
    .orderBy("table")
    .execute();

const add = (company: Company, name: string, table: string) =>
  company.db
    .insertInto("eventSystemSubscription")
    .values({
      name,
      table,
      companyId: company.companyId,
      operations: ["UPDATE"],
      handlerType: "SYNC",
      config: JSON.stringify({})
    })
    .execute();

test("ensureProviderSubscriptions leaves one provider of one company listening to exactly the required tables", async ({
  client,
  company,
  otherCompany
}) => {
  await add(company, "rillet-sync", "address");
  await add(company, "webhook", "address");
  await add(otherCompany, "rillet-sync", "address");
  const otherBefore = await subscriptions(otherCompany, "rillet-sync");
  const webhookBefore = await subscriptions(company, "webhook");

  const first = await ensureProviderSubscriptions(
    client,
    company.companyId,
    ProviderID.RILLET
  );

  expect(first.removed).toEqual(["address"]);
  const rows = await subscriptions(company, "rillet-sync");
  expect(rows.map((row) => row.table).sort()).toEqual(
    REQUIRED_SYNC_SUBSCRIPTIONS[ProviderID.RILLET].map((s) => s.table).sort()
  );
  for (const row of rows) {
    expect(row).toMatchObject({
      handlerType: "SYNC",
      config: { provider: ProviderID.RILLET },
      active: true
    });
  }
  expect(await subscriptions(company, "webhook")).toEqual(webhookBefore);
  expect(await subscriptions(otherCompany, "rillet-sync")).toEqual(otherBefore);
});

test("ensureProviderSubscriptions keeps the rows of a converged install", async ({
  client,
  company
}) => {
  await ensureProviderSubscriptions(client, company.companyId, ProviderID.XERO);
  const before = await subscriptions(company, "xero-sync");

  const again = await ensureProviderSubscriptions(
    client,
    company.companyId,
    ProviderID.XERO
  );

  expect(again.removed).toEqual([]);
  expect(await subscriptions(company, "xero-sync")).toEqual(before);
});

// The subscriptions of a disabled connection kept posted documents calling the
// provider with the dead grant.
test("a connection disabled for failed sign-ins listens to nothing until it is connected again", async ({
  client,
  company,
  otherCompany
}) => {
  for (const { db, companyId } of [company, otherCompany]) {
    await db
      .insertInto("companyIntegration")
      .values({ id: "quickbooks", companyId, active: true, metadata: "{}" })
      .execute();
    await quickbooksOnInstall(companyId);
  }
  const connected = await subscriptions(company, "quickbooks-sync");
  const otherBefore = await subscriptions(otherCompany, "quickbooks-sync");

  const outcomes: string[] = [];
  for (let i = 0; i < AUTH_FAILURE_DISABLE_THRESHOLD; i++) {
    outcomes.push(
      await recordIntegrationAuthFailure(client, {
        companyId: company.companyId,
        providerId: ProviderID.QUICKBOOKS,
        recipientId: "configurer"
      })
    );
  }

  expect(outcomes.at(-1)).toBe("deactivated");
  expect(
    await company.db
      .selectFrom("companyIntegration")
      .select("active")
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ active: false });
  expect(
    receivedEvents({ companyId: company.companyId }).map(
      (event) => event.data.title
    )
  ).toEqual([
    "Accounting integration disconnected",
    "Accounting integration disabled"
  ]);
  expect(await subscriptions(company, "quickbooks-sync")).toEqual([]);
  expect(await subscriptions(otherCompany, "quickbooks-sync")).toEqual(
    otherBefore
  );

  // What the OAuth callback runs once the new grant is stored.
  await quickbooksOnInstall(company.companyId);
  const reconnected = await subscriptions(company, "quickbooks-sync");
  expect(reconnected.map((row) => row.table)).toEqual(
    connected.map((row) => row.table)
  );
});
