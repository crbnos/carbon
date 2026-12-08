// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type RecordContext, TestRecord } from "@carbon/testing/helpers";

/** What a depreciation and a revenue recognition run have alike. */
abstract class PeriodRun extends TestRecord<{ id: string }> {
  protected abstract get page(): string;

  async recalculate() {
    await this.app.goto(this.page);
    await this.ui.press("Recalculate");
    await this.ui.press("Recalculate", { saves: true });
  }

  async post() {
    await this.app.goto(this.page);
    await this.ui.press("Post", { saves: true });
  }

  /** It is a draft again. */
  async reverse() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More options");
    await ui.press("Reverse Run");
    await ui.press("Reverse Run", { saves: true });
  }

  async delete() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More options");
    await ui.press("Delete");
    await ui.press("Delete", { saves: true });
  }

  readonly assert = {
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** Its Post is refused, saying `reason`, and it stays a draft. */
    cannotPost: async (reason: RegExp) => {
      await this.app.goto(this.page);
      await this.ui.press("Post", { saves: true });
      await this.ui.sees(reason);
      await this.ui.status().sees("Draft");
    },
    /** It has a row of the document named so: a lease. */
    lists: async (document: string) => {
      await this.app.goto(this.page);
      await this.ui.sees(document);
    }
  };
}

/** A draft run for the period the page proposes, the company's month. */
async function createDepreciationRun({ app, ui }: RecordContext) {
  await app.goto("/x/accounting/depreciation-runs");
  await ui.press("New Run");
  await ui.press("Create Run", { saves: true });
  return { id: await ui.recordId("depreciation-run") };
}

export class DepreciationRun extends PeriodRun {
  static readonly recordName = "depreciationRun";
  static readonly create = createDepreciationRun;

  protected get page() {
    return `/x/depreciation-run/${this.made.id}`;
  }
}

/** For the month `date` is in. */
async function createRevenueRun(
  { app, ui }: RecordContext,
  { date }: { date: string }
) {
  await app.goto("/x/accounting/revenue-recognition-runs");
  await ui.press("New Run");
  await ui.type("Period end", date);
  await ui.press("Create Run", { saves: true });
  return { id: await ui.recordId("revenue-recognition-run") };
}

export class RevenueRun extends PeriodRun {
  static readonly recordName = "revenueRun";
  static readonly create = createRevenueRun;

  protected get page() {
    return `/x/revenue-recognition-run/${this.made.id}`;
  }
}

/** For the month `date` is in. */
async function createLeaseRun(
  { app, ui }: RecordContext,
  { date }: { date: string }
) {
  await app.goto("/x/accounting/lease-runs");
  await ui.press("New Run");
  await ui.type("Period end", date);
  await ui.press("Create Run", { saves: true });
  return { id: await ui.recordId("revenue-recognition-run") };
}

export class LeaseRun extends PeriodRun {
  static readonly recordName = "leaseRun";
  static readonly create = createLeaseRun;

  protected get page() {
    return `/x/revenue-recognition-run/${this.made.id}`;
  }
}
