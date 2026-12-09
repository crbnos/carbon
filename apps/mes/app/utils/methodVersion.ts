// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodVersion } from "#/services/operations.service";

/** "V10 Draft", or "V10" when the version's status is unknown. */
export function formatMethodVersion({ version, status }: MethodVersion) {
  return status ? `V${version} ${status}` : `V${version}`;
}
