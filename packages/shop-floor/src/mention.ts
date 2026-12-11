// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** A part an operation's method or job consumes, as far as a mention needs it. */
export type MentionableRow = {
  itemId: string | null;
  jobOperationId: string | null;
};

/**
 * The row for a mentioned item: the one this operation consumes first, as the
 * materials table fades the rest; else the first of the whole job or method.
 */
export function materialForItem<T extends MentionableRow>(
  rows: readonly T[],
  itemId: string,
  operationId: string
): T | null {
  let fallback: T | null = null;
  for (const row of rows) {
    if (row.itemId !== itemId) continue;
    if (row.jobOperationId === operationId) return row;
    fallback ??= row;
  }
  return fallback;
}

/**
 * Makes each `@`-mention chip of rendered rich text a focusable button, so a
 * view can handle their clicks and keys by delegation from its container.
 */
export function withInteractiveMentions(html: string): string {
  return html.replaceAll(
    'data-type="mention"',
    'data-type="mention" role="button" tabindex="0"'
  );
}
