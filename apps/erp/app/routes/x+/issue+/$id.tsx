// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { ITEM_PAGES, Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { RecordOutlet, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { PanelProvider, ResizablePanels } from "~/components/Layout/Panels";
import {
  getChangeNoticesForNonConformance,
  getItemFiles
} from "~/modules/items/items.service";
import type { IssueAssociationNode } from "~/modules/quality/types";
import {
  IssueAssociationsSkeleton,
  IssueAssociationsTree
} from "~/modules/quality/ui/Issue/IssueAssociations";
import IssueHeader from "~/modules/quality/ui/Issue/IssueHeader";
import IssueProperties from "~/modules/quality/ui/Issue/IssueProperties";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

const logger = getLogger("erp", "issue-detail");

export const handle: Handle = {
  appBarSubtitle: msg`Issue`,
  realtime: [
    { table: "nonConformance", column: "id", param: "id" },
    {
      table: "nonConformanceActionTask",
      column: "nonConformanceId",
      param: "id"
    },
    { table: "nonConformanceItem", column: "nonConformanceId", param: "id" }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Issues`, to: path.to.issues },
    (data) => data?.nonConformance?.nonConformanceId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.nonConformance?.nonConformanceId, "Issue");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId, client, api } = await authorize(
    request,
    Permissions.Quality.Issues.View,
    { bypassRls: true }
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [
    nonConformance,
    nonConformanceTypes,
    requiredActions,
    suppliers,
    tags,
    changeNotices
  ] = await Promise.all([
    api.quality.getIssue({ nonConformanceId: id }),
    api.quality.getIssueTypesList({}),
    api.quality.getRequiredActionsList({}),
    api.quality.getIssueSuppliers({ id }),
    api.shared.getTagsList({ table: "nonConformance" }),
    // Reverse Linked-NCR cross-link (4a): COs referencing this issue.
    getChangeNoticesForNonConformance(client, id, companyId)
  ]);

  if (nonConformance.error) {
    throw redirect(
      path.to.issues,
      await flash(request, error(nonConformance.error, "Failed to load issue"))
    );
  }

  // bypassRls makes `client` the service role, so the URL id is only proven to
  // exist — not to be this company's.
  if (nonConformance.data.companyId !== companyId) {
    logger.error("Issue is not in the caller's company", {
      companyId,
      issueId: id
    });
    throw redirect(path.to.issues);
  }

  return {
    associations: api.quality
      .getIssueAssociations({ nonConformanceId: id })
      .then(dataOrThrow),
    files: getItemFiles(client, id, companyId),
    nonConformance: nonConformance.data,
    nonConformanceTypes: nonConformanceTypes.data ?? [],
    requiredActions: requiredActions.data ?? [],
    suppliers: suppliers.data ?? [],
    tags: tags.data ?? [],
    changeNotices: changeNotices.data ?? []
  };
}

export default function IssueRoute() {
  const { t } = useLingui();
  const { associations, changeNotices } = useLoaderData<typeof loader>();
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");

  return (
    <PanelProvider>
      <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
        <IssueHeader />
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
          <div className="flex flex-grow overflow-hidden">
            <ResizablePanels
              explorerLabel={t`Associations`}
              explorer={
                <Suspense fallback={<IssueAssociationsSkeleton />}>
                  <Await resolve={associations}>
                    {(resolvedAssociations) => {
                      // Transform the raw associations data into the tree structure expected by IssueAssociationsTree
                      const tree: IssueAssociationNode[] = [
                        {
                          key: "items",
                          name: t`Item`,
                          pluralName: t`Items`,
                          pages: ITEM_PAGES,
                          children: resolvedAssociations.items
                        },
                        {
                          key: "jobOperations",
                          name: t`Job Operation`,
                          pluralName: t`Job Operations`,
                          pages: ["production.jobs"],
                          children: resolvedAssociations.jobOperations
                        },
                        {
                          key: "purchaseOrderLines",
                          name: t`Purchase Order`,
                          pluralName: t`Purchase Orders`,
                          pages: ["purchasing.purchaseOrders"],
                          children: resolvedAssociations.purchaseOrderLines
                        },
                        {
                          key: "salesOrderLines",
                          name: t`Sales Order`,
                          pluralName: t`Sales Orders`,
                          pages: ["sales.salesOrders"],
                          children: resolvedAssociations.salesOrderLines
                        },
                        {
                          key: "shipmentLines",
                          name: t`Shipment`,
                          pluralName: t`Shipments`,
                          pages: ["inventory.shipments"],
                          children: resolvedAssociations.shipmentLines
                        },
                        {
                          key: "receiptLines",
                          name: t`Receipt`,
                          pluralName: t`Receipts`,
                          pages: ["inventory.receipts"],
                          children: resolvedAssociations.receiptLines
                        },
                        {
                          key: "salesReturnOrderLines",
                          name: t`RMA Line`,
                          pluralName: t`RMA Lines`,
                          pages: ["sales.returns"],
                          children: resolvedAssociations.salesReturnOrderLines
                        },
                        {
                          key: "purchaseReturnOrderLines",
                          name: t`Supplier Return Line`,
                          pluralName: t`Supplier Return Lines`,
                          pages: ["purchasing.returns"],
                          children:
                            resolvedAssociations.purchaseReturnOrderLines
                        },
                        {
                          key: "trackedEntities",
                          name: t`Tracked Entity`,
                          pluralName: t`Tracked Entities`,
                          pages: ["inventory.trackedEntities"],
                          children: resolvedAssociations.trackedEntities
                        },
                        {
                          key: "customers",
                          name: t`Customer`,
                          pluralName: t`Customers`,
                          pages: ["sales.customers"],
                          children: resolvedAssociations.customers
                        },
                        {
                          key: "suppliers",
                          name: t`Supplier`,
                          pluralName: t`Suppliers`,
                          pages: ["purchasing.suppliers"],
                          children: resolvedAssociations.suppliers
                        },
                        {
                          key: "inspections",
                          name: t`Inspection`,
                          pluralName: t`Inspections`,
                          pages: ["quality.inspections"],
                          children:
                            (resolvedAssociations as any).inspections ?? []
                        },
                        {
                          key: "changeNotices",
                          name: t`Change Notice`,
                          pluralName: t`Change Notices`,
                          pages: ["parts.changeNotices"],
                          readOnly: true,
                          children: changeNotices.map((cn) => ({
                            id: cn.id,
                            documentId: cn.id,
                            documentReadableId: cn.changeOrderId,
                            documentLineId: "",
                            type: "changeNotices",
                            status: cn.status
                          }))
                        }
                      ];
                      return (
                        <IssueAssociationsTree
                          tree={tree}
                          nonConformanceId={id}
                          items={
                            resolvedAssociations.items?.map(
                              (i: any) => i.documentId
                            ) ?? undefined
                          }
                        />
                      );
                    }}
                  </Await>
                </Suspense>
              }
              content={
                <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent w-full">
                  <VStack spacing={4} className="p-4">
                    <RecordOutlet />
                  </VStack>
                </div>
              }
              properties={<IssueProperties key={id} />}
            />
          </div>
        </div>
      </div>
    </PanelProvider>
  );
}
