// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { FailureReason } from "@carbon/utils/error-reason";
import { reasonText } from "@carbon/utils/reason-text";

/** Marks the 403 a console terminal gets while nobody is pinned in. */
export const CONSOLE_UNPINNED = "consoleUnpinned";

/** The body of that 403: the MES shell's error boundary shows the PIN pad for it. */
export function consoleUnpinnedBody() {
  const reason: FailureReason = { code: "forbidden", values: {} };
  return {
    message: reasonText(reason),
    reason,
    refusal: CONSOLE_UNPINNED
  } as const;
}

/** Read from its marker, never its text. */
export function isConsoleUnpinnedRefusal(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const { status, data } = error as { status?: unknown; data?: unknown };
  return (
    status === 403 &&
    data !== null &&
    typeof data === "object" &&
    (data as { refusal?: unknown }).refusal === CONSOLE_UNPINNED
  );
}
