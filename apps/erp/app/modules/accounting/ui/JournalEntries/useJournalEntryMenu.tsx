// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DropdownMenuIcon,
  DropdownMenuItem,
  MENU_ITEM_SHORTCUTS,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuCopy, LuRotateCcw, LuTrash } from "react-icons/lu";
import { useFetcher } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { usePermissions } from "~/hooks";
import { RUN_JOURNAL_SOURCES } from "~/modules/accounting/accounting.models";
import type { JournalEntry } from "~/modules/accounting/types";
import { path } from "~/utils/path";
import JournalEntryReverseForm from "./JournalEntryReverseForm";

/**
 * The header menu (Copy, Reverse, Delete) and the dialogs it opens. The
 * dialogs render outside the menu, which closes when an item is chosen.
 */
export function useJournalEntryMenu(
  journalEntryId: string,
  journalEntry: JournalEntry
) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const reverseModal = useDisclosure();
  const deleteModal = useDisclosure();
  const copyFetcher = useFetcher();

  const canEdit = permissions.has({ "accounting.journalEntries": "Edit" });
  const isDraft = journalEntry.status === "Draft";
  // A run's journal is reversed through its run (Reverse Run), not here.
  // Edit, as the reverseJournalEntry operation requires.
  const canReverse =
    canEdit &&
    journalEntry.status === "Posted" &&
    !RUN_JOURNAL_SOURCES[journalEntry.sourceType ?? ""];
  const canDelete =
    permissions.has({ "accounting.journalEntries": "Full" }) &&
    permissions.is("employee");

  const items =
    canEdit || isDraft ? (
      <>
        {canEdit && (
          <DropdownMenuItem
            disabled={copyFetcher.state !== "idle"}
            onClick={() =>
              copyFetcher.submit(null, {
                method: "post",
                action: path.to.copyJournalEntry(journalEntryId)
              })
            }
          >
            <DropdownMenuIcon icon={<LuCopy />} />
            <Trans>Copy Entry</Trans>
          </DropdownMenuItem>
        )}
        {canReverse && (
          <DropdownMenuItem destructive onClick={reverseModal.onOpen}>
            <DropdownMenuIcon icon={<LuRotateCcw />} />
            <Trans>Reverse Entry</Trans>
          </DropdownMenuItem>
        )}
        {isDraft && (
          <DropdownMenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            disabled={!canDelete}
            destructive
            onClick={deleteModal.onOpen}
          >
            <DropdownMenuIcon icon={<LuTrash />} />
            <Trans>Delete Journal Entry</Trans>
          </DropdownMenuItem>
        )}
      </>
    ) : undefined;

  const dialogs = (
    <>
      {reverseModal.isOpen && (
        <JournalEntryReverseForm
          action={path.to.reverseJournalEntry(journalEntryId)}
          journalEntryId={journalEntry.journalEntryId}
          postingDate={journalEntry.postingDate}
          onClose={reverseModal.onClose}
        />
      )}
      <ConfirmDelete
        action={path.to.deleteJournalEntry(journalEntryId)}
        isOpen={deleteModal.isOpen}
        name={journalEntry.journalEntryId}
        text={t`Are you sure you want to delete ${journalEntry.journalEntryId}? This cannot be undone.`}
        onCancel={deleteModal.onClose}
        onSubmit={deleteModal.onClose}
      />
    </>
  );

  return { items, dialogs };
}
