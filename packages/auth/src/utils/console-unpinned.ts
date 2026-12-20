// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type FailureReason, reasonText } from "@carbon/utils/error-reason";

const UNPINNED = "consoleUnpinned";

/** The body of the 403 a console terminal gets with nobody pinned in: the MES shell's error boundary shows the PIN pad for it. */
export function consoleUnpinnedBody() {
  const reason: FailureReason = { code: UNPINNED, values: {} };
  return { message: reasonText(reason), reason } as const;
}

/** Whether a route error is that 403, read from its reason code, never its text. */
export function isConsoleUnpinned(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const { status, data } = error as { status?: unknown; data?: unknown };
  if (status !== 403 || data === null || typeof data !== "object") return false;
  const code = (data as { reason?: { code?: unknown } }).reason?.code;
  return code === UNPINNED;
}
