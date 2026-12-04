// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker } from "@faker-js/faker/locale/en";
import {
  type BrowserContext,
  type Dialog,
  test as base
} from "@playwright/test";
import { type App, createApp, createUi, type Ui } from "./ui.ts";

export { expect } from "@playwright/test";
export { faker };
export {
  type Bound,
  bindCreate,
  bindRecord,
  type Made,
  type RecordContext,
  TestRecord,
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

/** A built file of the app, as the server sent it. */
type Asset = { headers: Record<string, string>; body: Buffer };

/** A signed-in session: cookies and local storage, or the file that holds them. */
export type Session = Parameters<BrowserContext["setStorageState"]>[0];

/**
 * Playwright's `test`, with `ui` ready in every test. A suite extends it with its own
 * records: `test.extend({ carbon: … })` with `bindCreate`.
 */
export const test = base.extend<
  { fakerSeed: number; ui: Ui },
  { workerSession: Session; assets: Map<string, Asset> }
>({
  // The signed-in session a worker's tests start from: the project's
  // `storageState`, or one a suite makes per worker by overriding this.
  workerSession: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads what a fixture needs from this pattern
    async ({}, use, workerInfo) => {
      await use(
        workerInfo.project.use.storageState ?? { cookies: [], origins: [] }
      );
    },
    { scope: "worker" }
  ],
  storageState: async ({ workerSession }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
    await use(workerSession);
  },
  // Each test has a context of its own, with its own trace and nothing left
  // by the test before. A new context starts with an empty cache, so the
  // app's built files (/assets/, named by their content: they never change
  // under a name) are kept per worker and given to each new context.
  assets: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads what a fixture needs from this pattern
    async ({}, use) => {
      await use(new Map());
    },
    { scope: "worker" }
  ],
  context: async ({ context, assets }, use) => {
    await context.route(/\/assets\//, async (route) => {
      const url = route.request().url();
      let asset = assets.get(url);
      if (!asset) {
        const response = await route.fetch();
        if (!response.ok()) return route.fulfill({ response });
        asset = {
          headers: response.headers(),
          body: await response.body()
        };
        assets.set(url, asset);
      }
      await route.fulfill({ status: 200, ...asset });
    });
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
