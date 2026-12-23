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

/**
 * A version by its release label ("v1.2.0"), with "Archived" after it: Active
 * goes without saying. A Draft has no label until it is made Active, so it
 * reads "Draft". The operation's own version follows ("v1.2.0 · operation v3").
 * The version number is identity only, never shown.
 */
export function formatMethodVersion(methodVersion: MethodVersion) {
  const method = methodVersionName(methodVersion);
  return methodVersion.operationVersion
    ? `${method} · operation v${methodVersion.operationVersion}`
    : method;
}

/** The subtitle part for an Active version; null otherwise. */
export function releasedMethodVersion(methodVersion: MethodVersion | null) {
  return methodVersion && !isUnreleasedMethod(methodVersion)
    ? formatMethodVersion(methodVersion)
    : null;
}

function methodVersionName(methodVersion: MethodVersion) {
  const name = methodVersion.versionLabel
    ? `v${methodVersion.versionLabel}`
    : null;
  if (!isUnreleasedMethod(methodVersion)) return name ?? "Active";
  return name
    ? `${name} ${methodVersion.status}`
    : (methodVersion.status ?? "Draft");
}
