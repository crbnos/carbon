// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { Link } from "react-router";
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
    <HStack spacing={2} className="whitespace-nowrap">
      {/* A plain link: Hyperlink keeps room for its hover "Open" button,
          which would push the badge away from the number. */}
      <Link
        to={path.to.salesInvoiceDetails(invoice.id)}
        className="font-medium text-foreground hover:underline"
      >
        {invoice.invoiceId ?? t`Invoice`}
      </Link>
      <SalesInvoiceStateBadge state={invoice.state} invoice={invoice} />
    </HStack>
  );
}
