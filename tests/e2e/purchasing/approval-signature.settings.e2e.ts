// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect, type App, type Ui } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import {
  deleteApprovalRule,
  requirePurchaseOrderApproval
} from "../records/settings/approval-rule.ee.ts";
import { test } from "../test.ts";

/** Above what any other test orders, so only this test's order waits. */
const APPROVAL_ABOVE = 1_000_000;
/** The rule's card on the approval rules page, by its heading. */
const RULE = "Purchase Order $1.00M and above";

/** Draws a signature on the profile's pad, a stroke a little different each
 *  time `seed` changes, and saves it. */
async function sign(page: Page, app: App, ui: Ui, seed: number) {
  await app.goto("/x?account=profile");
  const change = page.getByRole("button", { name: "Change", exact: true });
  const add = page.getByRole("button", { name: /^Add your signature/ });
  // The pane shows one of the two once it has loaded the person's signature.
  await expect(change.or(add)).toBeVisible();
  await ((await change.isVisible()) ? change : add).click();
  const pad = page.getByLabel(/^Signature pad/);
  // The editor slides in over 200 ms: strokes drawn where the pad was then
  // miss it, and Save stays off. A trial hover waits for it to stand still.
  await pad.hover({ trial: true });
  const box = await pad.boundingBox();
  if (!box) throw new Error("the signature pad is not on the page");
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(
      box.x + 30 + step * 20,
      box.y + box.height / 2 + ((step * seed) % 5) * 8 - 16
    );
  }
  await page.mouse.up();
  await ui.press("Save signature", { saves: true });
  await page.keyboard.press("Escape");
  await ui.idle();
}

/** The images the order's PDF embeds, each as its stored bytes, read from
 *  what the page's Preview › PDF opens. */
async function pdfImages(page: Page, app: App, ui: Ui, orderId: string) {
  await app.goto(`/x/purchase-order/${orderId}/details`);
  await ui.press("Preview");
  const href = await page
    .getByRole("menuitem", { name: "PDF" })
    .getAttribute("href");
  await page.keyboard.press("Escape");
  if (!href) throw new Error("the order offers no PDF");
  const response = await page.request.get(href);
  expect(response.headers()["content-type"]).toContain("application/pdf");
  const pdf = (await response.body()).toString("latin1");
  return pdf.match(/\/Subtype\s*\/Image[\s\S]*?endstream/g) ?? [];
}

test.describe("purchasing.approval-signature", () => {
  // Changes the company's purchasing settings and approval rules, so it runs
  // alone (`*.settings.e2e.ts`) and puts them back.
  // Where the company asks for it, an approver signs: the order's PDF prints
  // the signature they had when they approved, whatever they sign later.
  test("an approval needs the approver's signature, and the order's PDF keeps the one it was approved with", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    test.setTimeout(300_000);
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/settings/purchasing");
    const required = page.getByRole("switch", {
      name: "Require a Signature to Approve Purchase Orders"
    });
    const wasRequired = await required.isChecked();
    let ruleMade = false;
    try {
      if (!wasRequired) {
        await ui.press("Require a Signature to Approve Purchase Orders", {
          saves: true
        });
        await expect(required).toBeChecked();
      }
      await requirePurchaseOrderApproval({ app, ui }, APPROVAL_ABOVE);
      ruleMade = true;

      const supplier = await carbon.approvedSupplier();
      const part = await carbon.part.create();
      const order = await carbon.purchaseOrder.create({ supplier });
      await order.addLine({
        part,
        purchaseQuantity: 1000,
        supplierUnitPrice: 2000
      });
      await order.finalize();
      await order.assert.hasStatus("Needs Approval");

      // With no signature, Approve asks for one instead of approving.
      await app.goto(`/x/purchase-order/${order.id}/details`);
      await ui.press("Approve");
      await expect(
        page.getByRole("dialog", { name: "Add your signature" })
      ).toBeVisible();
      await ui.press("Cancel");
      await order.assert.hasStatus("Needs Approval");

      await sign(page, app, ui, 1);
      const unapproved = await pdfImages(page, app, ui, order.id);
      await app.goto(`/x/purchase-order/${order.id}/details`);
      await ui.press("Approve");
      await ui.press("Approve", { saves: true });
      await expect(
        page.getByRole("group", { name: "Status" }).getByText("Needs Approval")
      ).toHaveCount(0);

      const approved = await pdfImages(page, app, ui, order.id);
      // The signature and the mask of its transparent background.
      expect(approved.length - unapproved.length).toBe(2);

      await sign(page, app, ui, 3);
      expect(await pdfImages(page, app, ui, order.id)).toEqual(approved);
    } finally {
      // The company as it was: no rule, and the switch as found. (The
      // signature is the person's own, and asks nothing once not required.)
      if (ruleMade) await deleteApprovalRule({ app, ui }, RULE);
      await app.goto("/x/settings/purchasing");
      if ((await required.isChecked()) !== wasRequired) {
        await ui.press("Require a Signature to Approve Purchase Orders", {
          saves: true
        });
        await expect(required).toBeChecked({ checked: wasRequired });
      }
    }
  });
});
