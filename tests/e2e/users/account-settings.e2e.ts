// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect, faker, type Ui } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { test } from "../test.ts";

// One modal holds a person's own settings in both apps. It opens over any
// page, from the menu or a link, and what it saves stays saved.

const settings = (page: Page) =>
  page.getByRole("dialog", { name: "Account settings" });

/** The pane the modal shows: its own heading. */
const pane = (page: Page, name: string) =>
  settings(page).getByRole("heading", { name, level: 2, exact: true });

async function close(page: Page, ui: Ui) {
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);
  await ui.idle();
}

test.describe("users.account-settings", () => {
  test("the ERP's modal opens from a link, and keeps the profile and the notifications saved", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    // Home opens on the last page visited, which must not swallow the link.
    await app.goto("/x/sales/customers");
    await page.goto("/x?account=profile");
    await expect(pane(page, "Profile")).toBeVisible();
    // The link only opens the modal: the address keeps nothing of it.
    await expect.poll(() => new URL(page.url()).search).toBe("");

    const about = faker.lorem.sentence({ min: 3, max: 6 });
    await ui.type("About", about);
    await ui.press("Save", { saves: true });
    await close(page, ui);
    await app.goto("/x?account=profile");
    await ui.shows({ about });

    await ui.press("Notifications");
    await expect(pane(page, "Notifications")).toBeVisible();
    // The ERP's own origin holds the push worker; the MES offers none.
    await expect(
      settings(page).getByRole("heading", { name: "Browser notifications" })
    ).toBeVisible();
    const approvals = settings(page).getByRole("switch", {
      name: "Approvals email"
    });
    const was = await approvals.isChecked();
    await approvals.click();
    await ui.idle();
    await close(page, ui);
    await app.goto("/x?account=notifications");
    await expect(pane(page, "Notifications")).toBeVisible();
    await expect(approvals).toBeChecked({ checked: !was });
    // Back as it was: the next test's approvals still email.
    await approvals.click();
    await ui.idle();
  });

  test("the security pane starts an authenticator app's setup, and the old page opens it", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/account/security");
    await expect(pane(page, "Security")).toBeVisible();

    await ui.press("Add Authenticator App");
    const setup = page.getByRole("dialog", {
      name: "Set up two-factor authentication"
    });
    await expect(setup.getByRole("img").first()).toBeVisible();
    await setup.getByRole("button", { name: "Cancel" }).click();
    await expect(setup).toHaveCount(0);
    await expect(pane(page, "Security")).toBeVisible();
  });

  test("the MES opens the same modal from its user menu, without browser notifications", async ({
    page,
    ui
  }) => {
    const mes = process.env.CARBON_TEST_MES_URL;
    if (!mes) throw new Error("CARBON_TEST_MES_URL is not set");
    await page.goto(`${mes}/x`);
    await ui.idle();
    await page.getByRole("button", { name: /^Account: / }).click();
    await ui.press("Account Settings");
    await expect(pane(page, "Profile")).toBeVisible();

    await ui.press("Notifications");
    await expect(pane(page, "Notifications")).toBeVisible();
    await expect(
      settings(page).getByRole("switch", { name: "Approvals email" })
    ).toBeVisible();
    await expect(settings(page).getByText("Browser notifications")).toHaveCount(
      0
    );
  });
});
