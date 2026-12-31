// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { formatQuantity, rateFormatOptions } from "@carbon/utils/format";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { ActionFunctionArgs } from "react-router";

/** The Recalculate confirm dialog toasts `{ success, message }`. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["itemId"] });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.items.recalculateItemCost({
    itemId: input.params.itemId
  });
  if (result.error) return { success: false, message: result.error.message };
  const { unitCost } = result.data;
  const { locale } = getPreferenceHeaders(args.request);
  const currency = await api.accounting.getBaseCurrency({});
  // The cost is already saved. Keep its full scale if display settings fail.
  const price = currency.error
    ? formatQuantity(unitCost, locale)
    : new Intl.NumberFormat(
        locale,
        rateFormatOptions(currency.data.code, currency.data.decimalPlaces)
      ).format(unitCost);
  return {
    success: true,
    message: `Unit cost updated to ${price}`
  };
}
