// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { journalEntryReverseValidator } from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(journalEntryReverseValidator).request(args, {
    params: ["journalEntryId"]
  });
  if ("invalid" in input) return input.invalid;
  const { journalEntryId } = input.params;

  const { api } = await authorize(args.request);
  const result = await api.accounting.reverseJournalEntry({
    id: journalEntryId,
    data: { postingDate: input.data.postingDate }
  });
  return respond(args.request, result).redirect(
    path.to.journalEntryDetails(journalEntryId),
    {
      message: "Journal entry reversed",
      onError: path.to.journalEntryDetails(journalEntryId)
    }
  );
}
