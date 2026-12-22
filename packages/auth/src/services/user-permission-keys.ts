// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** The user's `userPermission` key map with `companyId` taken off every key. */
export function removeCompanyFromKeys(
  permissions: Record<string, string[]>,
  companyId: string
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(permissions).map(([key, companies]) => [
      key,
      companies.filter((id) => id !== companyId)
    ])
  );
}
