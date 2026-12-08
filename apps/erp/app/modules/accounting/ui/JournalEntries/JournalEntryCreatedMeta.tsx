// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans } from "@lingui/react/macro";
import { DateTime, EmployeeAvatar } from "~/components";
import type { JournalEntry } from "~/modules/accounting/types";

const JournalEntryCreatedMeta = ({
  journalEntry
}: {
  journalEntry: JournalEntry;
}) =>
  journalEntry.createdBy ? (
    <Trans>
      Created <DateTime value={journalEntry.createdAt} variant="relative" /> by{" "}
      <EmployeeAvatar employeeId={journalEntry.createdBy} />
    </Trans>
  ) : (
    <Trans>
      Created <DateTime value={journalEntry.createdAt} variant="relative" />
    </Trans>
  );

export default JournalEntryCreatedMeta;
