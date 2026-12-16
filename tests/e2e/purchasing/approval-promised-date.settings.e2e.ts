// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect } from "@carbon/testing/helpers";
import {
  deleteApprovalRule,
  requirePurchaseOrderApproval
} from "../records/settings/approval-rule.ee.ts";
import { test } from "../test.ts";

/** Above what any other test orders, so only this test's order waits. */
const APPROVAL_ABOVE = 1_000_000;
/** The rule's card on the approval rules page, by its heading. */
const RULE = "Purchase Order over $1.00M";
const PROMISED_DATE = "Require a Promised Date to Finalize Purchase Orders";

test.describe("purchasing.approval-promised-date", () => {
  // Changes the company's purchasing settings and approval rules, so it runs
  // alone (`*.settings.e2e.ts`) and puts them back.
  // An approval is refused while a line has no promised date, and the
  // approver is told which line before submitting.
  test("approving an order with no promised date names the line, before submitting", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    test.setTimeout(300_000);
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/settings/purchasing");
    const required = page.getByRole("switch", { name: PROMISED_DATE });
    const wasRequired = await required.isChecked();
    let ruleMade = false;
    try {
      // Off while the order is sent for approval: Finalize asks for the
      // date first when it is on.
      if (wasRequired) {
        await ui.press(PROMISED_DATE, { saves: true });
        await expect(required).not.toBeChecked();
      }
      await requirePurchaseOrderApproval({ app, ui }, APPROVAL_ABOVE);
      ruleMade = true;

      const supplier = await carbon.approvedSupplier();
      const part = await carbon.part.create();
      const order = await carbon.purchaseOrder.create({ supplier });
      await order.addLine({
        part,
        purchaseQuantity: 1000,
        supplierUnitPrice: 2000,
        promisedDate: undefined
      });
      await order.finalize();
      await order.assert.hasStatus("Needs Approval");

      await app.goto("/x/settings/purchasing");
      await ui.press(PROMISED_DATE, { saves: true });
      await expect(required).toBeChecked();

      await app.goto(`/x/purchase-order/${order.id}/details`);
      await ui.press("Approve");
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByText(
          `Add a promised date to ${part.readableId} before you finalize this purchase order.`
        )
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Approve", exact: true })
      ).toBeDisabled();
      await order.assert.hasStatus("Needs Approval");
    } finally {
      // The company as it was: no rule, and the switch as found.
      if (ruleMade) await deleteApprovalRule({ app, ui }, RULE);
      await app.goto("/x/settings/purchasing");
      if ((await required.isChecked()) !== wasRequired) {
        await ui.press(PROMISED_DATE, { saves: true });
        await expect(required).toBeChecked({ checked: wasRequired });
      }
    }
  });
});
