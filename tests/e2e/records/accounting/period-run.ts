// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord, type RecordContext } from "@carbon/testing/helpers";

/** What a depreciation and a revenue recognition run have alike. */
const runActions = (page: string, { app, ui }: RecordContext) => ({
  async recalculate() {
    await app.goto(page);
    await ui.press("Recalculate");
    await ui.press("Recalculate", { saves: true });
  },
  async post() {
    await app.goto(page);
    await ui.press("Post", { saves: true });
  },
  /** It is a draft again. */
  async reverse() {
    await app.goto(page);
    await ui.press("More options");
    await ui.press("Reverse Run");
    await ui.press("Reverse Run", { saves: true });
  },
  async delete() {
    await app.goto(page);
    await ui.press("More options");
    await ui.press("Delete");
    await ui.press("Delete", { saves: true });
  },
  assert: {
    async hasStatus(status: string) {
      await app.goto(page);
      await ui.status().sees(status);
    },
    /** Its Post is refused, saying `reason`, and it stays a draft. */
    async cannotPost(reason: RegExp) {
      await app.goto(page);
      await ui.press("Post", { saves: true });
      await ui.sees(reason);
      await ui.status().sees("Draft");
    },
    /** It has a row of the document named so: a lease. */
    async lists(document: string) {
      await app.goto(page);
      await ui.sees(document);
    }
  }
});

export const depreciationRun = defineRecord({
  name: "depreciationRun",

  /** A draft run for the period the page proposes, the company's month. */
  async create({ app, ui }) {
    await app.goto("/x/accounting/depreciation-runs");
    await ui.press("New Run");
    await ui.press("Create Run", { saves: true });
    return { id: await ui.recordId("depreciation-run") };
  },

  actions: (run, context) =>
    runActions(`/x/depreciation-run/${run.id}`, context)
});

export const revenueRun = defineRecord({
  name: "revenueRun",

  /** For the month `date` is in. */
  async create({ app, ui }, { date }: { date: string }) {
    await app.goto("/x/accounting/revenue-recognition-runs");
    await ui.press("New Run");
    await ui.type("Period end", date);
    await ui.press("Create Run", { saves: true });
    return { id: await ui.recordId("revenue-recognition-run") };
  },

  actions: (run, context) =>
    runActions(`/x/revenue-recognition-run/${run.id}`, context)
});

export const leaseRun = defineRecord({
  name: "leaseRun",

  /** For the month `date` is in. */
  async create({ app, ui }, { date }: { date: string }) {
    await app.goto("/x/accounting/lease-runs");
    await ui.press("New Run");
    await ui.type("Period end", date);
    await ui.press("Create Run", { saves: true });
    return { id: await ui.recordId("revenue-recognition-run") };
  },

  actions: (run, context) =>
    runActions(`/x/revenue-recognition-run/${run.id}`, context)
});
