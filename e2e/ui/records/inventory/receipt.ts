// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getRegistryId } from "@carbon/testing";
import { defineRecord, expect, row, rows } from "@carbon/testing/helpers";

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
      await ui.action(getRegistryId("receipt.post")).tap();
      const confirm = ui.dialog(getRegistryId("receipt.postDialog"));
      await confirm.submit();
      // The post answers first; the rule question opens a render later. Wait
      // for one of the two ends: the question, or the dialog closing on success.
      const warnings = ui.dialog(getRegistryId("ruleViolation.dialog"));
      const asked = warnings.action(getRegistryId("submit")).locator;
      const stillOpen = confirm.action(getRegistryId("submit")).locator;
      await expect
        .poll(
          async () =>
            (await asked.isVisible()) || !(await stillOpen.isVisible()),
          {
            message: "the receipt post neither finished nor asked about a rule",
            timeout: 30_000
          }
        )
        .toBe(true);
      if (!(await asked.isVisible())) return;
      if (!options.acknowledgeWarnings) {
        throw new Error(
          "posting broke a storage rule; pass acknowledgeWarnings if that is intended"
        );
      }
      await warnings.submit();
    }
  }),

  questions: (receipt, { db, company }) => ({
    async status() {
      const found = await row(
        db
          .from("receipt")
          .select("status")
          .eq("id", receipt.id)
          .eq("companyId", company.id)
      );
      return found.status;
    },
    /** What the receipt put in the general ledger: account number to amount. */
    async journal() {
      const lines = await rows(
        db
          .from("journalLine")
          .select("amount, account!journalLine_accountId_fkey(number)")
          .eq("documentId", receipt.id)
          .eq("companyId", company.id)
      );
      const byAccount: Record<string, number> = {};
      for (const line of lines) {
        const account = line.account?.number ?? "(no number)";
        byAccount[account] = (byAccount[account] ?? 0) + line.amount;
      }
      return byAccount;
    }
  })
});
