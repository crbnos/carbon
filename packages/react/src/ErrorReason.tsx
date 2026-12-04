// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  describeCause,
  type FailureReason,
  reasonText
} from "@carbon/utils/error-reason";
import type { ReactNode } from "react";
import { toast } from "./Toast";

/** The toast description for a reason, or nothing when the title already says it. */
export function errorDescription(
  title: string | undefined,
  reason: FailureReason | null | undefined
): ReactNode {
  if (!reason) return undefined;
  const text = reasonText(reason);
  if (!text || title?.includes(text)) return undefined;
  return text;
}

/**
 * An error toast that says why: `title` is what failed, and the cause (a
 * Supabase error, a thrown `Error`, a failed result) becomes the second line.
 */
export function toastError(title: string, cause?: unknown) {
  return toast.error(title, {
    description: errorDescription(title, describeCause(cause))
  });
}
