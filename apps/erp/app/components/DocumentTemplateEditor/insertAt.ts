// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** `value` with `snippet` in place of the text from `start` to `end`, and the caret after it. */
export function insertAt(
  value: string,
  snippet: string,
  start: number,
  end = start
): { value: string; caret: number } {
  const from = Math.min(start, value.length);
  const to = Math.max(from, Math.min(end, value.length));
  return {
    value: value.slice(0, from) + snippet + value.slice(to),
    caret: from + snippet.length
  };
}
