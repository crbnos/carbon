// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";
import { journalOf } from "../journal.ts";
import { acknowledgeRules } from "../rule-violation.ts";

/** A receipt is started from its source document (`purchaseOrder.receive()`), not made on its own. */
export const receipt = defineRecord({
  name: "receipt",

  async create(): Promise<{ id: string }> {
    throw new Error(
      "start a receipt from its purchase order: purchaseOrder.receive()"
    );
  },

  actions: (receipt, { app, ui }) => ({
    /**
     * Posts the receipt. Carbon checks the company's storage rules first and
     * asks before breaking one; that question fails the test unless
     * `acknowledgeWarnings` says breaking them is the point.
     */
    async post(options: { acknowledgeWarnings?: boolean } = {}) {
      await app.open(`/x/receipt/${receipt.id}/details`);
      await ui.action("receipt.post").tap();
      const confirm = ui.dialog("receipt.post");
      await confirm.submit();
      const stillOpen = confirm.action("submit").locator;
      await acknowledgeRules(
        ui,
        async () => !(await stillOpen.isVisible()),
        options
      );
    }
  }),

  questions: (receipt, context) => ({
    async status() {
      const found = await context.db
        .selectFrom("receipt")
        .where("id", "=", receipt.id)
        .where("companyId", "=", context.company.id)
        .select("status")
        .executeTakeFirstOrThrow();
      return found.status;
    },
    /** What the receipt put in the general ledger: account number to amount. */
    journal: () => journalOf(receipt.id, context)
  })
});
