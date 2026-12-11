// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { Hyperlink } from "~/components";
import { salesInvoiceState } from "~/modules/invoicing/invoicing.utils";
import SalesInvoiceStateBadge from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceStateBadge";
import { path } from "~/utils/path";
import type { RentalInvoiceLinks } from "./types";

/** The invoice that billed a period or charge, with where it stands. */
export default function RentalInvoiceLink({
  invoice
}: {
  invoice: RentalInvoiceLinks[string];
}) {
  const { t } = useLingui();
  const state = salesInvoiceState(invoice);
  return (
    <HStack spacing={2}>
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
