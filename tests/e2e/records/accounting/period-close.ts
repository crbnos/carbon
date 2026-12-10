// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  type Made,
  type RecordContext,
  TestRecord
} from "@carbon/testing/helpers";
import { fullMonthOf, inDays } from "../made-up.ts";
import { DepreciationRun } from "./period-run.ts";

const DEPRECIATION_TASK = "Post depreciation runs covering the period";

/** Opens it from the list of periods; the checklist is the period's own. */
async function create({ app, ui }: RecordContext) {
  await app.goto("/x/accounting/periods");
  await ui.press(fullMonthOf(inDays(0)));
  return { id: await ui.recordId("accounting/periods") };
}

/** The close checklist of the company's current month. */
export class PeriodClose extends TestRecord<Made<typeof create>> {
  static readonly recordName = "periodClose";
  static readonly create = create;

  private get page() {
    return `/x/accounting/periods/${this.made.id}/close`;
  }

  private depreciation() {
    return this.ui.in("row", { holding: DEPRECIATION_TASK });
  }

  /** The Draft run its depreciation task waits on, by its link. */
  async draftDepreciationRun() {
    await this.app.goto(this.page);
    const link = await this.depreciation().named("Post draft run").innerText();
    await this.depreciation().press(link.trim());
    const id = await this.ui.recordId("depreciation-run");
    return bindRecord(DepreciationRun, { id }, this.context);
  }

  /** Makes the run its depreciation task asks for. */
  async createDepreciationRun() {
    await this.app.goto(this.page);
    await this.depreciation().press("Create Run", { saves: true });
    const id = await this.ui.recordId("depreciation-run");
    return bindRecord(DepreciationRun, { id }, this.context);
  }

  readonly assert = {
    /** Its depreciation task says assets are due, and for how much. */
    hasDepreciationDue: async () => {
      await this.app.goto(this.page);
      await this.depreciation().sees(/^\d+ assets? to depreciate · \$[\d,.]+$/);
    }
  };
}
