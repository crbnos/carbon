// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDate } from "@carbon/utils/date";
import {
  ITEM_CUSTOM_FIELD_PREFIX,
  type MergeToken,
  type RowVars
} from "../../../template";
import { formatLinePartNumber } from "../../../utils/part-number";
import { addressVars, companyVars, linePartNumberVars, str } from "../textVars";
import type {
  PackingSlipData,
  PackingSlipRentalUnit,
  PackingSlipTrackedEntity
} from "./types";

/** Merge-field variable map for a Packing Slip. */
export function buildPackingSlipVars(
  data: Pick<
    PackingSlipData,
    | "shipment"
    | "customer"
    | "customerReference"
    | "sourceDocument"
    | "sourceDocumentId"
    | "shippingAddress"
    | "shippingMethod"
    | "paymentTerm"
    | "company"
    | "locale"
  >
): Record<MergeToken<"packingSlip">, string> {
  const s = data.shipment;
  const a = data.shippingAddress;
  // The source prints as "Sales Order: SO-1", so one without the other prints nothing.
  const hasSource = Boolean(data.sourceDocument && data.sourceDocumentId);

  return {
    "shipment.number": str(s?.shipmentId),
    "shipment.trackingNumber": str(s?.trackingNumber),
    "shipment.date": formatDate(s?.postingDate, undefined, data.locale),
    "shipment.sourceDocument": hasSource ? str(data.sourceDocument) : "",
    "shipment.sourceDocumentId": hasSource ? str(data.sourceDocumentId) : "",
    "shipment.customerReference": str(data.customerReference),
    "shipment.method": str(data.shippingMethod?.name),
    "shipment.paymentTerm": str(data.paymentTerm?.name),
    ...addressVars("customer", {
      name: data.customer?.name,
      addressLine1: a?.addressLine1,
      addressLine2: a?.addressLine2,
      city: a?.city,
      stateProvince: a?.stateProvince,
      postalCode: a?.postalCode,
      country: a?.countryCode
    }),

    ...companyVars(data.company)
  };
}

/**
 * The serial cell prints once per tracked entity with that entity's variables
 * (`buildPackingSlipEntityVars`); elsewhere in the row they list every entity.
 */
export function buildPackingSlipLineVars(
  line: PackingSlipData["shipmentLines"][number],
  entities: PackingSlipTrackedEntity[],
  data: Pick<PackingSlipData, "partNumberDisplayDraft" | "itemFacts" | "locale">
): RowVars<"packingSlip", "line"> &
  Record<`${typeof ITEM_CUSTOM_FIELD_PREFIX.packingSlip}${string}`, string> {
  const facts = line.itemId ? data.itemFacts?.[line.itemId] : undefined;
  const custom: Record<string, string> = {};
  for (const [id, value] of Object.entries(facts?.customFields ?? {})) {
    custom[`${ITEM_CUSTOM_FIELD_PREFIX.packingSlip}${id}`] = value;
  }
  const parts = {
    ours: line.itemReadableId,
    theirs: line.customerPartId,
    theirsRevision: line.customerPartRevision
  };
  return {
    ...custom,
    // The part numbers per the line's display choice.
    "line.item": formatLinePartNumber(
      "packingSlip",
      parts,
      line.partNumberDisplay,
      data.partNumberDisplayDraft
    ),
    ...linePartNumberVars(parts),
    "line.description": str(line.description),
    "line.shippedQuantity": str(line.shippedQuantity),
    "line.orderQuantity": str(line.orderQuantity),
    "line.unit": str(line.unitOfMeasure),
    "line.serialBatch": entities.map((e) => e.serialBatch).join(", "),
    "line.trackedEntityId": entities.map((e) => e.id).join(", "),
    "line.expirationDate": entities
      .map((e) => formatDate(e.expirationDate, undefined, data.locale))
      .filter(Boolean)
      .join(", "),
    "line.shelfLifeType": facts?.shelfLifeType ?? ""
  };
}

export function buildPackingSlipEntityVars(
  entity: PackingSlipTrackedEntity,
  locale: string
): Pick<
  RowVars<"packingSlip", "line">,
  "line.serialBatch" | "line.trackedEntityId" | "line.expirationDate"
> {
  return {
    "line.serialBatch": entity.serialBatch,
    "line.trackedEntityId": entity.id,
    "line.expirationDate": formatDate(entity.expirationDate, undefined, locale)
  };
}

/** One unit per row. */
export function buildPackingSlipRentalUnitVars(
  unit: PackingSlipRentalUnit
): RowVars<"packingSlip", "unit"> {
  return {
    "unit.name": str(unit.name),
    "unit.assetId": str(unit.assetReadableId),
    "unit.quantity": unit.quantity ?? "1",
    "unit.serial": str(unit.serialNumber)
  };
}
