// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// A drawer sits in a full-screen layer that places it. With reduced motion
// the drawer closes with no animation; a layer left behind looked like
// nothing but took every click on the page until a reload.
test.describe("shared.drawer", () => {
  test("the page under a drawer takes a click once the drawer closes with reduced motion", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const app = createApp(page, baseURL ?? "");
    const part = await carbon.part.create();
    await app.goto(`/x/items/parts?search=${part.readableId}`);
    await ui.press("Columns");
    await expect(page.getByRole("dialog")).toHaveCount(1);

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await ui.named(part.readableId).click();

    await expect(page).toHaveURL(new RegExp(`/x/part/${part.id}`));
  });
});
