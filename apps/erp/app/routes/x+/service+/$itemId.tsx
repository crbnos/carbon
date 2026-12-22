// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import {
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  RecordOutlet,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useRouteData
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Suspense, useState } from "react";
import { LuSearch } from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { ResizablePanels } from "~/components/Layout";
import { flattenTree } from "~/components/TreeView";
import { usePersistentPageTab } from "~/hooks/usePersistentPageTab";
import {
  getItemFlags,
  getMakeMethodByIdOnce,
  getMakeMethodsOnce,
  streamItemSupersession
} from "~/modules/items/items.service";
import type { ItemFile, ServiceSummary } from "~/modules/items/types";
import { BoMActions, BoMExplorer } from "~/modules/items/ui/Item";
import type { UsedInNode } from "~/modules/items/ui/Item/UsedIn";
import { UsedInSkeleton, UsedInTree } from "~/modules/items/ui/Item/UsedIn";
import { ServiceHeader, ServiceProperties } from "~/modules/items/ui/Services";
import type { Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Services`,
  to: path.to.services
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.serviceSummary?.readableIdWithRevision, "Service");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Services.View,
    { bypassRls: true }
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const taxable = getItemFlags(client, itemId, companyId);

  const { supersession, supersededBy } = streamItemSupersession(
    client,
    itemId,
    companyId
  );

  const [serviceSummary, supplierParts, tags] = await Promise.all([
    api.items.getService({ itemId }),
    api.items.getSupplierParts({ id: itemId }),
    api.shared.getTagsList({ table: "service" })
  ]);

  if (serviceSummary.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(serviceSummary.error, "Failed to load service summary")
      )
    );
  }

  const url = new URL(request.url);
  const requestedMethodId = url.searchParams.get("methodId");

  const methodTree = getMakeMethodsOnce(client, itemId, companyId).then(
    async (makeMethods) => {
      const makeMethod = requestedMethodId
        ? (makeMethods.data?.find((m) => m.id === requestedMethodId) ??
          makeMethods.data?.find((m) => m.status === "Active") ??
          makeMethods.data?.[0])
        : (makeMethods.data?.find((m) => m.status === "Active") ??
          makeMethods.data?.[0]);
      if (!makeMethod) return null;

      const fullMethod = await getMakeMethodByIdOnce(
        client,
        makeMethod.id,
        companyId
      );
      if (fullMethod.error || !fullMethod.data) return null;

      const tree = await api.items.getMethodTree({
        makeMethodId: fullMethod.data.id
      });
      if (tree.error) return null;

      const methods = tree.data.length > 0 ? flattenTree(tree.data[0]) : [];

      return {
        makeMethod: fullMethod.data,
        methods
      };
    }
  );

  return {
    serviceSummary: serviceSummary.data,
    taxable: (await taxable).data?.taxable ?? true,
    supersession,
    supersededBy,
    files: api.items.getItemFiles({ itemId }).then(dataOrThrow),
    supplierParts: supplierParts.data ?? [],
    makeMethods: getMakeMethodsOnce(client, itemId, companyId),
    tags: tags.data ?? [],
    usedIn: api.items.getPartUsedIn({ itemId }).then(dataOrThrow),
    methodTree
  };
}

export default function ServiceRoute() {
  const { t } = useLingui();
  const [explorerTab, setExplorerTab] = usePersistentPageTab(
    "item-explorer",
    ["manufacturing", "used-in"],
    "manufacturing"
  );
  const { itemId } = useParams();
  if (!itemId) throw new Error("Could not find itemId");

  const serviceData = useRouteData<{
    serviceSummary: ServiceSummary;
    files: Promise<ItemFile[]>;
  }>(path.to.service(itemId));

  if (!serviceData) throw new Error("Could not find service data");

  const { usedIn, methodTree } = useLoaderData<typeof loader>();

  const isManufactured =
    serviceData.serviceSummary?.replenishmentSystem !== "Buy";

  const [filterText, setFilterText] = useState("");

  const renderUsedInTree = (resolvedUsedIn: Awaited<typeof usedIn>) => {
    const {
      issues,
      jobs,
      purchaseOrderLines,
      quoteLines,
      salesOrderLines,
      supplierQuotes,
      jobMaterialUsage
    } = resolvedUsedIn;

    const tree: UsedInNode[] = [
      {
        key: "issues",
        name: t`Issues`,
        pages: ["quality.issues"],
        children: issues
      },
      {
        key: "jobs",
        name: t`Jobs`,
        pages: ["production.jobs"],
        children: jobs.map((job) => ({
          ...job,
          methodType: "Make to Order"
        }))
      },
      {
        key: "purchaseOrderLines",
        name: t`Purchase Orders`,
        pages: ["purchasing.purchaseOrders"],
        children: purchaseOrderLines.map((po) => ({
          ...po,
          methodType: "Purchase to Order"
        }))
      },
      {
        key: "quoteLines",
        name: t`Quotes`,
        pages: ["sales.quotes"],
        children: quoteLines
      },
      {
        key: "salesOrderLines",
        name: t`Sales Orders`,
        pages: ["sales.salesOrders"],
        children: salesOrderLines
      },
      {
        key: "supplierQuotes",
        name: t`Supplier Quotes`,
        pages: ["purchasing.supplierQuotes"],
        children: supplierQuotes
      }
    ];

    return (
      <UsedInTree
        tree={tree}
        revisions={serviceData.serviceSummary?.revisions}
        itemReadableId={serviceData.serviceSummary?.readableId ?? ""}
        itemReadableIdWithRevision={
          serviceData.serviceSummary?.readableIdWithRevision ?? ""
        }
        jobMaterialUsage={jobMaterialUsage}
        filterText={filterText}
        hideSearch
      />
    );
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
      <ServiceHeader key={itemId} />
      <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
        <div className="flex flex-grow overflow-hidden">
          <ResizablePanels
            explorerLabel={isManufactured ? t`Manufacturing` : t`Used In`}
            explorer={
              <div className="flex flex-col h-full">
                {isManufactured ? (
                  <Tabs
                    value={explorerTab}
                    onValueChange={setExplorerTab}
                    className="flex flex-col h-full"
                  >
                    <div className="px-2 pt-2 flex-shrink-0">
                      <TabsList className="grid grid-cols-2 w-full">
                        <TabsTrigger value="manufacturing">
                          <Trans>Manufacturing</Trans>
                        </TabsTrigger>
                        <TabsTrigger value="used-in">
                          <Trans>Used In</Trans>
                        </TabsTrigger>
                      </TabsList>
                    </div>
                    <HStack className="w-full justify-between flex-shrink-0 p-2 pb-0">
                      <InputGroup size="sm" className="flex flex-grow">
                        <InputLeftElement>
                          <LuSearch className="h-4 w-4" />
                        </InputLeftElement>
                        <Input
                          aria-label={t`Filter manufacturing and used in`}
                          placeholder={t`Search...`}
                          value={filterText}
                          onChange={(e) => setFilterText(e.target.value)}
                        />
                      </InputGroup>
                      <Suspense fallback={null}>
                        <Await resolve={methodTree}>
                          {(resolved) =>
                            resolved ? (
                              <BoMActions
                                makeMethodId={resolved.makeMethod.id}
                              />
                            ) : null
                          }
                        </Await>
                      </Suspense>
                    </HStack>
                    <div className="flex-1 overflow-y-auto">
                      <TabsContent value="manufacturing">
                        <Suspense
                          fallback={
                            <div className="flex w-full items-center justify-center p-4">
                              <Spinner className="h-6 w-6" />
                            </div>
                          }
                        >
                          <Await resolve={methodTree}>
                            {(resolved) =>
                              resolved ? (
                                <div className="w-full p-2">
                                  <BoMExplorer
                                    itemType="Service"
                                    makeMethod={resolved.makeMethod}
                                    methods={resolved.methods}
                                    methodId={resolved.makeMethod.id}
                                    filterText={filterText}
                                    hideSearch
                                  />
                                </div>
                              ) : null
                            }
                          </Await>
                        </Suspense>
                      </TabsContent>
                      <TabsContent value="used-in">
                        <Suspense fallback={<UsedInSkeleton />}>
                          <Await resolve={usedIn}>{renderUsedInTree}</Await>
                        </Suspense>
                      </TabsContent>
                    </div>
                  </Tabs>
                ) : (
                  <>
                    <HStack className="w-full justify-between flex-shrink-0 p-2 pb-0">
                      <InputGroup size="sm" className="flex flex-grow">
                        <InputLeftElement>
                          <LuSearch className="h-4 w-4" />
                        </InputLeftElement>
                        <Input
                          aria-label={t`Filter where used`}
                          placeholder={t`Search...`}
                          value={filterText}
                          onChange={(e) => setFilterText(e.target.value)}
                        />
                      </InputGroup>
                    </HStack>
                    <div className="flex-1 overflow-y-auto">
                      <Suspense fallback={<UsedInSkeleton />}>
                        <Await resolve={usedIn}>{renderUsedInTree}</Await>
                      </Suspense>
                    </div>
                  </>
                )}
              </div>
            }
            content={
              <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-y-auto scrollbar-hide w-full">
                <RecordOutlet />
              </div>
            }
            properties={<ServiceProperties key={itemId} />}
          />
        </div>
      </div>
    </div>
  );
}
