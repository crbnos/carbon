// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodCommitEntry } from "~/modules/items/items.utils";

/** Sources whose message a person wrote; the rest name what the system did. */
const WRITTEN_BY_A_PERSON = new Set<MethodCommitEntry["source"]>([
  "Editor",
  "API",
  "Approval"
]);

/**
 * PURE. The release note a Draft starts with: the notes its saves were made
 * with, one line each, newest last. `commits` are the Draft's, newest first,
 * as History reads them. A note saved twice is written once.
 */
export function draftReleaseNote(
  commits: readonly Pick<MethodCommitEntry, "source" | "message">[]
): string {
  const lines: string[] = [];
  for (const commit of commits.toReversed()) {
    const line = commit.message.trim();
    if (!line || !WRITTEN_BY_A_PERSON.has(commit.source)) continue;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines.join("\n");
}
