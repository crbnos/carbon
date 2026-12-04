// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type CustomerAssetStatus = Database["public"]["Enums"]["customerAssetStatus"];

/**
 * Where a unit a customer owns is: in service at the customer, at the depot on a return, or returned for good.
 */
export const customerAssetStatus =
  /* @__PURE__ */ defineMachine<CustomerAssetStatus>({
    table: "customerAsset",
    column: "status",
    noun: "customer asset",
    states: ["In Service", "At Depot", "Returned"],
    initial: ["In Service"],
    moves: {
      "In Service": ["At Depot", "Returned"],
      "At Depot": ["In Service", "Returned"],
      // A returned asset ships again (`upsertShippedCustomerAssets`, a sales
      // return's shipment) or comes in for service (`createServiceJobsForReturn`).
      Returned: ["In Service", "At Depot"]
    }
  });
