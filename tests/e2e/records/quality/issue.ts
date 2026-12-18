// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { form, TestRecord, type TestFormInput } from "@carbon/testing/helpers";
import type { issueAssociationValidator } from "~/modules/quality/quality.models";

const association =
  form<TestFormInput<typeof issueAssociationValidator>>("issue.association");

/** Started by what was found wrong: `inspection.reject()`. */
export class Issue extends TestRecord<{ id: string }> {
  static readonly recordName = "issue";

  private get page() {
    return `/x/issue/${this.made.id}/details`;
  }

  /** What becomes of the items it is about. */
  async dispose(disposition: "Use As Is") {
    await this.app.goto(this.page);
    await this.ui.choose("Status", disposition);
  }

  /** Adds an inspection lot to what it is about. */
  async associate(inspection: { readableId: string }) {
    await this.app.goto(this.page);
    await this.ui.press("Add Inspections");
    await this.ui.save(association, { id: inspection.readableId });
  }

  /** Splits `quantity` of its only line off onto a line of its own. */
  async splitLine(quantity: number) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More actions");
    await ui.press("Split line");
    await ui.in("dialog").type("Split off quantity", quantity);
    await ui.in("dialog").press("Split", { saves: true });
  }

  async start() {
    await this.app.goto(this.page);
    await this.ui.press("Start", { saves: true });
  }

  async complete() {
    await this.app.goto(this.page);
    await this.ui.press("Complete", { saves: true });
  }

  readonly assert = {
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}
