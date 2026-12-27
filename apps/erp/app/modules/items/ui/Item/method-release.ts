// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { makeMethodStatus } from "@carbon/database/lifecycle";
import type { MethodVersionRow } from "./MethodVersionActions";

/**
 * No version is Active, so a release would be the method's first: it is
 * labelled 1.0.0 and has nothing to be compared with (`previewVersionRelease`).
 */
export function releasesFirstVersion(
  versions: readonly { status: string | null }[]
): boolean {
  return !versions.some((version) => version.status === "Active");
}

/**
 * Whether the version may be made Active, or its release requested, by this
 * user: the menu's Set as Active and the editor's notice ask the same.
 */
export function canRelease(
  version: Pick<MethodVersionRow, "status">,
  action: "activate" | "request" | null,
  changeNoticeLocked: boolean,
  canEdit: boolean
): boolean {
  return (
    makeMethodStatus.next(version.status).includes("Active") &&
    !changeNoticeLocked &&
    action !== null &&
    canEdit
  );
}
