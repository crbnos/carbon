// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useParams } from "react-router";
import { PanelProvider, ResizablePanels } from "~/components/Layout/Panels";
import {
  getSalesReturnOrderLineServiceJobs,
  getSalesReturnOrderRelatedItems
} from "~/modules/sales/sales.service";
import {
  SalesReturnOrderExplorer,
  SalesReturnOrderHeader,
  SalesReturnOrderProperties
} from "~/modules/sales/ui/SalesReturnOrders";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  realtime: [
    { table: "salesReturnOrder", column: "id", param: "id" },
    { table: "salesReturnOrderLine", column: "salesReturnOrderId", param: "id" }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`RMAs`, to: path.to.salesReturnOrders },
    (data) => data?.salesReturnOrder?.salesReturnOrderId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.salesReturnOrder?.salesReturnOrderId, "Sales Return Order");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Sales.Returns.View
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [salesReturnOrder, lines] = await Promise.all([
    api.sales.getSalesReturnOrder({ salesReturnOrderId: id }),
    api.sales.getSalesReturnOrderLines({ salesReturnOrderId: id })
  ]);

  if (salesReturnOrder.error) {
    throw redirect(
      path.to.salesReturnOrders,
      await flash(
        request,
        error(salesReturnOrder.error, "Failed to load sales return order")
      )
    );
  }

  if (companyId !== salesReturnOrder.data?.companyId) {
    throw redirect(path.to.salesReturnOrders);
  }

  // A Service or Warranty line shows its service job and offers its next
  // step from the job's status.
  const lineIds = (lines.data ?? []).map((line) => line.id);
  const serviceJobs =
    lineIds.length > 0
      ? await getSalesReturnOrderLineServiceJobs(client, lineIds, companyId)
      : { data: [] };

  return {
    salesReturnOrder: salesReturnOrder.data,
    lines: (lines.data ?? []).map((line) => ({
      ...line,
      serviceJob: (serviceJobs.data ?? []).filter(
        (job) => job.salesReturnOrderLineId === line.id
      )
    })),
    relatedItems: getSalesReturnOrderRelatedItems(client, id, companyId)
  };
}

export default function SalesReturnOrderRoute() {
  const params = useParams();
  const { id } = params;
  if (!id) throw new Error("Could not find id");

  return (
    <PanelProvider>
      <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
        <SalesReturnOrderHeader />
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
          <div className="flex flex-grow overflow-hidden">
            <ResizablePanels
              explorer={<SalesReturnOrderExplorer />}
              content={
                <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent w-full">
                  <VStack spacing={4} className="p-4">
                    <RecordOutlet />
                  </VStack>
                </div>
              }
              properties={<SalesReturnOrderProperties key={id} />}
            />
          </div>
        </div>
      </div>
    </PanelProvider>
  );
}
