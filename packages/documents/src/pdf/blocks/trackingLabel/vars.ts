// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getMESUrl } from "@carbon/env";
import { ITEM_CUSTOM_FIELD_PREFIX, type MergeToken } from "../../../template";
import type { Company } from "../../../types";
import type { LabelData } from "./types";

/** The company fields a label's variables read. */
export type LabelCompany = Pick<Company, "name" | "city" | "countryCode">;

/** Merge-field variable map for a tracking label, plus one `item.custom.<id>` per item custom field. */
export function buildLabelVars(
  item: Pick<LabelData, "item">["item"],
  company?: LabelCompany | null
): Record<MergeToken<"trackingLabel">, string> &
  Record<`${typeof ITEM_CUSTOM_FIELD_PREFIX.trackingLabel}${string}`, string> {
  const str = (v: unknown): string => (v == null ? "" : String(v));
  const custom: Record<string, string> = {};
  for (const [id, value] of Object.entries(item?.customFields ?? {})) {
    custom[`${ITEM_CUSTOM_FIELD_PREFIX.trackingLabel}${id}`] = value;
  }
  const fixed: Record<MergeToken<"trackingLabel">, string> = {
    "item.id": str(item?.itemId),
    "item.revision": str(item?.revision),
    "label.quantity": str(item?.quantity),
    "label.trackingType": str(item?.trackingType),
    "label.number": str(item?.number),
    "label.trackedEntityId": str(item?.trackedEntityId),
    "label.travelerUrl": item?.trackedEntityId
      ? `${getMESUrl()}/x/traveler/${item.trackedEntityId}`
      : "",
    "label.expirationDate": str(item?.expirationDate),
    "item.shelfLifeType": str(item?.shelfLifeType),
    "company.name": str(company?.name),
    "company.city": str(company?.city),
    "company.country": str(company?.countryCode)
  };
  return { ...custom, ...fixed };
}
