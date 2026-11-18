// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { carbon } from "@carbon/api/carbon.server";
import { cachedClientLoader, RefreshRate } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { shippingCarrierType } from "~/modules/inventory/inventory.models";

/**
 * The carrier service levels a shipping method can link to, for one carrier
 * (`?carrier=UPS`): the shipping method drawer's Carrier Service field.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const carrier = new URL(request.url).searchParams.get("carrier");
  const known = shippingCarrierType.find((value) => value === carrier);
  if (!known) {
    return data(
      { available: false, serviceLevels: [], error: null },
      { status: 400 }
    );
  }
  const result = await (
    await carbon(request)
  ).inventory.getCarrierServiceLevels({ carrier: known });
  return result.data ?? { available: false, serviceLevels: [], error: null };
}

export const clientLoader = cachedClientLoader<typeof loader>({
  staleTime: RefreshRate.Medium
});
