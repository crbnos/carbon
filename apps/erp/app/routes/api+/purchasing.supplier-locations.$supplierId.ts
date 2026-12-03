// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { tableReadGate } from "@carbon/database/access";
import { cachedClientLoader } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const authorized = await authorize(
    request,
    tableReadGate("supplierLocation").anyOf
  );

  const { supplierId } = params;

  if (!supplierId)
    return {
      data: []
    };

  const locations = await authorized.api.purchasing.getSupplierLocations({
    supplierId
  });
  if (locations.error) {
    return data(
      locations,
      await flash(
        request,
        error(locations.error, "Failed to get supplier locations")
      )
    );
  }

  return locations;
}

export const clientLoader = cachedClientLoader<typeof loader>();
