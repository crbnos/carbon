// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodVersion } from "#/services/operations.service";

/**
 * Built from a version that is not (or no longer) the released one: Draft or
 * Archived. Active is the norm, so only these are called out.
 */
export function isUnreleasedMethod(methodVersion: MethodVersion | null) {
  return !!methodVersion?.status && methodVersion.status !== "Active";
}

/** "V10", or "V10 Draft" / "V10 Archived": Active goes without saying. */
export function formatMethodVersion(methodVersion: MethodVersion) {
  return isUnreleasedMethod(methodVersion)
    ? `V${methodVersion.version} ${methodVersion.status}`
    : `V${methodVersion.version}`;
}
