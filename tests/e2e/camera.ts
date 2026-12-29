// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createUi } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";

/** A page on a site of its own, as a phone's camera app is to the browser. */
const CAMERA = "https://camera.test/";

/**
 * Opens `url` as a phone's camera or lens app opens a scanned code: a
 * navigation another site starts, which the browser marks cross-site. The
 * app then writes nothing until the person confirms.
 */
export async function scanWithCamera(page: Page, url: string) {
  await page.route(CAMERA, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<a href="${url}">Open</a>`
    })
  );
  try {
    await page.goto(CAMERA);
    const { pathname } = new URL(url);
    await Promise.all([
      page.waitForURL((at) => at.pathname === pathname),
      page.locator("a").click()
    ]);
    await createUi(page).idle();
  } finally {
    await page.unroute(CAMERA);
  }
}

/**
 * Opens the page's own link again from this site, as Back, a reload or the
 * return from sign-in does: a scan that waits for its confirm still waits.
 */
export async function reopenFromThisSite(page: Page) {
  await page.goto(page.url());
  await createUi(page).idle();
}
