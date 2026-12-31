// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDangerousGoodsDescription } from "@carbon/utils/dangerous-goods";
import {
  ITEM_CUSTOM_FIELD_PREFIX,
  type MergeToken,
  type RowVars
} from "../../../template";
import {
  type DocumentFormats,
  formatDocumentDate,
  formatDocumentQuantity
} from "../../../utils/formats";
import { formatLinePartNumber } from "../../../utils/part-number";
import { addressVars, companyVars, linePartNumberVars, str } from "../textVars";
import type {
  PackingSlipData,
  PackingSlipRentalUnit,
  PackingSlipTrackedEntity
} from "./types";

type ShipmentLine = PackingSlipData["shipmentLines"][number];

/** What a line prints for its dangerous good; empty for any other line. */
function dangerousGoodsDescription(
  line: ShipmentLine,
  dangerousGoods: PackingSlipData["dangerousGoods"]
): string {
  return line.id == null
    ? ""
    : formatDangerousGoodsDescription(dangerousGoods?.[line.id]);
}

/** Merge-field variable map for a Packing Slip. */
export function buildPackingSlipVars(
  data: Pick<
    PackingSlipData,
    | "shipment"
    | "shipmentLines"
    | "dangerousGoods"
    | "emergencyPhone"
    | "customer"
    | "customerReference"
    | "sourceDocument"
    | "sourceDocumentId"
    | "shippingAddress"
    | "shippingMethod"
    | "paymentTerm"
    | "company"
    | "formats"
  >
): Record<MergeToken<"packingSlip">, string> {
  const s = data.shipment;
  const a = data.shippingAddress;
  // The source prints as "Sales Order: SO-1", so one without the other prints nothing.
  const hasSource = Boolean(data.sourceDocument && data.sourceDocumentId);
  // The telephone is for a dangerous good the slip lists: the table prints
  // only the lines that shipped, so the others do not count.
  const listsDangerousGoods = data.shipmentLines.some(
    (line) =>
      (line?.shippedQuantity ?? 0) > 0 &&
      dangerousGoodsDescription(line, data.dangerousGoods) !== ""
  );

  return {
    "shipment.number": str(s?.shipmentId),
    "shipment.trackingNumber": str(s?.trackingNumber),
    "shipment.date": formatDocumentDate(s?.postingDate, data.formats),
    "shipment.sourceDocument": hasSource ? str(data.sourceDocument) : "",
    "shipment.sourceDocumentId": hasSource ? str(data.sourceDocumentId) : "",
    "shipment.customerReference": str(data.customerReference),
    "shipment.method": str(data.shippingMethod?.name),
    "shipment.paymentTerm": str(data.paymentTerm?.name),
    "shipment.emergencyPhone": listsDangerousGoods
      ? str(data.emergencyPhone).trim()
      : "",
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
  line: ShipmentLine,
  entities: PackingSlipTrackedEntity[],
  data: Pick<
    PackingSlipData,
    "partNumberDisplayDraft" | "itemFacts" | "formats" | "dangerousGoods"
  >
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
    "line.shippedQuantity": formatDocumentQuantity(
      line.shippedQuantity,
      data.formats
    ),
    "line.orderQuantity": formatDocumentQuantity(
      line.orderQuantity,
      data.formats
    ),
    "line.unit": str(line.unitOfMeasure),
    "line.serialBatch": entities.map((e) => e.serialBatch).join(", "),
    "line.trackedEntityId": entities.map((e) => e.id).join(", "),
    "line.expirationDate": entities
      .map((e) => formatDocumentDate(e.expirationDate, data.formats))
      .filter(Boolean)
      .join(", "),
    "line.shelfLifeType": facts?.shelfLifeType ?? "",
    "line.dangerousGoods": dangerousGoodsDescription(line, data.dangerousGoods)
  };
}

export function buildPackingSlipEntityVars(
  entity: PackingSlipTrackedEntity,
  formats: Pick<DocumentFormats, "language" | "dateFormat">
): Pick<
  RowVars<"packingSlip", "line">,
  "line.serialBatch" | "line.trackedEntityId" | "line.expirationDate"
> {
  return {
    "line.serialBatch": entity.serialBatch,
    "line.trackedEntityId": entity.id,
    "line.expirationDate": formatDocumentDate(entity.expirationDate, formats)
  };
}

/** One unit per row. */
export function buildPackingSlipRentalUnitVars(
  unit: PackingSlipRentalUnit,
  { formats }: Pick<PackingSlipData, "formats">
): RowVars<"packingSlip", "unit"> {
  return {
    "unit.name": str(unit.name),
    "unit.assetId": str(unit.assetReadableId),
    "unit.quantity": [
      formatDocumentQuantity(unit.quantity ?? 1, formats),
      unit.unitOfMeasure
    ]
      .filter(Boolean)
      .join(" "),
    "unit.serial": str(unit.serialNumber)
  };
}
