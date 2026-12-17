// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import { cachedClientLoader } from "@carbon/query/cache";
import { data, type LoaderFunctionArgs } from "react-router";
import { quoteDeliveryDateCheckValidator } from "~/modules/sales/sales.models";

const logger = getLogger("erp", "quote-delivery-date");

/**
 * The delivery date check of a quote's quantity breaks, as the quote shows
 * them. A read, so the quote caches it by URL and does not revalidate.
 * Each `entry` is `quoteLineId:quantity[:leadTime]`.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { quoteId } = params;
  const entries = new URL(request.url).searchParams
    .getAll("entry")
    .map((entry) => {
      const [quoteLineId, quantity, leadTime] = entry.split(":");
      return {
        quoteLineId,
        quantity: Number(quantity),
        leadTime: leadTime ? Number(leadTime) : undefined
      };
    });
  const input = quoteDeliveryDateCheckValidator.safeParse({ quoteId, entries });
  if (!input.success) {
    logger.warning("Quote delivery date check got no valid entries", {
      quoteId,
      issues: input.error.issues
    });
    throw data(
      { error: "Each entry is quoteLineId:quantity[:leadTime]" },
      { status: 400 }
    );
  }

  const { api } = await authorize(request);
  const result = await api.sales.checkQuoteDeliveryDates(input.data);
  if (result.error) {
    logger.error("Quote delivery date check refused", {
      quoteId,
      error: result.error
    });
  }
  return result;
}

export const clientLoader = cachedClientLoader<typeof loader>();
