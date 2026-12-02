// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord, type RecordContext } from "@carbon/testing/helpers";
import { monthStart } from "../made-up.ts";

/** What a depreciation and a revenue recognition run have alike. */
const runActions = (page: string, { app, ui }: RecordContext) => ({
  async recalculate() {
    await app.open(page);
    await ui.press("Recalculate");
    await ui.press("Recalculate", { saves: true });
  },
  async post() {
    await app.open(page);
    await ui.press("Post", { saves: true });
  },
  /** It is a draft again. */
  async reverse() {
    await app.open(page);
    await ui.press("More options");
    await ui.press("Reverse Run");
    await ui.press("Reverse Run", { saves: true });
  },
  async delete() {
    await app.open(page);
    await ui.press("More options");
    await ui.press("Delete");
    await ui.press("Delete", { saves: true });
  },
  assert: {
    async hasStatus(status: string) {
      await app.open(page);
      await ui.status().sees(status);
    }
  }
});

export const depreciationRun = defineRecord({
  name: "depreciationRun",

  /** The demo company's draft, of the month before it was set up: no other
   *  can be made beside it. */
  async create({ app, ui }) {
    await app.open("/x/accounting/depreciation-runs");
    await ui.named("DR000001").tap();
    return {
      id: await ui.recordId("depreciation-run"),
      /** The first day of the month it depreciates. */
      monthStart: monthStart(await ui.read("Period End"))
    };
  },

  actions: (run, context) =>
    runActions(`/x/depreciation-run/${run.id}`, context)
});

export const revenueRun = defineRecord({
  name: "revenueRun",

  /** For the month `date` is in. */
  async create({ app, ui }, { date }: { date: string }) {
    await app.open("/x/accounting/revenue-recognition-runs");
    await ui.press("New Run");
    await ui.type("Period end", date);
    await ui.press("Create Run", { saves: true });
    return { id: await ui.recordId("revenue-recognition-run") };
  },

  actions: (run, context) =>
    runActions(`/x/revenue-recognition-run/${run.id}`, context)
});
