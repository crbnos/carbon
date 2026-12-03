// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import { faker } from "@faker-js/faker/locale/en";
import {
  type BrowserContext,
  type Cookie,
  type Dialog,
  test as base
} from "@playwright/test";
import { type App, createApp, createUi, type Ui } from "./ui.ts";

export { expect } from "@playwright/test";
export { faker };
export {
  bindCreate,
  bindRecord,
  defineRecord,
  type RecordContext,
  unique
} from "./record.ts";
export { any, form, type TestFormInput } from "./form.ts";
export { createApp, createUi };
export type { App, Ui };

/** What the suite needs from the place it runs. */
function setting(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set; see packages/testing/AGENTS.md`);
  return value;
}

/**
 * Playwright's `test`, with `ui` ready in every test. A suite extends it with its own
 * records: `test.extend({ carbon: … })` with `bindCreate`.
 */
export const test = base.extend<
  { fakerSeed: number; ui: Ui },
  { workerContext: { context: BrowserContext; signedIn: Cookie[] } }
>({
  // One browser context per worker, and a new tab per test: the browser keeps
  // the app's code in its cache, which halved a run (7.1 to 3.3 min for 47
  // tests). A fresh context per test, or Playwright's reuseContext (which
  // clears the cache), downloaded and parsed it again for every test.
  // Each test starts with the saved session's cookies, whoever a test before
  // it signed in or out (accepting an invite signs its page in as the invited
  // person). Local storage is shared, so a test never relies on it being
  // empty. A second person: `carbon.someoneElse()`.
  workerContext: [
    async ({ browser }, use, workerInfo) => {
      const {
        baseURL,
        storageState,
        locale,
        reducedMotion,
        actionTimeout,
        navigationTimeout
      } = workerInfo.project.use;
      const context = await browser.newContext({
        baseURL,
        storageState,
        locale,
        reducedMotion
      });
      context.setDefaultTimeout(actionTimeout ?? 0);
      context.setDefaultNavigationTimeout(navigationTimeout ?? 0);
      const saved =
        typeof storageState === "string"
          ? JSON.parse(readFileSync(storageState, "utf8"))
          : storageState;
      await use({ context, signedIn: saved?.cookies ?? [] });
      await context.close();
    },
    { scope: "worker" }
  ],
  context: async ({ workerContext: { context, signedIn } }, use) => {
    await context.clearCookies();
    await context.addCookies(signedIn);
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
    await use(context);
  },
  // Every test starts the same sequence, so what it makes up depends on neither
  // the other tests nor the worker it runs in, and CARBON_TEST_SEED repeats it.
  fakerSeed: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads what a fixture needs from this pattern
    async ({}, use) => {
      const seed = Number(setting("CARBON_TEST_SEED"));
      faker.seed(seed);
      await use(seed);
    },
    { auto: true }
  ],
  ui: async ({ page }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
    await use(createUi(page));
  },
  // No test answers a browser dialog (confirm, alert): one the app opens is
  // dismissed and fails the test, where Playwright would dismiss it unseen.
  page: async ({ page }, use) => {
    const dialogs: string[] = [];
    const onDialog = (dialog: Dialog) => {
      dialogs.push(`${dialog.type()} dialog: ${dialog.message()}`);
      void dialog.dismiss();
    };
    page.on("dialog", onDialog);
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
    await use(page);
    page.off("dialog", onDialog);
    await page.close();
    if (dialogs.length > 0) throw new Error(`unhandled ${dialogs.join("; ")}`);
  }
});
