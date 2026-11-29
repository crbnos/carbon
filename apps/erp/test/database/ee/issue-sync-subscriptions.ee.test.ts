// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. Which changes a Linear
// or Jira install of one company listens to.

import { ensureIssueSyncSubscriptions } from "@carbon/ee/issue-sync.server";
import { type Company } from "../fixtures/company";
import { expect, test } from "../test";

const subscriptions = (company: Company) =>
  company.db
    .selectFrom("eventSystemSubscription")
    .select(["name", "table", "operations", "handlerType", "config", "active"])
    .where("companyId", "=", company.companyId)
    .where("handlerType", "=", "ISSUE_SYNC")
    .orderBy("name")
    .orderBy("table")
    .execute();

/** A subscription to a table the sync no longer listens to. */
const addStale = (company: Company, name: string) =>
  company.db
    .insertInto("eventSystemSubscription")
    .values({
      name,
      table: "job",
      companyId: company.companyId,
      operations: ["UPDATE"],
      handlerType: "ISSUE_SYNC",
      config: JSON.stringify({})
    })
    .execute();

test("ensureIssueSyncSubscriptions leaves one tracker of one company listening to exactly the synced tables", async ({
  client,
  company,
  otherCompany
}) => {
  await addStale(company, "linear-issue-sync");
  await addStale(company, "jira-issue-sync");
  await addStale(otherCompany, "linear-issue-sync");
  const before = await subscriptions(otherCompany);

  const first = await ensureIssueSyncSubscriptions(
    client,
    company.companyId,
    "linear"
  );
  const again = await ensureIssueSyncSubscriptions(
    client,
    company.companyId,
    "linear"
  );

  expect(first.removed).toEqual(["job"]);
  expect(again.removed).toEqual([]);
  const linear = (table: string) => ({
    name: "linear-issue-sync",
    table,
    operations: ["UPDATE", "DELETE"],
    handlerType: "ISSUE_SYNC",
    config: { tracker: "linear" },
    active: true
  });
  expect(await subscriptions(company)).toEqual([
    expect.objectContaining({ name: "jira-issue-sync", table: "job" }),
    linear("changeOrderActionTask"),
    linear("nonConformanceActionTask"),
    linear("projectElement")
  ]);
  expect(await subscriptions(otherCompany)).toEqual(before);
});
