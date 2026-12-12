// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { Hyperlink } from "~/components";
import {
  type SalesInvoiceSendFields,
  salesInvoiceState
} from "~/modules/invoicing/invoicing.utils";
import { path } from "~/utils/path";
import SalesInvoiceStateBadge from "./SalesInvoiceStateBadge";

/**
 * A link to the invoice a recurring source drafted (a rental period or
 * charge, a contract's planned invoice), with where it stands.
 */
export default function SalesInvoiceLink({
  invoice
}: {
  invoice: SalesInvoiceSendFields & { id: string; invoiceId: string | null };
}) {
  const { t } = useLingui();
  const state = salesInvoiceState(invoice);
  return (
    // Wraps in a narrow table rather than pushing the badge off-screen.
    <HStack spacing={2} className="flex-wrap">
      <Hyperlink to={path.to.salesInvoiceDetails(invoice.id)}>
        {invoice.invoiceId ?? t`Invoice`}
      </Hyperlink>
      <SalesInvoiceStateBadge
        state={state}
        tooltip={
          state === "Needs Review"
            ? invoice.automationHoldReason
            : state === "Not sent"
              ? invoice.sendError
              : null
        }
      />
    </HStack>
  );
}
