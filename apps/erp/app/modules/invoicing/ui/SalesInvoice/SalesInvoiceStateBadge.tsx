// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Status } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { SalesInvoiceState } from "~/modules/invoicing/invoicing.utils";

/** An invoice's state (`salesInvoiceState`) as one colored badge. */
export default function SalesInvoiceStateBadge({
  state,
  tooltip
}: {
  state: SalesInvoiceState;
  tooltip?: string | null;
}) {
  const { t } = useLingui();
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
    case "Not sent":
      // A send that timed out, or failed with no message, has no error to show.
      return (
        <Status color="red" tooltip={tooltip || t`The email did not go out`}>
          <Trans>Not sent</Trans>
        </Status>
      );
    case "Voided":
      return (
        <Status color="red" tooltip={tooltip}>
          <Trans>Voided</Trans>
        </Status>
      );
  }
}
