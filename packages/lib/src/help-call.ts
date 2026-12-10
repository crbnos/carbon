// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { NotificationEvent } from "@carbon/notifications";
import { trigger } from "./trigger";

/**
 * Tells a help call's reason groups that someone needs help. The event id is
 * the call's, so a retried tap, which returns the same call, notifies once.
 * A reason with no group notifies nobody: its calls show on the board only.
 *
 * @throws When the event cannot be sent. The call is saved; the caller says so.
 */
export async function notifyHelpCallCreated(args: {
  companyId: string;
  helpCallId: string;
  notifyGroupIds: string[];
  /** The caller, shown as "Called by". */
  from: string;
}) {
  if (args.notifyGroupIds.length === 0) return;
  await trigger(
    "notify",
    {
      event: NotificationEvent.HelpCallCreated,
      companyId: args.companyId,
      documentId: args.helpCallId,
      recipient: { type: "group", groupIds: args.notifyGroupIds },
      from: args.from
    },
    { id: `help-call-created:${args.helpCallId}` }
  );
}

/** The refusal when the call is saved but its notification failed. */
export const HELP_CALL_NOT_NOTIFIED =
  "The help call is saved, but nobody was told. Try again.";
