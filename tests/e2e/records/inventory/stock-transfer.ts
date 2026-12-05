// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { form, TestRecord, type TestFormInput } from "@carbon/testing/helpers";
import type { stockTransferLineValidator } from "~/modules/inventory/inventory.models";

const line =
  form<TestFormInput<typeof stockTransferLineValidator>>("stockTransfer.line");

/** Started from what it moves: `receipt.putAway()`. */
export class StockTransfer extends TestRecord<{ id: string }> {
  static readonly recordName = "stockTransfer";

  private get page() {
    return `/x/stock-transfer/${this.made.id}`;
  }

  /** Moves its only line. */
  async pick() {
    await this.app.goto(this.page);
    await this.ui.press("Pick", { saves: true });
  }

  /** Picks `quantity` of the line of `part`, by its name. */
  async pickPart(part: { entered: { name?: string } }, quantity: number) {
    await this.app.goto(this.page);
    await this.ui.type(`Quantity to pick of ${part.entered.name}`, quantity);
    await this.ui.press("Pick", { saves: true });
  }

  /** Lets it be picked. */
  async release() {
    await this.app.goto(this.page);
    await this.ui.press("Release", { saves: true });
  }

  /** Changes the line of `part`. */
  async editLine(
    part: { readableId: string },
    input: TestFormInput<typeof stockTransferLineValidator>
  ) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press(`Line options for ${part.readableId}`);
    await ui.press("Edit Line");
    await ui.save(line, input);
  }

  /** Puts its only line back where it was picked from. */
  async unpick() {
    await this.app.goto(this.page);
    await this.ui.press("Unpick", { saves: true });
  }

  readonly assert = {
    /** Its page shows these: its notes, the kanban that started it. */
    shows: async (...texts: (string | RegExp)[]) => {
      await this.app.goto(this.page);
      await this.ui.sees(...texts);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}
