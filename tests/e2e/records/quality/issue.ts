// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { issueAssociationValidator } from "~/modules/quality/quality.models";

const association =
  form<TestFormInput<typeof issueAssociationValidator>>("issue.association");

/** Started by what was found wrong: `inspection.reject()`. */
export const issue = defineRecord({
  name: "issue",

  actions: (issue: { id: string }, { app, ui }) => {
    const page = `/x/issue/${issue.id}/details`;
    return {
      /** What becomes of the items it is about. */
      async dispose(disposition: "Use As Is") {
        await app.goto(page);
        await ui.choose("Status", disposition);
      },
      /** Adds an inspection lot to what it is about. */
      async associate(inspection: { readableId: string }) {
        await app.goto(page);
        await ui.press("Add Inspections");
        await ui.save(association, { id: inspection.readableId });
      },
      /** Splits `quantity` of its only line off onto a line of its own. */
      async splitLine(quantity: number) {
        await app.goto(page);
        await ui.press("More actions");
        await ui.press("Split line");
        await ui.in("dialog").type("Split off quantity", quantity);
        await ui.in("dialog").press("Split", { saves: true });
      },
      async start() {
        await app.goto(page);
        await ui.press("Start", { saves: true });
      },
      async complete() {
        await app.goto(page);
        await ui.press("Complete", { saves: true });
      },
      assert: {
        async hasStatus(status: string) {
          await app.goto(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
