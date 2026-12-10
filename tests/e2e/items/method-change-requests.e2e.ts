// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { methodCommitMessageValidator } from "~/modules/items/items.models";
import {
  addMethodOperation,
  addMethodStep,
  openMethod,
  saveMethod,
  selectRow
} from "../records/items/method.ts";
import { requireMethodChangeApproval } from "../records/settings/approval-rule.ee.ts";
import { test } from "../test.ts";

const commit =
  form<TestFormInput<typeof methodCommitMessageValidator>>("method.commit");

/** A 1 × 1 PNG: a step's one slide. */
const pixel = {
  name: "step.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
};

test.describe("items.method-change-requests", () => {
  // An approved change merges into a Draft version, never the Active one
  // that new jobs are made from.
  test("a change another person submits waits for the approver, then lands in the Draft version", async ({
    carbon
  }) => {
    const { app, ui, page } = carbon;
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const process = await carbon.setup.process();
    const operation = faker.commerce.productDescription();
    const step = unique(faker.commerce.productAdjective());
    const renamed = unique(faker.commerce.productAdjective());

    // Version 1 has one operation with one step, and is the Active version.
    await app.goto(`/x/part/${part.id}/details`);
    await openMethod(ui);
    await addMethodOperation(ui, process);
    await ui.type("Description", operation);
    await saveMethod(ui);
    await app.goto(`/x/part/${part.id}/details`);
    await addMethodStep(ui, {
      operation,
      name: step,
      image: pixel,
      parts: []
    });
    const activeMethod = new URL(page.url()).pathname;
    await app.goto(`/x/part/${part.id}/details`);
    await page.getByRole("button", { name: /^V1\b/ }).first().click();
    await page.getByRole("menuitem", { name: /^Version 1\b/ }).hover();
    await ui.press("Set as Active Version");
    await ui.press("Make Active", { saves: true });

    const approver = await carbon.employee.create({ employeeType: "Admin" });
    await requireMethodChangeApproval(carbon, {
      item: part.readableId,
      approver: approver.name
    });

    // The Admin is not on the rule: their change goes to the approver.
    await app.goto(activeMethod);
    await ui.sees("Version 1 · Active");
    await selectRow(ui, step);
    await ui.type("Name", renamed);
    await ui.press("Review and save");
    const message = faker.lorem.sentence();
    await ui.save(commit, { message });
    await ui.sees("Submitted for approval");

    const them = await approver.join();
    await them.app.goto(activeMethod);
    await them.page.getByRole("button", { name: /^Requests/ }).click();
    const queue = them.ui.in("dialog", "Change requests");
    await queue.sees(message);
    await queue.choose("Merge into", "New version 2");
    await queue.press("Approve all");
    await them.ui.sees("1 request approved");

    // The new version has the new name; the Active one keeps the old.
    await app.goto(`/x/part/${part.id}/details`);
    await page.getByRole("button", { name: /^V1\b/ }).first().click();
    const merged = await page
      .getByRole("menuitem", { name: /^Version 2\b/ })
      .getByRole("link")
      .getAttribute("href");
    await page.keyboard.press("Escape");
    // The version menu links to the part page with the version as `?methodId=`.
    const draftId = merged?.match(/[?&]methodId=([^&]+)/)?.[1];
    if (!draftId) throw new Error("the part lists no version 2");
    await app.goto(`/x/method/make/${draftId}`);
    await ui.sees("Version 2 · Draft");
    await ui.in("tree").sees(renamed);
    await ui.in("tree").lacks(step);

    await app.goto(activeMethod);
    await ui.sees("Version 1 · Active");
    await ui.in("tree").sees(step);
    await ui.in("tree").lacks(renamed);
  });
});
