// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord } from "@carbon/testing/helpers";
import { fullMonthOf, inDays } from "../made-up.ts";
import { depreciationRun } from "./period-run.ts";

const DEPRECIATION_TASK = "Post depreciation runs covering the period";

/** The close checklist of the company's current month. */
export const periodClose = defineRecord({
  name: "periodClose",

  /** Opens it from the list of periods; the checklist is the period's own. */
  async create({ app, ui }) {
    await app.goto("/x/accounting/periods");
    await ui.press(fullMonthOf(inDays(0)));
    return { id: await ui.recordId("accounting/periods") };
  },

  actions: (period, context) => {
    const { app, ui } = context;
    const page = `/x/accounting/periods/${period.id}/close`;
    const depreciation = () => ui.in("row", { holding: DEPRECIATION_TASK });
    return {
      /** The Draft run its depreciation task waits on, by its link. */
      async draftDepreciationRun() {
        await app.goto(page);
        const link = await depreciation().named("Post draft run").innerText();
        await depreciation().press(link.trim());
        const id = await ui.recordId("depreciation-run");
        return bindRecord(depreciationRun, { id }, context);
      },
      /** Makes the run its depreciation task asks for. */
      async createDepreciationRun() {
        await app.goto(page);
        await depreciation().press("Create Run", { saves: true });
        const id = await ui.recordId("depreciation-run");
        return bindRecord(depreciationRun, { id }, context);
      },
      assert: {
        /** Its depreciation task says assets are due, and for how much. */
        async hasDepreciationDue() {
          await app.goto(page);
          await depreciation().sees(/^\d+ assets? to depreciate · \$[\d,.]+$/);
        }
      }
    };
  }
});
