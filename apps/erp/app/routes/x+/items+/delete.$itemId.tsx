// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { classify, reasonText } from "@carbon/database/database-error";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { deleteItem } from "~/modules/items/items.service";
import { getDatabaseClient } from "~/services/database.server";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    anyOf(ITEM_PAGES, "Full")
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const deletion = await deleteItem(
    client,
    getDatabaseClient(),
    itemId,
    companyId
  );
  if (deletion.error) {
    // Postgres FK violations leak schema names ("violates foreign key
    // constraint trackedEntity_itemId_fkey on table trackedEntity").
    // Map the known item FKs (tracked entities, and inventory/cost ledger
    // history) to clear, actionable messages; any other failure shows a
    // trigger's own text or a generic one, never Postgres' own.
    const message = friendlyDeleteItemError(deletion.error);
    throw redirect(
      requestReferrer(request) ?? path.to.items,
      await flash(request, error(deletion.error, message))
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.items,
    await flash(request, success("Successfully deleted item"))
  );
}

function friendlyDeleteItemError(err: { code?: string; message?: string }) {
  const failure = classify(err);
  if (failure?.kind === "stillUsed") {
    if (failure.constraint === "trackedEntity_itemId_fkey") {
      return "Item has tracked entities linked to it and cannot be deleted. Deactivate the item instead.";
    }
    if (
      failure.constraint === "itemLedger_itemId_fkey" ||
      failure.constraint === "costLedger_itemId_fkey"
    ) {
      return "Item has inventory transactions or stock on hand and cannot be deleted. Deactivate the item instead.";
    }
    return "Item is still referenced by other records and cannot be deleted. Remove those references or deactivate the item instead.";
  }
  // A trigger's own refusal says why; Postgres' own text is for the log.
  return failure?.reason ? reasonText(failure.reason) : "Failed to delete item";
}
