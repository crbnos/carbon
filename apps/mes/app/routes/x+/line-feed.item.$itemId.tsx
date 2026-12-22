// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { userContext } from "#/context";
import { getLineFeedItem } from "#/services/inventory.service";

const logger = getLogger("mes", "line-feed");

/** The line feed's part card: the item and its stock at the user's location. */
export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.all(
      Permissions.Mes.LineFeed.View,
      Permissions.Inventory.PickingLists.View
    )
  );
  const { itemId } = params;
  const locationId = context.get(userContext)?.locationId;
  if (!itemId || !locationId) {
    throw data({ message: "Not found" }, { status: 404 });
  }

  const result = await getLineFeedItem(client, {
    companyId,
    locationId,
    itemId
  });
  if (result.error) {
    logger.error("Failed to load a line feed part", {
      companyId,
      itemId,
      error: result.error
    });
    throw data({ message: "Failed to load the part" }, { status: 500 });
  }
  if (!result.data) throw data({ message: "Not found" }, { status: 404 });
  return result.data;
}
