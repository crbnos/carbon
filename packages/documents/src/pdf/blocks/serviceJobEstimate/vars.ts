// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MergeToken, RowVars } from "../../../template";
import { companyVars, str } from "../textVars";
import type {
  ServiceJobEstimate,
  ServiceJobEstimateData,
  ServiceJobEstimateLine
} from "./types";

/** Merge-field variable map for a Service Estimate. The values arrive formatted. */
export function buildServiceJobEstimateVars(
  data: Pick<ServiceJobEstimateData, "estimate" | "company">
): Record<MergeToken<"serviceJobEstimate">, string> {
  const e: ServiceJobEstimate = data.estimate;
  return {
    "estimate.number": e.serviceJobId,
    "estimate.date": e.date,
    "estimate.total": e.total,
    "customer.name": str(e.customerName),
    "site.name": str(e.siteName),
    "site.address": str(e.siteAddress),
    "item.name": str(e.itemName),
    "item.serial": str(e.serial),
    "warranty.labor": str(e.laborWarranty),
    "warranty.parts": str(e.partsWarranty),
    ...companyVars(data.company)
  };
}

export function buildServiceJobEstimateLineVars(
  line: ServiceJobEstimateLine
): RowVars<"serviceJobEstimate", "line"> {
  return {
    "line.description": line.description,
    "line.quantity": line.quantity,
    "line.unitPrice": line.unitPrice,
    "line.total": line.amount
  };
}
