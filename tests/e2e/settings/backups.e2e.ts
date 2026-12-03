// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect, faker, unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// A restore replaces every row of the company, and every test of a run works
// in one company, so what a restore does is proven in
// tests/integration/platform/company-restore.test.ts. The backup itself runs
// as a background job.
test.describe("settings.backups", () => {
  test("the company's owner starts a backup, and restores only one that was chosen", async ({
    page,
    baseURL,
    ui
  }) => {
    await createApp(page, baseURL ?? "").goto("/x/settings/backups");
    await ui.sees("Create a backup", "Restore from a backup");

    // Nothing to restore until a backup is chosen; an uploaded file is one.
    await expect(page.getByRole("button", { name: "Restore…" })).toBeDisabled();
    await ui.press("Choose a backup");
    await expect(
      page.getByRole("option", { name: "Upload new backup…" })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await ui.type("Label", unique(faker.word.noun()));
    await ui.press("Create backup", { saves: true });
    await expect(page.getByText(/^Creating backup…/).first()).toBeVisible();
  });
});
