// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { resolve } from "node:path";
import type { RecordContext } from "@carbon/testing/helpers";

/** Where the setup saves the signed-in session every test starts from. */
export const sessionFile = resolve(import.meta.dirname, ".e2e/session.json");

/** A page of the MES, by its path, as a person opens it on the shop floor. */
export const mesPage = (path: string) =>
  new URL(path, process.env.CARBON_TEST_MES_URL).href;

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

/** What a record's functions get in this suite: `app`, `ui`, and `setup`. */
export type Context = RecordContext & { setup: Setup };
