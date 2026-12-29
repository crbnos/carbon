// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Status } from "@carbon/react";
import { JOURNAL_ENTRY_STATUS_COLOR_MAP } from "@carbon/utils/status-colors";
import { useLingui } from "@lingui/react/macro";
import type { journalEntryStatuses } from "~/modules/accounting/accounting.models";

type JournalEntryStatusProps = {
  status?: (typeof journalEntryStatuses)[number] | null;
};

const JournalEntryStatus = ({ status }: JournalEntryStatusProps) => {
  const { t } = useLingui();
  if (!status) return null;
  const color = JOURNAL_ENTRY_STATUS_COLOR_MAP[status];
  if (!color) return null;

  const labels: Record<(typeof journalEntryStatuses)[number], string> = {
    Draft: t`Draft`,
    Posted: t`Posted`,
    Reversed: t`Reversed`,
    Provisional: t`Provisional`,
    Superseded: t`Before cutover`
  };

  return <Status color={color}>{labels[status] ?? status}</Status>;
};

export default JournalEntryStatus;
