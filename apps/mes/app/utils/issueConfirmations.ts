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
 *
 * @returns `confirmedFor`, the rows key the over-issue confirmation now covers.
 */
export function issueConfirmations(args: {
  rowsKey: string;
  /** The rows key the operator last confirmed an over-issue for. */
  overIssueConfirmedFor: string | null;
  /** The last response refused an over-issue, so this submit is "Issue anyway". */
  overIssueRefused: boolean;
  reason: string;
  hasExpiredSelection: boolean;
}): {
  confirmedFor: string | null;
  allowOverIssue: boolean;
  overrideFields: { overrideExpired?: true; overrideReason?: string };
} {
  const confirmedFor = args.overIssueRefused
    ? args.rowsKey
    : args.overIssueConfirmedFor;
  const reason = args.reason.trim();
  return {
    confirmedFor,
    allowOverIssue: confirmedFor === args.rowsKey,
    overrideFields: reason
      ? {
          ...(args.hasExpiredSelection ? { overrideExpired: true } : {}),
          overrideReason: reason
        }
      : {}
  };
}
