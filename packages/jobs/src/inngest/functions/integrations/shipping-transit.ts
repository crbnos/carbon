// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { refreshTransitEstimates } from "@carbon/ee/tracking.server";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";

/**
 * Asks the company's tracking provider (Shippo) for the transit days of one
 * lane, after an order's shipping is saved, and stores an estimate for each
 * shipping method linked to a carrier service level. Spec
 * .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md, section 10.
 *
 * One run at a time for each company. The same lane asked again within
 * 5 minutes is skipped: saving an order twice asks Shippo once. A provider
 * failure is logged and returned, not thrown, so it is not retried; the next
 * save of an order on the lane asks again.
 */
export const shippingTransitQuoteFunction = inngest.createFunction(
  {
    id: "shipping-transit-quote",
    concurrency: { key: "event.data.companyId", limit: 1 },
    rateLimit: {
      key: "event.data.companyId + '-' + event.data.locationId + '-' + event.data.customerLocationId",
      limit: 1,
      period: "5m"
    },
    retries: 2
  },
  { event: "carbon/shipping-transit.quote" },
  async ({ event, step, logger }) => {
    const { companyId, locationId, customerLocationId } = event.data;
    const result = await step.run("refresh", () =>
      refreshTransitEstimates(getJobDatabaseClient(), getCarbonServiceRole(), {
        companyId,
        locationId,
        customerLocationId
      })
    );
    if (result.status === "failed") {
      logger.warn("The carrier did not quote the lane", {
        companyId,
        locationId,
        customerLocationId,
        reason: result.reason,
        httpStatus: result.httpStatus
      });
    }
    return result;
  }
);
