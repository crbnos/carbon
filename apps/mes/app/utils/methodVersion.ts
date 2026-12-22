// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodVersion } from "#/services/operations.service";

/**
 * Built from a version that is not (or no longer) the released one: a trial,
 * a Draft, or Archived. Active is the norm, so only these are called out.
 */
export function isUnreleasedMethod(methodVersion: MethodVersion | null) {
  if (methodVersion?.trialName) return true;
  return !!methodVersion?.status && methodVersion.status !== "Active";
}

/**
 * A version by its release label ("v1.2.0"), with "Archived" after it: Active
 * goes without saying. A Draft has no label until it is made Active, so it
 * reads "Draft". A job made from a trial reads "Trial · Torque at 28", and one
 * made from the item's draft "Trial · Draft": the mark stays after the trial
 * is released. The operation's own version follows ("v1.2.0 · operation v3").
 * The version number is identity only, never shown.
 */
export function formatMethodVersion(methodVersion: MethodVersion) {
  const method = methodVersionName(methodVersion);
  return methodVersion.operationVersion
    ? `${method} · operation v${methodVersion.operationVersion}`
    : method;
}

function methodVersionName(methodVersion: MethodVersion) {
  if (methodVersion.trialName) return `Trial · ${methodVersion.trialName}`;
  const name = methodVersion.versionLabel
    ? `v${methodVersion.versionLabel}`
    : null;
  if (!isUnreleasedMethod(methodVersion)) return name ?? "Active";
  return name
    ? `${name} ${methodVersion.status}`
    : (methodVersion.status ?? "Draft");
}
