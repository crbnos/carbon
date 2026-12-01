// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDate } from "@carbon/utils/date";
import type { MergeToken, RowVars } from "../../../template";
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

/** An entity created before serial numbers were stored prints its id. */
const serialBatchNumber = (entity: PackingSlipTrackedEntity) =>
  entity.readableId || entity.id;

/** One tracked entity's variables, for the serial cell printed once per entity. */
export function buildPackingSlipEntityVars(
  entity: PackingSlipTrackedEntity
): Pick<
  RowVars<"packingSlip", "line">,
  "line.serialBatch" | "line.trackedEntityId"
> {
  return {
    "line.serialBatch": serialBatchNumber(entity),
    "line.trackedEntityId": entity.id
  };
}

/** Elsewhere in the row, the entity variables list every entity of the line. */
export function buildPackingSlipLineVars(
  line: PackingSlipData["shipmentLines"][number],
  entities: PackingSlipTrackedEntity[],
  data: Pick<PackingSlipData, "partNumberDisplayDraft">
): RowVars<"packingSlip", "line"> {
  const parts = {
    ours: line.itemReadableId,
    theirs: line.customerPartId,
    theirsRevision: line.customerPartRevision
  };
  return {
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
    "line.serialBatch": entities.map(serialBatchNumber).join(", "),
    "line.trackedEntityId": entities.map((e) => e.id).join(", ")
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
