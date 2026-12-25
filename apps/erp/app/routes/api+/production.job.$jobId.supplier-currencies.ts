// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { getJobSupplierCurrencies } from "~/modules/production/production.service";

const logger = getLogger("erp", "production");

/**
 * The currency of each supplier a job's outside operations can go to. The job
 * Release dialog offers a supplier only its orders in that currency. The
 * suppliers are read as the service role: `getJobSupplierCurrencies` says why.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Production.Jobs.View
  );
  const { jobId } = params;
  if (!jobId) throw data({ error: "A job is required" }, { status: 400 });

  const currencies = await getJobSupplierCurrencies(
    client,
    getCarbonServiceRole(),
    jobId,
    companyId
  );
  if (currencies.error) {
    logger.error("Failed to read the job's supplier currencies", {
      jobId,
      companyId,
      error: currencies.error
    });
    throw data(
      { error: "Failed to load the suppliers' currencies" },
      { status: 500 }
    );
  }
  return { currencies: currencies.data ?? [] };
}
