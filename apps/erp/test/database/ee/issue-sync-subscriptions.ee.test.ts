// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. Which changes a Linear
// or Jira install of one company listens to.

import { ensureIssueSyncSubscriptions } from "@carbon/ee/issue-sync.server";
import { expect } from "vitest";
import { alwaysPostFixture, type Fixture } from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

const subscriptions = (f: Fixture) =>
  f.db
    .selectFrom("eventSystemSubscription")
    .select(["name", "table", "operations", "handlerType", "config", "active"])
    .where("companyId", "=", f.companyId)
    .where("handlerType", "=", "ISSUE_SYNC")
    .orderBy("name")
    .orderBy("table")
    .execute();

/** A subscription to a table the sync no longer listens to. */
const addStale = (f: Fixture, name: string) =>
  f.db
    .insertInto("eventSystemSubscription")
    .values({
      name,
      table: "job",
      companyId: f.companyId,
      operations: ["UPDATE"],
      handlerType: "ISSUE_SYNC",
      config: JSON.stringify({})
    })
    .execute();

postgrestTest(
  "ensureIssueSyncSubscriptions leaves one tracker of one company listening to exactly the synced tables",
  async (client) => {
    const [ours, theirs] = await Promise.all([
      alwaysPostFixture(),
      alwaysPostFixture()
    ]);
    try {
      await addStale(ours, "linear-issue-sync");
      await addStale(ours, "jira-issue-sync");
      await addStale(theirs, "linear-issue-sync");
      const before = await subscriptions(theirs);

      const first = await ensureIssueSyncSubscriptions(
        client,
        ours.companyId,
        "linear"
      );
      const again = await ensureIssueSyncSubscriptions(
        client,
        ours.companyId,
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
      expect(await subscriptions(ours)).toEqual([
        expect.objectContaining({ name: "jira-issue-sync", table: "job" }),
        linear("changeOrderActionTask"),
        linear("nonConformanceActionTask"),
        linear("projectElement")
      ]);
      expect(await subscriptions(theirs)).toEqual(before);
    } finally {
      await ours.cleanup();
      await theirs.cleanup();
    }
  }
);
