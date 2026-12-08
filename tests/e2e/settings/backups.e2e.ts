// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect, faker, unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// A restore replaces every row of the company, and every test of a run works
// in one company, so what a restore, a revert and a keep do is proven in
// tests/integration/platform/company-restore-review.test.ts. These go up to it.
test.describe("settings.backups", () => {
  test("a backup of the company is listed to download, offered to restore once chosen, and gone once deleted", async ({
    page,
    baseURL,
    ui
  }) => {
    test.setTimeout(240_000);
    await createApp(page, baseURL ?? "").goto("/x/settings/backups");
    // Nothing to restore until a backup is chosen; an uploaded file is one.
    const restore = page.getByRole("button", { name: "Restore…" });
    await expect(restore).toBeDisabled();

    const label = unique(faker.word.noun());
    await ui.type("Label", label);
    await ui.press("Create backup", { saves: true });
    // The backup runs as a background job; the list shows it once it is done.
    await expect(page.getByText(label)).toBeVisible({ timeout: 120_000 });
    await ui.sees("Ready");
    await expect(page.getByRole("link", { name: "Download" })).not.toHaveCount(
      0
    );

    await ui.press("Choose a backup");
    await expect(
      page.getByRole("option", { name: "Upload new backup…" })
    ).toBeVisible();
    await page.getByRole("option").filter({ hasText: label }).click();
    await ui.press("Restore…");
    // The last step says what a restore does, and can still be left.
    const confirm = page.getByRole("dialog", {
      name: "Restore this company from a backup"
    });
    await expect(confirm).toContainText(label);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);

    await ui.press("Delete");
    await ui.press("Delete", { saves: true });
    await expect(page.getByText(label)).toHaveCount(0);
  });
});
