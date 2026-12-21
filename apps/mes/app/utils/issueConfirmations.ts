// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** The rows an issue sends, as one key: a confirmation holds while the key is the same. */
export function issueRowsKey(
  rows: readonly { id: string; quantity: number }[]
): string {
  return JSON.stringify(rows.map((row) => [row.id, row.quantity]));
}

/**
 * The confirmations an Issue submit sends. "Issue anyway" holds until the
 * rows change, so a later refusal of the same rows never drops it; a typed
 * reason goes with every submit (the server ignores it when no gate needs it).
 */
export function issueConfirmations(args: {
  rowsKey: string;
  /** The last submission and its response both belong to those exact rows. */
  lastIssue: { rowsKey: string; allowOverIssue: boolean } | null;
  overIssueRefused: boolean;
  reason: string;
  hasExpiredSelection: boolean;
}): {
  showRefusal: boolean;
  allowOverIssue: boolean;
  overrideFields: { overrideExpired?: true; overrideReason?: string };
} {
  const sameRows = args.lastIssue?.rowsKey === args.rowsKey;
  const showRefusal = sameRows && args.overIssueRefused;
  const reason = args.reason.trim();
  return {
    showRefusal,
    allowOverIssue:
      showRefusal || (sameRows && !!args.lastIssue?.allowOverIssue),
    overrideFields: reason
      ? {
          ...(args.hasExpiredSelection ? { overrideExpired: true } : {}),
          overrideReason: reason
        }
      : {}
  };
}
