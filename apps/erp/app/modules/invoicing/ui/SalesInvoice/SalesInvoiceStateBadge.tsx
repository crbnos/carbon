// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Status } from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { isInvoiceSendNotConfigured } from "@carbon/utils/invoice-send";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { Link } from "react-router";
import { useCompanyToday } from "~/hooks/useCompanyTimeZone";
import {
  isAutomateDayHere,
  STATUS_SHOWN,
  type SalesInvoiceState,
  type SalesInvoiceStateFields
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

/** What a state reads as, and what it needs said on hover: why it is held or
 *  not sent, when it posts, and who got it when. */
function useStateText(
  state: SalesInvoiceState,
  invoice: SalesInvoiceStateFields
): { label: string; tooltip: string | null } {
  const { t } = useLingui();
  const today = useCompanyToday();
  // Named as the header named them, so the translations carry over.
  const sentTo = invoice.sentTo ?? "";
  const sentDate = invoice.sentAt ? formatDate(invoice.sentAt) : null;
  const automateOn = invoice.automateOn ? formatDate(invoice.automateOn) : "";
  switch (state) {
    case "Scheduled":
      // Its posting day has come: today's run may already be past, so the
      // badge names the next run rather than a day.
      return isAutomateDayHere(invoice.automateOn, today)
        ? {
            label: t`Posts next run`,
            tooltip: t`Posted automatically by the next daily run, then sent as the agreement's Invoicing says. Post it yourself to send it sooner.`
          }
        : {
            label: t`Posts ${automateOn}`,
            tooltip: t`Posted automatically on ${automateOn}, then sent as the agreement's Invoicing says. Post it yourself to send it sooner.`
          };
    case "Needs Review":
      return {
        label: t(STATE_LABELS[state]),
        tooltip: invoice.automationHoldReason
      };
    case "Emailed":
      return {
        label: t(STATE_LABELS[state]),
        tooltip: sentDate ? t`To ${sentTo} on ${sentDate}` : null
      };
    case "Sent via Stripe":
      return {
        label: t(STATE_LABELS[state]),
        tooltip: sentDate ? t`On ${sentDate}` : null
      };
    case "Not sent":
      return {
        label: t(STATE_LABELS[state]),
        // A send that timed out, or failed with no message, has no error to show.
        tooltip: invoice.sendError || t`The email did not go out`
      };
    default:
      return { label: t(STATE_LABELS[state]), tooltip: null };
  }
}

/**
 * An invoice's state (`salesInvoiceState`) as one colored badge, with what
 * the state needs said on hover. `besideStatus`: shown beside the status
 * badge, so none for a state the status already says.
 */
export default function SalesInvoiceStateBadge({
  state,
  invoice,
  besideStatus = false
}: {
  state: SalesInvoiceState;
  invoice: SalesInvoiceStateFields;
  besideStatus?: boolean;
}) {
  const { label, tooltip } = useStateText(state, invoice);
  if (besideStatus && STATUS_SHOWN.has(state)) return null;
  const badge = (
    <Status color={STATE_COLORS[state]} tooltip={tooltip}>
      {label}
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
