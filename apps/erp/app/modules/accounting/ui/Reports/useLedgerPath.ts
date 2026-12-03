// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { usePermissions } from "~/hooks";
import { ledgerPathFor } from "../../accounting.utils";

/** `ledgerPathFor` with the signed-in person's permissions. */
export function useLedgerPath(to: (accountId: string) => string) {
  return ledgerPathFor(usePermissions().has, to);
}
