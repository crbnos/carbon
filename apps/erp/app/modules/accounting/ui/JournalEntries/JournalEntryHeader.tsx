// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  DropdownMenuIcon,
  DropdownMenuItem,
  MENU_ITEM_SHORTCUTS,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  LuCheckCheck,
  LuCopy,
  LuRotateCcw,
  LuSave,
  LuTrash
} from "react-icons/lu";
import { useFetcher, useNavigation, useParams } from "react-router";
import { DateTime, EmployeeAvatar } from "~/components";
import { DocumentPageHeader } from "~/components/DocumentPage";
import { ConfirmDelete } from "~/components/Modals";
import { usePermissions, useRouteData } from "~/hooks";
import { RUN_JOURNAL_SOURCES } from "~/modules/accounting/accounting.models";
import type { JournalEntry } from "~/modules/accounting/types";
import { path } from "~/utils/path";
import { journalEntryFormId, useJournalEntryCanPost } from "./JournalEntryForm";
import JournalEntryReverseForm from "./JournalEntryReverseForm";
import JournalEntryStatus from "./JournalEntryStatus";

const JournalEntryHeader = () => {
  const { journalEntryId } = useParams();
  if (!journalEntryId) throw new Error("journalEntryId not found");

  const routeData = useRouteData<{ journalEntry: JournalEntry }>(
    path.to.journalEntry(journalEntryId)
  );
  const journalEntry = routeData?.journalEntry;
  if (!journalEntry)
    throw new Error("Could not find journal entry in routeData");

  const menu = useJournalEntryMenu(journalEntryId, journalEntry);
  const isDraft = journalEntry.status === "Draft";

  return (
    <>
      <DocumentPageHeader
        title={journalEntry.journalEntryId}
        status={<JournalEntryStatus status={journalEntry.status} />}
        meta={[
          <CreatedMeta key="created" journalEntry={journalEntry} />,
          isDraft ? null : (
            <PostedMeta key="posted" journalEntry={journalEntry} />
          )
        ]}
        menuItems={menu.items}
        actions={isDraft && <DraftActions journalEntryId={journalEntryId} />}
      />
      {menu.dialogs}
    </>
  );
};

const CreatedMeta = ({ journalEntry }: { journalEntry: JournalEntry }) =>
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

const PostedMeta = ({ journalEntry }: { journalEntry: JournalEntry }) => {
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

/** Save Draft and Post: both submit the lines form below by its id. */
const DraftActions = ({ journalEntryId }: { journalEntryId: string }) => {
  const permissions = usePermissions();
  const navigation = useNavigation();
  // The lines are edited in the form; it reports whether they balance.
  const canPost = useJournalEntryCanPost(journalEntryId);
  if (!permissions.has({ "accounting.journalEntries": "Edit" })) return null;

  const submitting = (intent: string) =>
    navigation.state !== "idle" &&
    navigation.formData?.get("intent") === intent;

  return (
    <>
      <Button
        type="submit"
        form={journalEntryFormId}
        name="intent"
        value="save"
        variant="secondary"
        leftIcon={<LuSave />}
        isLoading={submitting("save")}
      >
        <Trans>Save Draft</Trans>
      </Button>
      {/* Saves the form's lines, then posts them. */}
      <Button
        type="submit"
        form={journalEntryFormId}
        name="intent"
        value="post"
        variant="primary"
        leftIcon={<LuCheckCheck />}
        isDisabled={!canPost}
        isLoading={submitting("post")}
      >
        <Trans>Post</Trans>
      </Button>
    </>
  );
};

/**
 * The header menu (Copy, Reverse, Delete) and the dialogs it opens. The
 * dialogs render outside the menu, which closes when an item is chosen.
 */
function useJournalEntryMenu(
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

export default JournalEntryHeader;
