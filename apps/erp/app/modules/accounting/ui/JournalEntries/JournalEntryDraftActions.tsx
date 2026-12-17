// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuCheckCheck, LuSave } from "react-icons/lu";
import { useNavigation } from "react-router";
import {
  journalEntryFormId,
  useJournalEntryCanPost
} from "./journalEntryDraft";

/** Save Draft and Post: both submit the lines form below by its id. The
 *  header renders these only for a Draft and a user with Edit. */
const JournalEntryDraftActions = ({
  journalEntryId
}: {
  journalEntryId: string;
}) => {
  const navigation = useNavigation();
  // The lines are edited in the form; it reports whether they balance.
  const canPost = useJournalEntryCanPost(journalEntryId);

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

export default JournalEntryDraftActions;
