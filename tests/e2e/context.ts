// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { App, RecordContext, Ui } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";

/** A page of the MES, by its path, as a person opens it on the shop floor. */
export const mesPage = (path: string) =>
  new URL(path, process.env.CARBON_TEST_MES_URL).href;

/** A page of the ERP, by its path, as a link printed on a label holds it. */
export const erpPage = (path: string) =>
  new URL(
    path,
    process.env.CARBON_TEST_ERP_URL ?? process.env.CARBON_TEST_BUILT_ERP_URL
  ).href;

/**
 * What a new company lacks and many tests need, each made once per worker on
 * first use (`test.ts`). Each returns the name its pickers show.
 */
export interface Setup {
  customerType(): Promise<string>;
  supplierType(): Promise<string>;
  itemPostingGroup(): Promise<string>;
  /** A process done in house, not batched. */
  process(): Promise<string>;
  /** A work center at the user's location that runs `process()`. */
  workCenter(): Promise<{ name: string; process: string }>;
  /** A storage unit at the user's location. */
  storageUnit(): Promise<string>;
  /** The company's service labor rates per hour, `laborRates`. */
  laborRates(): Promise<{ cost: number; bill: number }>;
}

/**
 * A browser of its own, beside the test's: its own cookies, so whoever signs
 * in there leaves the test's user signed in on `page`. It starts signed out
 * and closes with the test.
 */
export interface Browser {
  page: Page;
  ui: Ui;
  app: App;
  /** Whether someone is signed in in it: a join there signs them out first. */
  signedIn: boolean;
}

/** What a record's functions get in this suite: `app`, `ui`, `setup`, and
 *  `browser.new()` for a browser of its own. */
export type Context = RecordContext & {
  setup: Setup;
  // A property: `new(): …` in a type is a constructor, not a method.
  browser: { new: () => Promise<Browser> };
};
