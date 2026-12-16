// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Status } from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { isInvoiceSendNotConfigured } from "@carbon/utils/invoice-send";
import { getLocalTimeZone, today } from "@internationalized/date";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { Link } from "react-router";
import type {
  SalesInvoiceSendFields,
  SalesInvoiceState
} from "~/modules/invoicing/invoicing.utils";
import { path } from "~/utils/path";

const STATE_COLORS: Record<
  SalesInvoiceState,
  ComponentProps<typeof Status>["color"]
> = {
  Draft: "gray",
  Pending: "yellow",
  "Needs Review": "orange",
  Scheduled: "blue",
  Posted: "blue",
  Sending: "yellow",
  Emailed: "green",
  "Sent via Stripe": "green",
  "Not sent": "red",
  Voided: "red"
};

/** Every state's label but Scheduled's, which names its day. */
const STATE_LABELS: Record<
  Exclude<SalesInvoiceState, "Scheduled">,
  MessageDescriptor
> = {
  Draft: msg`Draft`,
  Pending: msg`Pending`,
  "Needs Review": msg`Needs Review`,
  Posted: msg`Posted`,
  Sending: msg`Sending…`,
  Emailed: msg`Emailed`,
  "Sent via Stripe": msg`Sent via Stripe`,
  "Not sent": msg`Not sent`,
  Voided: msg`Voided`
};

/** Its posting day has come: today's run may already be past, so the badge
 *  names the next run rather than a day. */
const isScheduledDayHere = (invoice: SalesInvoiceSendFields) =>
  invoice.automateOn !== null &&
  invoice.automateOn <= today(getLocalTimeZone()).toString();

/** What a state needs said on hover: why it is held or not sent, when it posts,
 *  and who got it when. */
function useStateTooltip(
  state: SalesInvoiceState,
  invoice: SalesInvoiceSendFields
): string | null {
  const { t } = useLingui();
  // Named as the header named them, so the translations carry over.
  const sentTo = invoice.sentTo ?? "";
  const sentDate = invoice.sentAt ? formatDate(invoice.sentAt) : null;
  const automateOn = invoice.automateOn ? formatDate(invoice.automateOn) : "";
  switch (state) {
    case "Needs Review":
      return invoice.automationHoldReason;
    case "Scheduled":
      return isScheduledDayHere(invoice)
        ? t`Posted automatically by the next daily run, then sent as the agreement's Invoicing says. Post it yourself to send it sooner.`
        : t`Posted automatically on ${automateOn}, then sent as the agreement's Invoicing says. Post it yourself to send it sooner.`;
    case "Emailed":
      return sentDate ? t`To ${sentTo} on ${sentDate}` : null;
    case "Sent via Stripe":
      return sentDate ? t`On ${sentDate}` : null;
    case "Not sent":
      // A send that timed out, or failed with no message, has no error to show.
      return invoice.sendError || t`The email did not go out`;
    default:
      return null;
  }
}

/**
 * An invoice's state (`salesInvoiceState`, or `salesInvoiceStateBesideStatus`)
 * as one colored badge, with what the state needs said on hover.
 */
export default function SalesInvoiceStateBadge({
  state,
  invoice
}: {
  state: SalesInvoiceState;
  invoice: SalesInvoiceSendFields;
}) {
  const { t } = useLingui();
  const tooltip = useStateTooltip(state, invoice);
  const automateOn = invoice.automateOn ? formatDate(invoice.automateOn) : "";
  const badge = (
    <Status color={STATE_COLORS[state]} tooltip={tooltip}>
      {state !== "Scheduled"
        ? t(STATE_LABELS[state])
        : isScheduledDayHere(invoice)
          ? t`Posts next run`
          : t`Posts ${automateOn}`}
    </Status>
  );
  // Not sent because Email isn't set up: the fix is in Settings → Integrations.
  return state === "Not sent" &&
    isInvoiceSendNotConfigured(invoice.sendError) ? (
    <Link to={path.to.integrations} className="no-underline">
      {badge}
    </Link>
  ) : (
    badge
  );
}
