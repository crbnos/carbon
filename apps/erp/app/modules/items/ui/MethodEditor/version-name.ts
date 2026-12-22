// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * What people call a version of an item's method: its release label only.
 * The version number stays identity for the database and URLs.
 *
 * - Active or Archived: its label (`v1.0.0`).
 * - Draft: the label it takes when made Active (`nextRelease`); a first
 *   Draft is `v1.0.0`. Pass `nextRelease: undefined` when it is not known,
 *   as for another item's list: the Draft then has no name (null), and
 *   screens show its status alone.
 * - Trial: the name its author gave it. It takes no label: it is never
 *   released as it is.
 */
export function methodVersionName(version: {
  status: string | null;
  versionLabel?: string | null;
  nextRelease?: { versionLabel: string } | null;
  trialName?: string | null;
}): string | null {
  if (version.trialName) return version.trialName;
  if (version.status === "Draft") {
    if (version.nextRelease === undefined) return null;
    return `v${version.nextRelease?.versionLabel ?? "1.0.0"}`;
  }
  return version.versionLabel ? `v${version.versionLabel}` : null;
}
