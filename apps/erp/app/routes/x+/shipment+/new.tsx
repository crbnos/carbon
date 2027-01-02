// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { shipmentSourceDocumentType } from "~/modules/inventory/inventory.models";
import { shipmentLinesFlash } from "~/modules/inventory/inventory.utils";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Shipments`,
  to: path.to.shipments
};

const source = z.object({
  sourceDocument: zfd.text(z.enum(shipmentSourceDocumentType).optional()),
  sourceDocumentId: zfd.text(z.string().optional()),
  dueBy: zfd.text(z.string().optional())
});

/** A failed create goes back to the document it started from. */
function sourcePath({
  sourceDocument,
  sourceDocumentId = ""
}: z.output<typeof source>) {
  switch (sourceDocument) {
    case "Sales Order":
      return path.to.salesOrder(sourceDocumentId);
    case "Sales Return Order":
      return path.to.salesReturnOrderDetails(sourceDocumentId);
    case "Purchase Return Order":
      return path.to.purchaseReturnOrderDetails(sourceDocumentId);
    case "Purchase Order":
      return path.to.purchaseOrder(sourceDocumentId);
    case "Outbound Transfer":
      return path.to.warehouseTransferDetails(sourceDocumentId);
    case "Rental Agreement":
      return path.to.rentalAgreementDetails(sourceDocumentId);
    case "Customer Contract":
      return path.to.contractDetails(sourceDocumentId);
    default:
      return path.to.shipments;
  }
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(source).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.inventory.createShipment(input.data);
  return respond(args.request, result).redirect(
    result.data
      ? path.to.shipmentDetails(result.data.id)
      : sourcePath(input.data),
    shipmentLinesFlash(result.data?.warnings ?? [])
  );
}
