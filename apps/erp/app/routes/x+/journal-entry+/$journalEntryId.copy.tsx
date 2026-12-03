// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { path } from "~/utils/path";

// The original's updatedAt as the page showed it; empty when never saved.
const form = z.object({
  updatedAt: z.string().transform((value) => value || null)
});

export async function action(args: ActionFunctionArgs) {
  const input = await validator(form).request(args, {
    params: ["journalEntryId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.accounting.copyJournalEntry({
    id: input.params.journalEntryId,
    updatedAt: input.data.updatedAt
  });
  return respond(args.request, result).redirect(
    result.data
      ? path.to.journalEntryDetails(result.data.id)
      : path.to.journalEntryDetails(input.params.journalEntryId),
    {
      message: result.data
        ? `Copied ${result.data.copiedFrom} to ${result.data.journalEntryId}`
        : undefined,
      onError: path.to.journalEntryDetails(input.params.journalEntryId)
    }
  );
}
