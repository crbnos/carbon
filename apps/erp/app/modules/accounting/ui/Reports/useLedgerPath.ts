// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { usePermissions } from "~/hooks";
import { journalLinesReadGate } from "~/modules/accounting/accounting.models";
import { ledgerPathFor } from "~/modules/accounting/accounting.utils";

/** Whether the signed-in person may read journal lines: every ledger drawer,
 *  the General Ledger and each report's Lines refuse anyone else. */
export function useCanReadLedger() {
  return usePermissions().has(journalLinesReadGate);
}

/** `ledgerPathFor` with the signed-in person's permissions. */
export function useLedgerPath(to: (accountId: string) => string) {
  const canReadLedger = useCanReadLedger();
  return ledgerPathFor(() => canReadLedger, to);
}
