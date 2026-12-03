// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";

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
