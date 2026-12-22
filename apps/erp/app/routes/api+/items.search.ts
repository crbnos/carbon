// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { cachedClientLoader } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { itemSearchValidator } from "~/modules/items/items.models";

const logger = getLogger("erp", "item-search");

/**
 * GET `?q=&types=Part,Tool&limit=20&after=` — a picker's page of the
 * company's active items whose ID or name holds `q`, ordered by ID:
 * `{ data: [{ id, readableIdWithRevision, name, type, unitOfMeasureCode,
 *   itemTrackingType, looseKit, defaultMethodType }], next }`. With `changeNoticeId`, that
 * notice's affected items are listed even while inactive.
 * Read as the caller, so only the item types they may view are listed.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const search = new URL(request.url).searchParams;
  const parsed = itemSearchValidator.safeParse({
    q: search.get("q") ?? undefined,
    types: search.get("types")?.split(",").filter(Boolean),
    limit: search.get("limit") || undefined,
    after: search.get("after") || undefined,
    changeNoticeId: search.get("changeNoticeId") || undefined
  });
  if (!parsed.success) {
    logger.warning("Item search refused: bad query", {
      issues: parsed.error.issues
    });
    throw data(
      { error: "Invalid item search", details: parsed.error.issues },
      { status: 400 }
    );
  }

  const { api } = await authorize(request, anyOf(ITEM_PAGES, "View"));
  const result = await api.items.searchItems(parsed.data);
  if (result.error) {
    throw data(
      { error: result.error.message },
      { status: result.error.status }
    );
  }
  return result.data;
}

export const clientLoader = cachedClientLoader<typeof loader>();
