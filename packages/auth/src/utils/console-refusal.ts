// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type FailureReason, reasonText } from "@carbon/utils/error-reason";

/** Why a console terminal is refused: nobody is pinned in. */
export type ConsoleRefusalCode = "consoleUnpinned";

/** The body of a console terminal's 403: the MES shell's error boundary shows the PIN pad for it. */
export function consoleRefusalBody(code: ConsoleRefusalCode) {
  const reason: FailureReason = { code, values: {} };
  return { message: reasonText(reason), reason } as const;
}

/** Which console refusal a route error is, read from its reason code, never its text. */
export function consoleRefusalOf(error: unknown): ConsoleRefusalCode | null {
  if (error === null || typeof error !== "object") return null;
  const { status, data } = error as { status?: unknown; data?: unknown };
  if (status !== 403 || data === null || typeof data !== "object") return null;
  const code = (data as { reason?: { code?: unknown } }).reason?.code;
  return code === "consoleUnpinned" ? code : null;
}
