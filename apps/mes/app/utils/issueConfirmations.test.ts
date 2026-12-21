// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Issue dialog's confirmations against a server that refuses an
// over-issue, then may refuse the same rows for another reason.
import { describe, expect, it } from "vitest";
import { issueConfirmations, issueRowsKey } from "./issueConfirmations";

type Response =
  | { success: true }
  | { success: false; overIssue: true }
  | { success: false; overIssue?: false };

/** The over-issue gate, then a second refusal that a reason answers. */
function server(
  payload: { allowOverIssue: boolean; overrideReason?: string },
  { requirementFilled = true, needsReason = true } = {}
): Response {
  if (requirementFilled && !payload.allowOverIssue) {
    return { success: false, overIssue: true };
  }
  if (needsReason && !payload.overrideReason) return { success: false };
  return { success: true };
}

/**
 * An operator who presses "Issue anyway" after an over-issue refusal and
 * types a reason after the other refusal. Returns how many submits it took,
 * or null when it never posts.
 */
function operate(serverState?: {
  requirementFilled?: boolean;
  needsReason?: boolean;
}) {
  const rowsKey = issueRowsKey([{ id: "LOT-A", quantity: 1 }]);
  let last: Response | null = null;
  let lastIssue: { rowsKey: string; allowOverIssue: boolean } | null = null;
  let reason = "";
  for (let submit = 1; submit <= 6; submit++) {
    if (last && !last.success && !last.overIssue) reason = "Approved by QA";
    const next = issueConfirmations({
      rowsKey,
      lastIssue,
      overIssueRefused: !!last && !last.success && !!last.overIssue,
      reason,
      hasExpiredSelection: true
    });
    lastIssue = { rowsKey, allowOverIssue: next.allowOverIssue };
    last = server(
      { allowOverIssue: next.allowOverIssue, ...next.overrideFields },
      serverState
    );
    if (last.success) return submit;
  }
  return null;
}

describe("issueConfirmations", () => {
  it("posts an over-issue that a later refusal also stops on the third submit, never looping", () => {
    expect(operate()).toBe(3);
  });

  it("posts an over-issue on the second submit", () => {
    expect(operate({ needsReason: false })).toBe(2);
  });

  // The response still belongs to the submitted rows while the operator edits.
  it.each([
    { rows: [{ id: "LOT-B", quantity: 1 }] },
    { rows: [{ id: "LOT-A", quantity: 2 }] },
    {
      rows: [
        { id: "LOT-A", quantity: 1 },
        { id: "LOT-B", quantity: 1 }
      ]
    }
  ])(
    "checks changed rows again after a refusal or confirmation ($rows)",
    ({ rows }) => {
      const rowsKey = issueRowsKey([{ id: "LOT-A", quantity: 1 }]);
      for (const allowOverIssue of [false, true]) {
        const next = issueConfirmations({
          rowsKey: issueRowsKey(rows),
          lastIssue: { rowsKey, allowOverIssue },
          overIssueRefused: !allowOverIssue,
          reason: "",
          hasExpiredSelection: false
        });
        expect(next).toEqual({
          showRefusal: false,
          allowOverIssue: false,
          overrideFields: {}
        });
      }
    }
  );

  it("sends a typed reason trimmed, and marks the expiry override only for an expired selection", () => {
    const base = {
      rowsKey: "[]",
      lastIssue: null,
      overIssueRefused: false
    };
    expect(
      issueConfirmations({
        ...base,
        reason: "  on hold ",
        hasExpiredSelection: false
      }).overrideFields
    ).toEqual({ overrideReason: "on hold" });
    expect(
      issueConfirmations({
        ...base,
        reason: "on hold",
        hasExpiredSelection: true
      }).overrideFields
    ).toEqual({ overrideExpired: true, overrideReason: "on hold" });
    expect(
      issueConfirmations({ ...base, reason: "   ", hasExpiredSelection: true })
        .overrideFields
    ).toEqual({});
  });
});
