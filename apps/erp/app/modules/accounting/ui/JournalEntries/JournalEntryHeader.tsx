// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useParams } from "react-router";
import { DocumentPageHeader } from "~/components/DocumentPage";
import { usePermissions, useRouteData } from "~/hooks";
import type { JournalEntry } from "~/modules/accounting/types";
import { path } from "~/utils/path";
import JournalEntryCreatedMeta from "./JournalEntryCreatedMeta";
import JournalEntryDraftActions from "./JournalEntryDraftActions";
import JournalEntryPostedMeta from "./JournalEntryPostedMeta";
import JournalEntryStatus from "./JournalEntryStatus";
import { useJournalEntryMenu } from "./useJournalEntryMenu";

const JournalEntryHeader = () => {
  const { journalEntryId } = useParams();
  if (!journalEntryId) throw new Error("journalEntryId not found");

  const routeData = useRouteData<{ journalEntry: JournalEntry }>(
    path.to.journalEntry(journalEntryId)
  );
  const journalEntry = routeData?.journalEntry;
  if (!journalEntry)
    throw new Error("Could not find journal entry in routeData");

  const permissions = usePermissions();
  const menu = useJournalEntryMenu(journalEntryId, journalEntry);
  // Checked here, not in the actions: any element puts up the phone action
  // bar, which replaces the dock.
  const isDraft = journalEntry.status === "Draft";
  const showDraftActions =
    isDraft && permissions.has(Permissions.Accounting.JournalEntries.Edit);

  return (
    <>
      <DocumentPageHeader
        title={journalEntry.journalEntryId}
        status={<JournalEntryStatus status={journalEntry.status} />}
        meta={[
          <JournalEntryCreatedMeta key="created" journalEntry={journalEntry} />,
          isDraft ? null : (
            <JournalEntryPostedMeta key="posted" journalEntry={journalEntry} />
          )
        ]}
        menuItems={menu.items}
        actions={
          showDraftActions ? (
            <JournalEntryDraftActions journalEntryId={journalEntryId} />
          ) : undefined
        }
      />
      {menu.dialogs}
    </>
  );
};

export default JournalEntryHeader;
