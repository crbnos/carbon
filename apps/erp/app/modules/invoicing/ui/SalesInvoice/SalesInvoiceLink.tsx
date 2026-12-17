// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { Hyperlink } from "~/components";
import type {
  SalesInvoiceState,
  SalesInvoiceStateFields
} from "~/modules/invoicing/invoicing.utils";
import { path } from "~/utils/path";
import SalesInvoiceStateBadge from "./SalesInvoiceStateBadge";

/**
 * A link to the invoice a recurring source drafted (a rental period or
 * charge, a contract's planned invoice), with where it stands: `state`, which
 * the loader decides at the server's time.
 */
export default function SalesInvoiceLink({
  invoice
}: {
  invoice: SalesInvoiceStateFields & {
    id: string;
    invoiceId: string | null;
    state: SalesInvoiceState;
  };
}) {
  const { t } = useLingui();
  return (
    // Wraps in a narrow table rather than pushing the badge off-screen.
    <HStack spacing={2} className="flex-wrap">
      <Hyperlink to={path.to.salesInvoiceDetails(invoice.id)}>
        {invoice.invoiceId ?? t`Invoice`}
      </Hyperlink>
      <SalesInvoiceStateBadge state={invoice.state} invoice={invoice} />
    </HStack>
  );
}
