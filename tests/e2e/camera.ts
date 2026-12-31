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
    // Where it lands may not be `url`: a kanban card forwards to the MES,
    // and a signed-out person goes to sign in.
    await Promise.all([
      page.waitForURL((at) => at.host !== new URL(CAMERA).host),
      page.locator("a").click()
    ]);
    await createUi(page).idle();
  } finally {
    await page.unroute(CAMERA);
  }
}

/**
 * Opens `url` as the browser itself starts a load, which it marks `none`: a
 * bookmark, a typed address, a link from a desktop message app, or Safari
 * opening a code the iPhone Camera read.
 */
export async function openAsTheBrowser(page: Page, url: string) {
  await page.goto(url);
  await createUi(page).idle();
}

/**
 * Opens `url` from the page now open, as a scanner typing into a Carbon page
 * does: the browser marks it same-origin, or same-site on the other app.
 */
export async function openFromThisSite(page: Page, url: string) {
  await Promise.all([
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    page.evaluate((to) => window.location.assign(to), url)
  ]);
  await createUi(page).idle();
}

/**
 * Opens the page's own link again from this site, as Back, a reload or the
 * return from sign-in does: a scan that waits for its confirm still waits.
 */
export async function reopenFromThisSite(page: Page) {
  await openFromThisSite(page, page.url());
}
