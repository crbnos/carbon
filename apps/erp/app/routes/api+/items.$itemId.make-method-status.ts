// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import type { LoaderFunctionArgs } from "react-router";

/**
 * Lightweight status check for the "Add Affected Item" modal: does this item have
 * an Active make method? When it doesn't (its current method is still an
 * un-activated Draft — the common case), adding a Version change promotes that
 * Draft to Active, which the modal warns about before the user commits.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, anyOf(ITEM_PAGES, "View"));

  const { itemId } = params;
  if (!itemId) return { hasActiveMethod: false, hasAnyMethod: false };

  const methods = await api.items.getMakeMethods({ itemId });
  const rows = methods.data ?? [];

  return {
    hasAnyMethod: rows.length > 0,
    hasActiveMethod: rows.some((m) => m.status === "Active")
  };
}
