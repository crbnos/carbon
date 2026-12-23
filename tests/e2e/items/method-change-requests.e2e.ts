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
import { expect, test } from "../test.ts";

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
  // Under an approval rule an edit to a Draft is a request, and making the
  // Draft Active is another: an approver decides both.
  test("an edit to a Draft and its release each wait for the approver under a rule", async ({
    carbon
  }) => {
    const { app, ui, page } = carbon;
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const process = await carbon.setup.process();
    const operation = faker.commerce.productDescription();
    const step = unique(faker.commerce.productAdjective());
    const first = unique(faker.commerce.productAdjective());
    const renamed = unique(faker.commerce.productAdjective());

    // The part's first Draft has one operation with one step.
    await app.goto(`/x/part/${part.id}/details`);
    await openMethod(ui);
    await addMethodOperation(ui, process);
    await ui.type("Operation name", operation);
    await saveMethod(ui);
    await app.goto(`/x/part/${part.id}/details`);
    await addMethodStep(ui, {
      operation,
      name: step,
      image: pixel,
      parts: []
    });
    const draft = new URL(page.url()).pathname;

    // A rule names only people who can approve: an invitee joins first.
    const approver = await carbon.employee.create({ employeeType: "Admin" });
    const them = await approver.join();
    await requireMethodChangeApproval(carbon, {
      item: part.readableId,
      approver: approver.name
    });

    // The edit goes to the approver. Its author goes on with it in place,
    // marked as waiting; the Draft stays as it was for everyone else.
    await app.goto(draft);
    await selectRow(ui, step);
    await ui.type("Step name", first);
    await ui.press("Review and submit");
    const message = unique(faker.lorem.sentence());
    await ui.save(commit, { message });
    await ui.sees("Submitted for approval");
    await ui.sees("1 request waiting for approval.");
    await ui.in("tree").sees(first);

    // The next request is made on the one that waits.
    await app.goto(draft);
    await selectRow(ui, first);
    await ui.type("Step name", renamed);
    await ui.press("Review and submit");
    const next = unique(faker.lorem.sentence());
    await ui.save(commit, { message: next });
    await ui.sees("2 requests waiting for approval.");
    await ui.in("tree").sees(renamed);
    await ui.press("Show approved version");
    await ui.in("tree").sees(step);
    await ui.press("Show my changes");
    await ui.in("tree").sees(renamed);

    const requests = them.page.getByRole("dialog", { name: "Change requests" });
    const review = async (request: string) => {
      await them.app.goto(draft);
      await them.ui.in("tree").lacks(renamed);
      await them.page.getByRole("button", { name: /^Requests/ }).click();
      await them.page
        .getByRole("menuitem", { name: /^Change requests/ })
        .click();
      await requests.getByRole("button", { name: request }).click();
      return requests.getByRole("button", { name: "Approve", exact: true });
    };
    // The approver takes them in order.
    const early = await review(next);
    await them.ui.sees(`Approve ${part.readableId}-CR-1 first`);
    await expect(early).toBeDisabled();
    await (await review(message)).click();
    await them.ui.sees("1 request approved");
    await (await review(next)).click();
    await them.ui.sees("1 request approved");

    // The author's open page follows when they come back to it.
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange"))
    );
    await ui.lacks("requests waiting for approval.");
    await ui.in("tree").sees(renamed);

    // Making it Active is a request, and the Draft locks until it is decided.
    // The version actions live in the method editor's ⋯ menu.
    await app.goto(draft);
    await ui.press("Version actions");
    // The item's name carries its description ("An approver of this item decides.").
    await page.getByRole("menuitem", { name: /^Request Release/ }).click();
    const note = faker.lorem.sentence();
    await ui.type("What changed and why", note);
    await ui.in("dialog").press("Request release");
    await ui.sees("Release requested");
    await app.goto(draft);
    // The lock bar: only its author may withdraw the request.
    await ui.sees("Withdraw");

    await them.app.goto(draft);
    await them.page.getByRole("button", { name: /^Requests/ }).click();
    await them.page
      .getByRole("menuitem", { name: /^Release requests/ })
      .click();
    const queue = them.ui.in("dialog", "Release requests");
    // A request's row reads its label, size and note: open it by the note.
    await them.page
      .getByRole("dialog", { name: "Release requests" })
      .getByRole("button", { name: note })
      .click();
    await queue.press("Approve and release v1.0.0");
    await them.ui.sees("Release approved");

    // The version is Active with the new name, and read only.
    await app.goto(draft);
    await ui.sees(
      "This version is Active, so it is read only. Make a new version to change it."
    );
    await ui.in("tree").sees(renamed);
    await ui.in("tree").lacks(step);
  });
});
