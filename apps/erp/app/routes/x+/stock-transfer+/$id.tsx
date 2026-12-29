// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DocumentPage, DocumentSidebar } from "~/components/DocumentPage";
import { getStockTransferLiveBins } from "~/modules/inventory/inventory.service";
import StockTransferDocuments from "~/modules/inventory/ui/StockTransfers/StockTransferDocuments";
import StockTransferHeader from "~/modules/inventory/ui/StockTransfers/StockTransferHeader";
import StockTransferLines from "~/modules/inventory/ui/StockTransfers/StockTransferLines";
import StockTransferNotes from "~/modules/inventory/ui/StockTransfers/StockTransferNotes";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

const logger = getLogger("erp", "inventory");

export const handle: Handle = {
  realtime: [
    { table: "stockTransfer", column: "id", param: "id" },
    { table: "stockTransferLine", column: "stockTransferId", param: "id" },
    {
      // Stock placed in, or taken from, a bin while the transfer is open.
      table: "itemLedger",
      filter: ({ data }) => {
        const itemIds = [
          ...new Set(
            (data?.stockTransferLines ?? [])
              .map((line: { itemId?: string | null }) => line.itemId)
              .filter((id: string | null | undefined): id is string => !!id)
          )
        ];
        return itemIds.length ? `itemId=in.(${itemIds.join(",")})` : false;
      }
    }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Stock Transfers`, to: path.to.stockTransfers },
    (data) => data?.stockTransfer?.stockTransferId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.stockTransfer?.stockTransferId, "Stock Transfer");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Inventory.StockTransfers.View
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [stockTransfer, stockTransferLines, liveBins] = await Promise.all([
    api.inventory.getStockTransfer({ stockTransferId: id }),
    api.inventory.getStockTransferLines({ stockTransferId: id }),
    getStockTransferLiveBins(client, id, companyId)
  ]);

  if (stockTransfer.error) {
    throw redirect(
      path.to.stockTransfers,
      await flash(
        request,
        error(stockTransfer.error, "Failed to load stockTransfer")
      )
    );
  }

  if (liveBins.error) {
    logger.error("Failed to read the live bins of a stock transfer", {
      stockTransferId: id,
      error: liveBins.error
    });
  }

  if (stockTransfer.data.companyId !== companyId) {
    throw redirect(path.to.stockTransfers);
  }

  return {
    stockTransfer: stockTransfer.data,
    // Without the bins a line still shows its From, so the page loads.
    stockTransferLines: (stockTransferLines.data ?? []).map((line) => ({
      ...line,
      liveStorageUnits: liveBins.error
        ? undefined
        : (liveBins.data.get(line.id ?? "") ?? [])
    }))
  };
}

export default function StockTransferRoute() {
  const { stockTransfer } = useLoaderData<typeof loader>();

  return (
    <>
      <DocumentPage
        header={<StockTransferHeader />}
        sidebar={
          <DocumentSidebar
            documents={<StockTransferDocuments />}
            activity={{
              entityType: "stockTransfer",
              entityId: stockTransfer.id,
              refreshKey: `${stockTransfer.updatedAt ?? ""}:${stockTransfer.status}`
            }}
          />
        }
      >
        <StockTransferLines />
        <StockTransferNotes
          id={stockTransfer.id}
          notes={(stockTransfer.notes ?? {}) as JSONContent}
        />
      </DocumentPage>
      <RecordOutlet />
    </>
  );
}
