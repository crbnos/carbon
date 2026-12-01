// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord, faker } from "@carbon/testing/helpers";
import { issue } from "./issue.ts";

/** Started by the receipt of a part that is inspected: `receipt.inspect()`. */
export const inspection = defineRecord({
  name: "inspection",

  actions: (inspection: { id: string }, context) => {
    const { app, ui } = context;
    return {
      /** Rejects the whole lot, which opens an issue to decide what becomes of it. */
      async reject() {
        await app.open(`/x/inspection/${inspection.id}`);
        await ui.press("Reject Lot");
        await ui.in("dialog").type("Reason", faker.lorem.sentence());
        await ui.in("dialog").press("Reject Lot", { saves: true });
        const id = await ui.recordId("issue");
        return bindRecord(issue, { id }, context);
      },
      assert: {
        async hasStatus(status: string) {
          await app.open(`/x/inspection/${inspection.id}`);
          await ui.status().sees(status);
        }
      }
    };
  }
});
