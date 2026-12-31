// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import { cachedClientLoader } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";

const logger = getLogger("erp", "item-dangerous-goods");

/**
 * The item's dangerous goods classification, for the card on its Details tab.
 * `null` is a failed read, not "Not Assessed": the card then shows no form, so
 * a save cannot replace a classification nobody saw.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { itemId } = params;
  if (!itemId) return { dangerousGoods: null };

  const { api } = await authorize(request);
  const result = await api.items.getItemDangerousGoods({ itemId });
  if (result.error) {
    logger.error("Failed to load the dangerous goods classification", {
      itemId,
      error: result.error
    });
    return { dangerousGoods: null };
  }
  return { dangerousGoods: result.data };
}

export const clientLoader = cachedClientLoader<typeof loader>();
