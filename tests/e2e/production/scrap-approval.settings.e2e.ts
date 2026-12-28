// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type App, type Ui, unique } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import {
  deleteApprovalRule,
  requireScrapApproval
} from "../records/settings/approval-rule.ee.ts";
import { type Carbon, test } from "../test.ts";

/** The rule's card on the approval rules page, by its heading. */
const RULE = "Scrap of any value";

/** Sets a new console PIN for `person` from the Employees list, as an admin
 *  does, and returns it as its dialog shows it, once. */
async function setConsolePin(
  page: Page,
  app: App,
  ui: Ui,
  person: { entered: { firstName?: string; lastName?: string } }
) {
  const { firstName = "", lastName = "" } = person.entered;
  await app.goto(`/x/users/employees?search=${encodeURIComponent(lastName)}`);
  await ui.press(`Actions for ${firstName}`);
  await ui.press("Set Console PIN");
  await ui.press("Reset PIN", { saves: true });
  const pin = await page
    .getByRole("dialog")
    .getByText(/^\d{4}$/)
    .textContent();
  if (!pin) throw new Error(`no PIN was shown for ${firstName} ${lastName}`);
  await ui.press("Done");
  return pin;
}

/** A released job for a made part whose one operation takes a stocked part
 *  (with a unit cost) per unit made. */
async function releasedJob(carbon: Carbon) {
  const material = await carbon.part.create();
  await material.adjustInventory({
    adjustment: "Positive Adjustment",
    storageUnitId: await carbon.setup.storageUnit(),
    quantity: 10
  });
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity: 2 });
  const operation = await carbon.operation.create({
    job,
    workCenter: await carbon.setup.workCenter()
  });
  await job.addMaterial({
    part: material,
    quantity: 1,
    operation: operation.entered.description
  });
  await job.release();
  return { job, operation };
}

test.describe("production.scrap-approval", () => {
  // Adds a scrap approval rule for the whole company, so it runs alone
  // (`*.settings.e2e.ts`) and deletes it again.
  // The operator who scraps never signs it: a second person, an approver,
  // enters their console PIN on the same tablet, and the scrap is recorded
  // with who approved it.
  test("scrap under a scrap approval rule is logged only once another approver enters their PIN at the tablet", async ({
    carbon,
    page,
    ui
  }) => {
    test.setTimeout(300_000);
    const { app } = carbon;
    let ruleMade = false;
    try {
      await requireScrapApproval({ app, ui });
      ruleMade = true;
      // The employee search also returns pending invites with the same seeded name.
      const approver = await carbon.employee.create({
        lastName: unique("Approver")
      });
      await approver.join();
      const pin = await setConsolePin(page, app, ui, approver);
      const { job, operation } = await releasedJob(carbon);

      await operation.logScrapped(1);
      const dialog = ui.in("dialog");
      await dialog.sees("Approval needed");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: new RegExp(`${approver.name}$`) })
        .click();

      // A wrong PIN records nothing and asks again, the approver still picked.
      const wrong = `${(Number(pin[0]) + 1) % 10}${pin.slice(1)}`;
      await page.keyboard.type(wrong);
      await dialog.press("Approve and Log Scrap", { saves: true });
      await dialog.sees("Incorrect PIN");

      await page.keyboard.type(pin);
      await dialog.press("Approve and Log Scrap", { saves: true });
      await ui.lacks("Approval needed");

      await app.goto("/x/production/scrap-approvals");
      await ui
        .in("row", { holding: job.readableId })
        .sees(approver.name, "Posted");
    } finally {
      // The company as it was: no scrap rule.
      if (ruleMade) await deleteApprovalRule({ app, ui }, RULE);
    }
  });
});
