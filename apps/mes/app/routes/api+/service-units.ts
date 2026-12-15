// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { getServiceUnitsBySerial } from "#/services/service.service";

const log = getLogger("mes", "service");

/**
 * The units a scanned serial names, for a new service job: sold customer
 * assets and units On Rent. Any employee reads them, as customer assets
 * allow; read as the system, so a rented unit shows without rental agreement
 * access.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId } = await authorize(request, {});
  const serial = new URL(request.url).searchParams.get("serial")?.trim();
  if (!serial) return [];

  const units = await getServiceUnitsBySerial(
    getCarbonServiceRole(),
    companyId,
    serial
  );
  if (units.error) {
    log.error("Failed to look up the service units", {
      companyId,
      error: units.error
    });
    throw new Response("Failed to look up the serial", { status: 500 });
  }
  return units.data;
}
