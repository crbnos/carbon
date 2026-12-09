// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker } from "@faker-js/faker/locale/en";
import {
  type BrowserContext,
  type Dialog,
  type Request,
  type Response,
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
    throw new Error(
      `${name} is not set: run the suite through tests/e2e/playwright.config.ts, which sets it`
    );
  return value;
}

/** A signed-in session: cookies and local storage, or the file that holds them. */
export type Session = Parameters<BrowserContext["setStorageState"]>[0];

/**
 * Playwright's `test`, with `ui` ready in every test. A suite extends it with its own
 * records: `test.extend({ carbon: … })` with `bindCreate`.
 */
export const test = base.extend<
  { fakerSeed: number; ui: Ui; network: void },
  { workerSession: Session }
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
  // by the test before. Nothing routes its requests: one route of Playwright's
  // stops every request of the context in Node and turns the browser's HTTP
  // cache off, and V8's code cache with it. Serving the app's files from a
  // per-worker cache that way made the tests slower (median 17.5 s a test,
  // 13.4 s without).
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
  // What the test's page asked for, attached as "network" when the test
  // fails: the trace records no network without its DOM snapshots, which the
  // suite leaves out (`tests/e2e/playwright.config.ts`). A request with no
  // answer yet is one a wait that ran out may have waited for. Set up after
  // `page`, so it is read before the page closes and ends what is in flight.
  network: [
    async ({ page }, use, testInfo) => {
      const context = page.context();
      const start = performance.now();
      type Sent = {
        at: number;
        ended?: number;
        status?: number;
        failure?: string;
      };
      const sent = new Map<Request, Sent>();
      const onRequest = (request: Request) => {
        sent.set(request, { at: performance.now() });
      };
      const onResponse = (response: Response) => {
        const entry = sent.get(response.request());
        if (entry) entry.status = response.status();
      };
      const onEnd = (request: Request) => {
        const entry = sent.get(request);
        if (!entry) return;
        entry.ended = performance.now();
        entry.failure = request.failure()?.errorText;
      };
      context.on("request", onRequest);
      context.on("response", onResponse);
      context.on("requestfinished", onEnd);
      context.on("requestfailed", onEnd);
      await use();
      context.off("request", onRequest);
      context.off("response", onResponse);
      context.off("requestfinished", onEnd);
      context.off("requestfailed", onEnd);
      if (testInfo.status === testInfo.expectedStatus) return;
      const lines = [...sent].map(([request, entry]) => {
        const at = ((entry.at - start) / 1000).toFixed(3);
        const took =
          entry.ended === undefined
            ? "no answer yet"
            : `${Math.round(entry.ended - entry.at)} ms`;
        const outcome = entry.failure ?? entry.status ?? "";
        return `${at} s  ${request.method()} ${outcome}  ${took}  ${request.url()}`;
      });
      await testInfo.attach("network", {
        body: lines.join("\n"),
        contentType: "text/plain"
      });
    },
    { auto: true }
  ],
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
