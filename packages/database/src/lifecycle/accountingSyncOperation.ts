// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SyncOperationStatus = Database["public"]["Enums"]["syncOperationStatus"];

/**
 * One push or pull with an accounting provider: the drain claims, completes, fails or skips it, and a person retries, skips or re-sends it.
 */
export const accountingSyncOperationStatus = /* @__PURE__ */ defineMachine<
  SyncOperationStatus,
  "live"
>({
  table: "accountingSyncOperation",
  column: "status",
  noun: "sync operation",
  states: [
    "Pending",
    "In Flight",
    "Completed",
    "Failed",
    "Warning",
    "Skipped",
    "Excluded"
  ],
  initial: ["Pending", "Warning", "Excluded"],
  sets: {
    // Queued or being pushed: a second operation for the record would race it.
    live: ["Pending", "In Flight"]
  },
  moves: {
    // `SYNC_OPERATION_ALLOWED_TRANSITIONS` (Skip), plus the drain's claim.
    Pending: ["In Flight", "Skipped"],
    // The drain: `completeOperation`, `failOperation`, `skipOperation`, and
    // `releaseOperations` when a rate limit or dead grant stops it.
    "In Flight": ["Completed", "Failed", "Warning", "Skipped", "Pending"],
    // Re-send.
    Completed: ["Pending"],
    // Retry, Skip.
    Failed: ["Pending", "Skipped"],
    // Retry, Skip.
    Warning: ["Pending", "Skipped"],
    // Retry.
    Skipped: ["Pending"],
    // Re-send.
    Excluded: ["Pending"]
  }
});
