// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getDangerousGoodsOfLines } from "@carbon/lib/shipment-dangerous-goods.server";
import { getLogger } from "@carbon/logger";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DocumentPage, DocumentSidebar } from "~/components/DocumentPage";
import { getRentalShipmentLines } from "~/modules/inventory/inventory.service";
import { getShipmentTracking } from "~/modules/inventory/inventory.utils";
import type { RentalShipmentLine } from "~/modules/inventory/types";
import {
  ShipmentDocuments,
  ShipmentHeader
} from "~/modules/inventory/ui/Shipments";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

const logger = getLogger("erp", "shipment");

export const handle: Handle = {
  realtime: [
    { table: "shipment", column: "id", param: "shipmentId" },
    { table: "shipmentLine", column: "shipmentId", param: "shipmentId" }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Shipments`, to: path.to.shipments },
    (data) => data?.shipment?.shipmentId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.shipment?.shipmentId, "Shipment");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Inventory.Shipments.View
  );

  const { shipmentId } = params;
  if (!shipmentId) throw new Error("Could not find shipmentId");

  const [shipment, shipmentLines, shipmentLineTracking] = await Promise.all([
    api.inventory.getShipment({ shipmentId }),
    api.inventory.getShipmentLines({ shipmentId }),
    getShipmentTracking(client, shipmentId, companyId)
  ]);

  if (shipment.error) {
    throw redirect(
      path.to.shipments,
      await flash(request, error(shipment.error, "Failed to load shipment"))
    );
  }

  if (shipment.data.companyId !== companyId) {
    throw redirect(path.to.shipments);
  }

  let fixedAssetLines: {
    id: string;
    salesOrderLineId: string;
    assetId: string;
    assetName: string | null;
    assetReadableId: string | null;
    description: string | null;
    shipped: boolean;
    serialNumber: string | null;
  }[] = [];

  if (shipment.data.sourceDocument === "Sales Order") {
    const serviceRole = getCarbonServiceRole();
    const faLineRecords = await serviceRole
      .from("shipmentFixedAssetLine")
      .select(
        "id, salesOrderLineId, shipped, serialNumber, salesOrderLine:salesOrderLineId(assetId, description, fixedAsset:assetId(name, fixedAssetId, serialNumber))"
      )
      .eq("shipmentId", shipmentId)
      .eq("companyId", companyId)
      .not("salesOrderLineId", "is", null);

    fixedAssetLines = (faLineRecords.data ?? [])
      .filter((row) => {
        const sol = row.salesOrderLine as any;
        return sol?.assetId;
      })
      .map((row) => {
        const sol = row.salesOrderLine as any;
        return {
          id: row.id,
          salesOrderLineId: row.salesOrderLineId,
          assetId: sol.assetId,
          assetName: sol.fixedAsset?.name ?? null,
          assetReadableId: sol.fixedAsset?.fixedAssetId ?? null,
          description: sol.description,
          shipped: row.shipped,
          serialNumber: row.serialNumber ?? sol.fixedAsset?.serialNumber ?? null
        };
      });
  }

  let rentalLines: RentalShipmentLine[] = [];

  if (shipment.data.sourceDocument === "Rental Agreement") {
    // Service role: rentalAgreementLine needs View on Rental Agreements, which an inventory
    // user may not hold.
    const rentalLineRecords = await getRentalShipmentLines(
      getCarbonServiceRole(),
      shipmentId,
      companyId
    );
    if (rentalLineRecords.error) {
      throw redirect(
        path.to.shipments,
        await flash(
          request,
          error(rentalLineRecords.error, "Failed to load the rental units")
        )
      );
    }

    rentalLines = (rentalLineRecords.data ?? []).map((row) => {
      // The read filters out rows with no rental line.
      const line = row.rentalAgreementLine!;
      return {
        id: row.id,
        rentalAgreementLineId: row.rentalAgreementLineId!,
        shipped: row.shipped,
        meter: row.meter === null ? null : Number(row.meter),
        unitName: line.fixedAsset?.name ?? line.item?.name ?? "Rental unit",
        thumbnailPath: line.item?.thumbnailPath ?? null,
        itemType: line.item?.type ?? null,
        assetReadableId: line.fixedAsset?.fixedAssetId ?? null,
        serialNumber:
          line.fixedAsset?.serialNumber ??
          line.trackedEntity?.readableId ??
          null,
        lineStatus: line.status
      };
    });
    // By unit, like ordinary lines by part number, so the list holds still.
    rentalLines.sort((a, b) =>
      (a.assetReadableId ?? a.unitName).localeCompare(
        b.assetReadableId ?? b.unitName
      )
    );
  }

  // A contract delivery's typed serials, by line: the `shipmentLines` view
  // predates `shipmentLine.serialNumber`.
  let serialNumberByLineId: Record<string, string | null> = {};
  if (shipment.data.sourceDocument === "Customer Contract") {
    const serials = await client
      .from("shipmentLine")
      .select("id, serialNumber")
      .eq("shipmentId", shipmentId)
      .eq("companyId", companyId);
    serialNumberByLineId = Object.fromEntries(
      (serials.data ?? []).map((line) => [line.id, line.serialNumber])
    );
  }

  // What each line ships as, for its badge. Service role, pinned to the
  // company checked above: an inventory user may hold no right to read item
  // classifications. The badge is a marker, so a failed read shows none
  // instead of failing the page; the packing slip reads for itself.
  const dangerousGoods = await getDangerousGoodsOfLines(
    getCarbonServiceRole(),
    {
      companyId,
      shipmentId,
      status: shipment.data.status,
      lines: shipmentLines.data ?? []
    }
  );
  if (dangerousGoods.error) {
    logger.error("Failed to load the shipment's dangerous goods", {
      shipmentId,
      error: dangerousGoods.error
    });
  }

  return {
    shipment: shipment.data,
    shipmentLines: shipmentLines.data ?? [],
    serialNumberByLineId,
    dangerousGoods: dangerousGoods.data ?? {},
    fixedAssetLines,
    rentalLines,
    shipmentLineTracking: shipmentLineTracking.data ?? [],
    relatedItems: api.inventory
      .getShipmentRelatedItems({
        shipmentId,
        sourceDocumentId: shipment.data?.sourceDocumentId ?? ""
      })
      .then(dataOrThrow)
  };
}

export default function ShipmentRoute() {
  const { shipment } = useLoaderData<typeof loader>();

  return (
    <DocumentPage
      header={<ShipmentHeader />}
      sidebar={
        <DocumentSidebar
          documents={<ShipmentDocuments />}
          activity={{
            entityType: "shipment",
            entityId: shipment.id,
            refreshKey: `${shipment.updatedAt ?? ""}:${shipment.status}`
          }}
        />
      }
    >
      <RecordOutlet />
    </DocumentPage>
  );
}
