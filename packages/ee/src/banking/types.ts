// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { PostingContract } from "@carbon/api/postings.server";

export type BankFeedLine =
  PostingContract["import-bank-statement-lines"]["input"]["lines"][number];

export type BankFeedAccount = {
  accountRef: string;
  name: string;
  mask: string | null;
  currencyCode: string;
  type: string;
};

export type BankFeedChanges = {
  posted: BankFeedLine[];
  removed: string[];
  nextCheckpoint: string | null;
  history: "waiting" | "partial" | "ready";
};

/** Each instance represents one consent. Each checkpoint belongs to one account. */
export interface BankFeedProvider {
  listAccounts(): Promise<BankFeedAccount[]>;
  pull(input: {
    accountRef: string;
    startDate: string;
    checkpoint: string | null;
  }): Promise<BankFeedChanges>;
  disconnect(): Promise<void>;
}

export class BankFeedLoginRequired extends Error {}
export class BankFeedUnavailable extends Error {}
