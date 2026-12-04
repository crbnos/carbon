// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { classify } from "@carbon/database/database-error";

/**
 * The message to show for a failed call: the error's own message when it has
 * one, else `fallback`. Server functions leave `message` empty for data-layer
 * failures precisely so the caller's copy wins.
 */
export function getErrorMessage(error: unknown, fallback: string): string {
  const message =
    typeof error === "string"
      ? error
      : (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && message !== "" ? message : fallback;
}

/**
 * The message to show for a refused write: the caller's own copy for the
 * constraint Postgres named, else `fallback`. The copy stays at the call site
 * because only the route knows what a duplicate or a reference means there.
 */
export function getDatabaseErrorMessage(
  error: unknown,
  fallback: string,
  messages: { duplicate?: string; referenced?: string }
): string {
  const kind = classify(error)?.kind;
  if (kind === "duplicate") return messages.duplicate ?? fallback;
  if (kind === "stillUsed" || kind === "noMatch") {
    return messages.referenced ?? fallback;
  }
  return fallback;
}
