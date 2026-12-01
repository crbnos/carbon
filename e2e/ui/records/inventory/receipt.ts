// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";
import { expectJournal } from "../journal.ts";

/** Started from its source document: `purchaseOrder.receive()`. */
export const receipt = defineRecord({
  name: "receipt",

  actions: (receipt: { id: string }, context) => {
    const { app, ui } = context;
    return {
      async post() {
        await app.open(`/x/receipt/${receipt.id}/details`);
        await ui.action("receipt.post").tap();
        await ui.dialog("receipt.post").submit();
      },
      /** What its pages must show. */
      assert: {
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/receipt/${receipt.id}`, accounts),
        async hasStatus(status: string) {
          await app.open(`/x/receipt/${receipt.id}`);
          await ui.text("record.status").shows(status);
        }
      }
    };
  }
});
