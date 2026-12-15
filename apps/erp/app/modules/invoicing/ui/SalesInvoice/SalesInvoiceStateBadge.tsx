// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Status } from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { isInvoiceSendNotConfigured } from "@carbon/utils/invoice-send";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "react-router";
import type {
  SalesInvoiceSendFields,
  SalesInvoiceState
} from "~/modules/invoicing/invoicing.utils";
import { path } from "~/utils/path";

/**
 * An invoice's state (`salesInvoiceState`, or `salesInvoiceStateBesideStatus`)
 * as one colored badge, with what the state needs said on hover: why it is
 * held or not sent, and who got it when.
 */
export default function SalesInvoiceStateBadge({
  state,
  invoice
}: {
  state: SalesInvoiceState;
  invoice: SalesInvoiceSendFields;
}) {
  const { t } = useLingui();
  // Named as the header named them, so the translations carry over.
  const sentTo = invoice.sentTo ?? "";
  const sentDate = invoice.sentAt ? formatDate(invoice.sentAt) : null;
  const automateOn = invoice.automateOn ? formatDate(invoice.automateOn) : "";
  const tooltip =
    state === "Needs Review"
      ? invoice.automationHoldReason
      : state === "Scheduled"
        ? t`Posted automatically on ${automateOn}, then sent as the agreement's Invoicing says. Post it yourself to send it sooner.`
        : state === "Emailed" && sentDate
          ? t`To ${sentTo} on ${sentDate}`
          : state === "Sent via Stripe" && sentDate
            ? t`On ${sentDate}`
            : null;
  switch (state) {
    case "Draft":
      return (
        <Status color="gray" tooltip={tooltip}>
          <Trans>Draft</Trans>
        </Status>
      );
    case "Pending":
      return (
        <Status color="yellow" tooltip={tooltip}>
          <Trans>Pending</Trans>
        </Status>
      );
    case "Needs Review":
      return (
        <Status color="orange" tooltip={tooltip}>
          <Trans>Needs Review</Trans>
        </Status>
      );
    case "Scheduled":
      return (
        <Status color="blue" tooltip={tooltip}>
          <Trans>Posts {automateOn}</Trans>
        </Status>
      );
    case "Posted":
      return (
        <Status color="blue" tooltip={tooltip}>
          <Trans>Posted</Trans>
        </Status>
      );
    case "Sending":
      return (
        <Status color="yellow" tooltip={tooltip}>
          <Trans>Sending…</Trans>
        </Status>
      );
    case "Emailed":
      return (
        <Status color="green" tooltip={tooltip}>
          <Trans>Emailed</Trans>
        </Status>
      );
    case "Sent via Stripe":
      return (
        <Status color="green" tooltip={tooltip}>
          <Trans>Sent via Stripe</Trans>
        </Status>
      );
    case "Not sent": {
      // A send that timed out, or failed with no message, has no error to show.
      const notSent = (
        <Status
          color="red"
          tooltip={invoice.sendError || t`The email did not go out`}
        >
          <Trans>Not sent</Trans>
        </Status>
      );
      // The fix is in Settings → Integrations: the badge links there.
      return isInvoiceSendNotConfigured(invoice.sendError) ? (
        <Link to={path.to.integrations} className="no-underline">
          {notSent}
        </Link>
      ) : (
        notSent
      );
    }
    case "Voided":
      return (
        <Status color="red" tooltip={tooltip}>
          <Trans>Voided</Trans>
        </Status>
      );
  }
}
