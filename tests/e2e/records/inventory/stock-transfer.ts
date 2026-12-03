// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { stockTransferLineValidator } from "~/modules/inventory/inventory.models";

const line =
  form<TestFormInput<typeof stockTransferLineValidator>>("stockTransfer.line");

/** Started from what it moves: `receipt.putAway()`. */
export const stockTransfer = defineRecord({
  name: "stockTransfer",

  actions: (transfer: { id: string }, { app, ui }) => {
    const page = `/x/stock-transfer/${transfer.id}`;
    return {
      /** Moves its only line. */
      async pick() {
        await app.goto(page);
        await ui.press("Pick", { saves: true });
      },
      /** Picks `quantity` of the line of `part`, by its name. */
      async pickPart(part: { entered: { name?: string } }, quantity: number) {
        await app.goto(page);
        await ui.type(`Quantity to pick of ${part.entered.name}`, quantity);
        await ui.press("Pick", { saves: true });
      },
      /** Lets it be picked. */
      async release() {
        await app.goto(page);
        await ui.press("Release", { saves: true });
      },
      /** Changes the line of `part`. */
      async editLine(
        part: { readableId: string },
        input: TestFormInput<typeof stockTransferLineValidator>
      ) {
        await app.goto(page);
        await ui.press(`Line options for ${part.readableId}`);
        await ui.press("Edit Line");
        await ui.save(line, input);
      },
      /** Puts its only line back where it was picked from. */
      async unpick() {
        await app.goto(page);
        await ui.press("Unpick", { saves: true });
      },
      assert: {
        /** Its page shows these: its notes, the kanban that started it. */
        async shows(...texts: (string | RegExp)[]) {
          await app.goto(page);
          await ui.sees(...texts);
        },
        async hasStatus(status: string) {
          await app.goto(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
