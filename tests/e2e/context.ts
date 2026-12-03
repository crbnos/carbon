// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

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
}

/** What a record's functions get in this suite: `app`, `ui`, and `setup`. */
export type Context = RecordContext & { setup: Setup };
