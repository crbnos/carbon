// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { itemDangerousGoodsValidator } from "~/modules/items/items.models";

/**
 * Saves the Dangerous Goods card of an item's Details tab. The item is the one
 * in the URL, whatever the form posted.
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(itemDangerousGoodsValidator).request(args, {
    params: ["itemId"]
  });
  if ("invalid" in input) return input.invalid;

  const { api } = await authorize(args.request);
  return api.items.setItemDangerousGoods({
    ...input.data,
    itemId: input.params.itemId
  });
}
