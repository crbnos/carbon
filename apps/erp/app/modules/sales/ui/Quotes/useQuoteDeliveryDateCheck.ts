// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RefreshRate, useLoaderQuery } from "@carbon/query";
import { useDebounce } from "@carbon/react";
import { useEffect, useState } from "react";
import { useSpinDelay } from "spin-delay";
import {
  CHECK_DEBOUNCE_MS,
  SPINNER_DELAY_MS
} from "~/modules/sales/ui/SalesOrder/useDeliveryDateCheck";
import type { loader } from "~/routes/api+/quote.$quoteId.delivery-date";
import { path } from "~/utils/path";

export type QuoteDeliveryDateEntry = {
  quoteLineId: string;
  quantity: number;
  /** the lead time on screen; omitted, the server reads the saved one */
  leadTime?: number;
};

/**
 * The delivery date check of a quote's quantity breaks: a cached read of
 * `api+/quote.$quoteId.delivery-date`, sent 400 ms after the last edit, as
 * the sales order line form asks. The last answer stays while a new one
 * loads.
 */
export function useQuoteDeliveryDateCheck({
  quoteId,
  entries,
  enabled
}: {
  quoteId: string;
  entries: QuoteDeliveryDateEntry[];
  enabled: boolean;
}) {
  const encoded = entries
    .filter((entry) => entry.quantity > 0)
    .map((entry) =>
      [entry.quoteLineId, entry.quantity, entry.leadTime]
        .filter((part) => part !== undefined)
        .join(":")
    );
  const url =
    enabled && encoded.length > 0
      ? path.to.api.quoteDeliveryDate(quoteId, encoded)
      : null;

  const [askedUrl, setAskedUrl] = useState(url);
  const debounceAsk = useDebounce(setAskedUrl, CHECK_DEBOUNCE_MS);
  useEffect(() => {
    debounceAsk(url);
    // oxlint-disable-next-line react/exhaustive-deps -- `debounceAsk` is a new function on each render over the same timer, so only the URL decides when to ask
  }, [url]);

  // A check that is switched off stops at once; only a new check waits.
  const query = useLoaderQuery<typeof loader>(url === null ? null : askedUrl, {
    staleTime: RefreshRate.High,
    keepPreviousData: true
  });
  const failed = query.isError || Boolean(query.data?.error);
  // Switched off, the query still holds the previous answer.
  const checks = url === null || failed ? [] : (query.data?.data?.checks ?? []);

  const showSpinner = useSpinDelay(query.isFetching, {
    delay: SPINNER_DELAY_MS
  });

  return {
    checks,
    /** some break is checked: its level is not None */
    isChecked: checks.some((check) => check.control !== "None"),
    checkFor: (quoteLineId: string, quantity: number) =>
      checks.find(
        (check) =>
          check.quoteLineId === quoteLineId && check.quantity === quantity
      ) ?? null,
    failed: failed && !query.isFetching,
    /** the answer shown is for an earlier lead time, or a check is slow */
    isUpdating: url !== askedUrl || query.isPlaceholderData || showSpinner,
    showSpinner
  };
}
