// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DocumentPage, DocumentSidebar } from "~/components/DocumentPage";
import {
  WarehouseTransferDocuments,
  WarehouseTransferHeader
} from "~/modules/inventory/ui/WarehouseTransfers";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  realtime: [
    { table: "warehouseTransfer", column: "id", param: "transferId" },
    {
      table: "warehouseTransferLine",
      column: "transferId",
      param: "transferId"
    }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Warehouse Transfer`, to: path.to.warehouseTransfers },
    (data) => data?.warehouseTransfer?.transferId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.warehouseTransfer?.transferId, "Warehouse Transfer");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Inventory.WarehouseTransfers.View
  );

  const { transferId } = params;
  if (!transferId) throw new Response("Not found", { status: 404 });

  const [warehouseTransfer, warehouseTransferLines] = await Promise.all([
    api.inventory.getWarehouseTransfer({ transferId }),
    api.inventory.getWarehouseTransferLines({ transferId })
  ]);

  if (warehouseTransfer.error) {
    throw redirect(
      path.to.warehouseTransfers,
      await flash(
        request,
        error(warehouseTransfer.error, "Failed to load warehouse transfer")
      )
    );
  }

  if (warehouseTransferLines.error) {
    throw redirect(
      path.to.warehouseTransfers,
      await flash(
        request,
        error(
          warehouseTransferLines.error,
          "Failed to load warehouse transfer lines"
        )
      )
    );
  }

  return {
    warehouseTransfer: warehouseTransfer.data,
    warehouseTransferLines: warehouseTransferLines.data ?? [],
    relatedItems: api.inventory
      .getWarehouseTransferRelatedItems({ transferId })
      .then(dataOrThrow)
  };
}

export default function WarehouseTransferRoute() {
  const { warehouseTransfer } = useLoaderData<typeof loader>();

  return (
    <DocumentPage
      header={<WarehouseTransferHeader />}
      sidebar={
        <DocumentSidebar
          documents={<WarehouseTransferDocuments />}
          activity={{
            entityType: "warehouseTransfer",
            entityId: warehouseTransfer.id,
            refreshKey: `${warehouseTransfer.updatedAt ?? ""}:${warehouseTransfer.status}`
          }}
        />
      }
    >
      <RecordOutlet />
    </DocumentPage>
  );
}
