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
        await app.open(page);
        await ui.press("Pick", { saves: true });
      },
      assert: {
        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
