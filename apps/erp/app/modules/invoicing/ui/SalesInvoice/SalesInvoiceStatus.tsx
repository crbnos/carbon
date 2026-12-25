// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Status } from "@carbon/react";
import { SALES_INVOICE_STATUS_COLOR_MAP } from "@carbon/utils/status-colors";

type SalesInvoicingStatusProps = {
  status?: string | null;
};

const SalesInvoicingStatus = ({ status }: SalesInvoicingStatusProps) => {
  if (!status) return null;
  // Scheduled is not a stored status: a draft the daily run will post.
  const color =
    status === "Scheduled"
      ? "blue"
      : SALES_INVOICE_STATUS_COLOR_MAP[
          status as Database["public"]["Enums"]["salesInvoiceStatus"]
        ];
  if (!color) return null;

  return <Status color={color}>{status}</Status>;
};

export default SalesInvoicingStatus;
