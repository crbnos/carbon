// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans } from "@lingui/react/macro";
import { DateTime, EmployeeAvatar } from "~/components";
import type { JournalEntry } from "~/modules/accounting/types";

const JournalEntryPostedMeta = ({
  journalEntry
}: {
  journalEntry: JournalEntry;
}) => {
  const postedAt = journalEntry.postedAt ?? journalEntry.postingDate;
  return journalEntry.postedBy ? (
    <Trans>
      Posted <DateTime value={postedAt} variant="date" /> by{" "}
      <EmployeeAvatar employeeId={journalEntry.postedBy} />
    </Trans>
  ) : (
    <Trans>
      Posted <DateTime value={postedAt} variant="date" />
    </Trans>
  );
};

export default JournalEntryPostedMeta;
