// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";

/** Started by what was found wrong: `inspection.reject()`. */
export const issue = defineRecord({
  name: "issue",

  actions: (issue: { id: string }, { app, ui }) => {
    const page = `/x/issue/${issue.id}/details`;
    return {
      /** What becomes of the items it is about. */
      async dispose(disposition: "Use As Is") {
        await app.open(page);
        await ui.choose("Status", disposition);
      },
      async start() {
        await app.open(page);
        await ui.press("Start", { saves: true });
      },
      async complete() {
        await app.open(page);
        await ui.press("Complete", { saves: true });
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
