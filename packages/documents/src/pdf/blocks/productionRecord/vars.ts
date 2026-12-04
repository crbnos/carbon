// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MergeToken } from "../../../template";
import type { ProductionRecordPrint } from "./types";

/** Merge-field variables for the Production Record: the titles and the superseded notice print them. */
export function buildProductionRecordVars(
  data: Pick<
    ProductionRecordPrint,
    "version" | "identification" | "signOff" | "superseded"
  >
): Record<MergeToken<"productionRecord">, string> {
  const { identification: id, signOff, superseded } = data;
  return {
    "job.number": id.job,
    "job.item": id.item,
    "job.location": id.location,
    "job.startDate": id.startDate,
    "job.endDate": id.endDate,
    "record.version": data.version === null ? "" : String(data.version),
    "record.reviewedBy": signOff.reviewed.name,
    "record.reviewedDate": signOff.reviewed.date,
    "record.confirmedBy": signOff.confirmed.name,
    "record.confirmedDate": signOff.confirmed.date,
    "record.supersededBy":
      superseded?.version == null ? "" : String(superseded.version),
    "record.supersededDate": superseded?.date ?? "",
    "company.name": id.company
  };
}
