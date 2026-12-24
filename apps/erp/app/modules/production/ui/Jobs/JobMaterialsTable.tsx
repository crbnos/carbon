// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { consumableInWholeAssemblies } from "@carbon/database/supersession-pick";
import {
  Badge,
  Button,
  HStack,
  MenuIcon,
  MenuItem,
  NonNettableBadge,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, type ReactNode, useMemo } from "react";
import {
  LuArrowDown,
  LuArrowLeftRight,
  LuArrowUp,
  LuBookMarked,
  LuCalendarX,
  LuFactory,
  LuFlag,
  LuHash,
  LuPackageCheck,
  LuRefreshCcwDot,
  LuShoppingCart
} from "react-icons/lu";
import { Link, useFetcher, useParams } from "react-router";
import {
  exportOnlyColumn,
  Hyperlink,
  ItemLifecycleBadge,
  ItemThumbnail,
  MethodIcon,
  Table,
  TrackingTypeIcon
} from "~/components";
import { useFilters } from "~/components/Table/components/Filter/useFilters";
import { usePermissions, useRouteData, useUrlParams } from "~/hooks";
import { useNonNettableStorageUnits } from "~/hooks/useNonNettableStorageUnits";
import type { JobMaterialPick } from "~/modules/inventory/inventory.service";
import {
  ACTIVE_JOB_STATUSES,
  getJobOrderStatusCategory
} from "~/modules/production/production.models";
import type {
  ItemOrderStatus,
  Job,
  JobMaterial
} from "~/modules/production/types";
import { type Item, useItems } from "~/stores";
import { path } from "~/utils/path";
import { JobOrderStatusBadge } from "./JobOrderStatus";

type JobMaterialsTableProps = {
  data: JobMaterial[];
  count: number;
  nearExpiryWarningDays?: number | null;
  jobItemIds: string[];
  orderStatusByMaterialId: Record<string, ItemOrderStatus>;
  picksByMaterialId?: Record<string, JobMaterialPick[]>;
  consumeFirstByItemId?: Record<
    string,
    {
      successorItemId: string;
      successorReadableId: string;
      conversionFactor: number;
    }
  >;
};
function HeaderTooltip({ label, hint }: { label: ReactNode; hint: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help">{label}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{hint}</TooltipContent>
    </Tooltip>
  );
}

// Pull the supersession mode off a job-material row (RPC column not yet in the
// generated type). Drives the lifecycle badge on the material's item cell.
function rowSupersession(row: JobMaterial) {
  return (
    row as {
      supersessionMode?:
        | "Consume First"
        | "Prefer New"
        | "Stock Only"
        | "No Stock"
        | null;
    }
  ).supersessionMode;
}

const JobMaterialsTable = memo(
  ({
    data,
    count,
    nearExpiryWarningDays,
    jobItemIds,
    orderStatusByMaterialId,
    picksByMaterialId = {},
    consumeFirstByItemId = {}
  }: JobMaterialsTableProps) => {
    const { jobId } = useParams();
    const { t } = useLingui();
    const nonNettable = useNonNettableStorageUnits();
    if (!jobId) throw new Error("Job ID is required");

    // orderStatus is a derived value, not a real column, so its URL filter is
    // applied to the already-loaded rows here rather than in the query.
    const { getFilter } = useFilters();
    const orderStatusFilterKey = getFilter("orderStatus").join(",");

    const jobItemIdSet = useMemo(() => new Set(jobItemIds), [jobItemIds]);

    const filteredData = useMemo(() => {
      if (!orderStatusFilterKey) return data;
      const selected = new Set(orderStatusFilterKey.split(","));
      return data.filter((material) => {
        const category = getJobOrderStatusCategory(
          material.id ? orderStatusByMaterialId[material.id] : undefined
        );
        return category !== null && selected.has(category);
      });
    }, [data, orderStatusFilterKey, orderStatusByMaterialId]);

    const routeData = useRouteData<{ job: Job }>(path.to.job(jobId));
    const isRequired = ACTIVE_JOB_STATUSES.includes(
      routeData?.job?.status as (typeof ACTIVE_JOB_STATUSES)[number]
    );

    const fetcher = useFetcher<{}>();
    const formatter = useNumberFormatter();

    const [items] = useItems();
    const [, setSearchParams] = useUrlParams();

    const replenishmentByItemId = useMemo(() => {
      const map = new Map<string, Item["replenishmentSystem"]>();
      for (const item of items) {
        map.set(item.id, item.replenishmentSystem);
      }
      return map;
    }, [items]);

    const columns = useMemo<ColumnDef<JobMaterial>[]>(() => {
      return [
        {
          accessorKey: "jobMaterialItemId",
          header: t`Item`,
          cell: ({ row }) => {
            const substitutedFromId = row.original.substitutedFromItemId;
            const substitutedFrom = substitutedFromId
              ? (items.find((i) => i.id === substitutedFromId)
                  ?.readableIdWithRevision ?? substitutedFromId)
              : null;
            const picks = row.original.id
              ? (picksByMaterialId[row.original.id] ?? [])
              : [];
            const consumeFirst =
              consumeFirstByItemId[row.original.jobMaterialItemId];
            const need = Math.max(
              0,
              Number(row.original.estimatedQuantity ?? 0) -
                Number(row.original.quantityIssued ?? 0)
            );
            const perAssembly = Number(row.original.quantityPerParent ?? 0);
            const onHand = consumableInWholeAssemblies(
              Number(row.original.quantityOnHandInStorageUnit ?? 0) +
                Number(row.original.quantityOnHandNotInStorageUnit ?? 0),
              perAssembly
            );
            const shortfall =
              consumeFirst && picks.length === 0 && need > onHand
                ? need - onHand
                : 0;
            const assembliesInStock =
              perAssembly > 0 ? onHand / perAssembly : null;
            return (
              <HStack className="py-1">
                <ItemThumbnail
                  size="md"
                  // @ts-expect-error
                  type={row.original.itemType}
                />

                <VStack spacing={0}>
                  <HStack spacing={2}>
                    <Hyperlink
                      to={path.to.jobMakeMethod(
                        jobId,
                        row.original.jobMakeMethodId
                      )}
                      onClick={() => {
                        setSearchParams({
                          materialId: row.original.id ?? null
                        });
                      }}
                      className="max-w-[260px] truncate"
                    >
                      {row.original.itemReadableId}
                    </Hyperlink>
                    <ItemLifecycleBadge mode={rowSupersession(row.original)} />
                    {nearExpiryWarningDays !== null &&
                      nearExpiryWarningDays !== undefined &&
                      row.original.hasExpiredBatch && (
                        <Badge variant="red" className="gap-1 text-xs shrink-0">
                          <LuCalendarX className="size-3" />
                          <Trans>Expired batch</Trans>
                        </Badge>
                      )}
                  </HStack>
                  <div className="w-full truncate text-muted-foreground text-xs">
                    {row.original.description}
                  </div>
                  {substitutedFrom && (
                    <div className="w-full truncate text-xs text-blue-700 dark:text-blue-300">
                      ↩ <Trans>substituted from</Trans> {substitutedFrom}
                    </div>
                  )}
                  {shortfall > 0 && consumeFirst && (
                    <div className="w-full truncate text-xs text-blue-700 dark:text-blue-300">
                      ↩{" "}
                      {assembliesInStock !== null ? (
                        <Trans>
                          {formatter.format(onHand)} in stock, for{" "}
                          {formatter.format(assembliesInStock)} assemblies; the
                          remaining{" "}
                          {formatter.format(
                            shortfall * consumeFirst.conversionFactor
                          )}{" "}
                          will be picked as {consumeFirst.successorReadableId}
                        </Trans>
                      ) : (
                        <Trans>
                          {formatter.format(onHand)} in stock; the remaining{" "}
                          {formatter.format(
                            shortfall * consumeFirst.conversionFactor
                          )}{" "}
                          will be picked as {consumeFirst.successorReadableId}
                        </Trans>
                      )}
                    </div>
                  )}
                </VStack>
              </HStack>
            );
          },
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />,
            // Filter by item id (a real column) so it filters server-side;
            // scoped to items on this job, with the readable id as the label.
            filter: {
              type: "static",
              options: items
                .filter((item) => jobItemIdSet.has(item.id))
                .map((item) => ({
                  value: item.id,
                  label: item.readableIdWithRevision
                }))
            },
            // The accessor is a raw item id — export the readable id instead.
            exportValue: (row) => row.itemReadableId ?? null
          }
        },
        exportOnlyColumn<JobMaterial>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.description ?? null
        }),
        {
          id: "orderStatus",
          header: () => (
            <HeaderTooltip
              label={t`Status`}
              hint={
                <Trans>
                  Procurement status — needs ordering, planned, on order, or
                  received. The same indicator shown in the BoM tree.
                </Trans>
              }
            />
          ),
          cell: ({ row }) => (
            <JobOrderStatusBadge
              status={
                row.original.id
                  ? orderStatusByMaterialId[row.original.id]
                  : undefined
              }
              itemId={row.original.jobMaterialItemId}
              methodType={row.original.methodType}
            />
          ),
          meta: {
            mobile: "P2",
            icon: <LuShoppingCart />,
            // `header` is JSX (tooltip), so name the column for the filter UI.
            filterHeader: t`Status`,
            // Categories must match getJobOrderStatusCategory's return values.
            filter: {
              type: "static",
              isArray: true,
              options: [
                { value: "needsOrder", label: t`Needs ordering or making` },
                { value: "needsJob", label: t`Needs job` },
                { value: "planned", label: t`Planned` },
                { value: "plannedJob", label: t`Planned job` },
                { value: "awaitingApproval", label: t`Awaiting approval` },
                { value: "onOrder", label: t`On order` },
                { value: "received", label: t`Pending` },
                { value: "inStock", label: t`In stock` },
                { value: "issued", label: t`Issued` }
              ]
            }
          }
        },
        {
          id: "picked",
          header: () => (
            <HeaderTooltip
              label={t`Picked`}
              hint={
                <Trans>
                  What has actually been picked to lineside for this material,
                  per part. A pick can bring a different part than the material
                  names (a Consume First split, a Prefer New fallback) — this is
                  where you see which parts are at the machine.
                </Trans>
              }
            />
          ),
          cell: ({ row }) => {
            const picks = row.original.id
              ? (picksByMaterialId[row.original.id] ?? [])
              : [];
            if (picks.length === 0) return null;
            return (
              <VStack spacing={1} className="py-1">
                {picks.map((pick) => {
                  const isFullyPicked =
                    pick.quantityToPick > 0 &&
                    pick.quantityPicked >= pick.quantityToPick;
                  const isPartial = !isFullyPicked && pick.quantityPicked > 0;
                  return (
                    <HStack
                      key={`${pick.pickingListId}:${pick.itemId}`}
                      spacing={2}
                    >
                      <Badge
                        variant={
                          isFullyPicked
                            ? "green"
                            : isPartial
                              ? "orange"
                              : "secondary"
                        }
                        className="gap-1 shrink-0"
                      >
                        <LuPackageCheck className="size-3" />
                        {isFullyPicked
                          ? formatter.format(pick.quantityPicked)
                          : `${formatter.format(pick.quantityPicked)}/${formatter.format(pick.quantityToPick)}`}
                        {" × "}
                        {pick.itemReadableId}
                      </Badge>
                      {pick.isSubstitute && (
                        <span className="text-xs text-blue-700 dark:text-blue-300 whitespace-nowrap">
                          <Trans>in place of this item</Trans>
                        </span>
                      )}
                      <Hyperlink
                        to={path.to.pickingList(pick.pickingListId)}
                        className="text-xs text-muted-foreground whitespace-nowrap"
                      >
                        {pick.pickingListReadableId}
                      </Hyperlink>
                    </HStack>
                  );
                })}
              </VStack>
            );
          },
          meta: {
            icon: <LuPackageCheck />
          }
        },
        {
          accessorKey: "estimatedQuantity",
          header: () => (
            <HeaderTooltip
              label={t`Required`}
              hint={
                <Trans>
                  This job's own required quantity for the material.
                </Trans>
              }
            />
          ),
          cell: ({ row }) => formatter.format(row.original.estimatedQuantity),
          meta: {
            mobile: "P2",
            icon: <LuHash />
          }
        },
        {
          id: "method",
          header: () => (
            <HeaderTooltip
              label={t`Method`}
              hint={
                <Trans>
                  How the material is sourced (make, purchase, or pull from
                  inventory) and the storage unit it's pulled from.
                </Trans>
              }
            />
          ),
          cell: ({ row }) => (
            <HStack>
              <Badge variant="secondary">
                <MethodIcon
                  type={row.original.methodType}
                  className="size-3 mr-1"
                />
                {row.original.storageUnitName ??
                  (row.original.methodType === "Make to Order"
                    ? t`WIP`
                    : t`Default Storage Unit`)}
              </Badge>
              {row.original.storageUnitId &&
                nonNettable.has(row.original.storageUnitId) && (
                  <NonNettableBadge />
                )}
            </HStack>
          )
        },

        {
          id: "quantityOnHandInStorageUnit",
          header: () => (
            <HeaderTooltip
              label={t`On Storage Unit`}
              hint={
                <Trans>
                  Quantity physically on the material's assigned storage unit
                  (shelf). Turns red when it's below what that unit needs to
                  supply.
                </Trans>
              }
            />
          ),
          cell: ({ row }) => {
            const isInventoried =
              row.original.itemTrackingType !== "Non-Inventory";
            if (!isInventoried)
              return (
                <Badge variant="secondary">
                  <TrackingTypeIcon type="Non-Inventory" className="mr-2" />
                  <span>Non-Inventory</span>
                </Badge>
              );

            const quantityRequiredByStorageUnit = isRequired
              ? row.original.quantityFromProductionOrderInStorageUnit
              : row.original.quantityFromProductionOrderInStorageUnit +
                row.original.estimatedQuantity;

            if (row.original.methodType === "Make to Order") {
              return null;
            }

            const quantityOnHandInStorageUnit =
              row.original.quantityOnHandInStorageUnit;
            const quantityInTransitToStorageUnit =
              row.original.quantityInTransitToStorageUnit;
            const hasStorageUnitQuantityFlag =
              quantityOnHandInStorageUnit + quantityInTransitToStorageUnit <
              quantityRequiredByStorageUnit;

            return (
              <HStack>
                {hasStorageUnitQuantityFlag ? (
                  <>
                    <span className="text-red-500">
                      {formatter.format(quantityOnHandInStorageUnit)}
                    </span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span>
                          <LuFlag className="text-red-500" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        <div className="flex flex-col gap-1 text-xs">
                          <div className="font-medium">
                            Storage unit demand exceeds supply
                          </div>
                          <div>
                            On hand at unit:{" "}
                            {formatter.format(quantityOnHandInStorageUnit)}
                          </div>
                          <div>
                            In transit to unit:{" "}
                            {formatter.format(quantityInTransitToStorageUnit)}
                          </div>
                          <div>
                            Required at unit:{" "}
                            {formatter.format(quantityRequiredByStorageUnit)}
                          </div>
                          <div className="font-medium">
                            Net:{" "}
                            {formatter.format(
                              quantityOnHandInStorageUnit +
                                quantityInTransitToStorageUnit -
                                quantityRequiredByStorageUnit
                            )}
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <span>{formatter.format(quantityOnHandInStorageUnit)}</span>
                )}
              </HStack>
            );
          },
          meta: {
            icon: <LuHash />
          }
        },
        {
          id: "quantityOnHand",
          header: () => (
            <HeaderTooltip
              label={t`On Hand`}
              hint={
                <Trans>
                  Total quantity on hand for the item across all storage units
                  at this location. Turns red when on hand plus incoming can't
                  cover total demand.
                </Trans>
              }
            />
          ),
          cell: ({ row }) => {
            if (
              row.original.itemTrackingType === "Non-Inventory" ||
              row.original.methodType === "Make to Order"
            ) {
              return null;
            }
            const quantityOnHand =
              row.original.quantityOnHandInStorageUnit +
              row.original.quantityOnHandNotInStorageUnit;

            const incoming =
              row.original.quantityOnPurchaseOrder +
              row.original.quantityOnProductionOrder;

            const required =
              row.original.quantityFromProductionOrderInStorageUnit +
              row.original.quantityFromProductionOrderNotInStorageUnit +
              row.original.quantityOnSalesOrder;

            const hasTotalQuantityFlag =
              quantityOnHand + incoming - required < 0;

            return (
              <HStack>
                {hasTotalQuantityFlag ? (
                  <>
                    <span className="text-red-500">
                      {formatter.format(quantityOnHand)}
                    </span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span>
                          <LuFlag className="text-red-500" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        <div className="flex flex-col gap-1 text-xs">
                          <div className="font-medium">
                            Future demand exceeds supply
                          </div>
                          <div>On hand: {formatter.format(quantityOnHand)}</div>
                          <div>Incoming: {formatter.format(incoming)}</div>
                          <div>Required: {formatter.format(required)}</div>
                          <div className="font-medium">
                            Net:{" "}
                            {formatter.format(
                              quantityOnHand + incoming - required
                            )}
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <span>{formatter.format(quantityOnHand)}</span>
                )}
              </HStack>
            );
          },
          meta: {
            icon: <LuHash />
          }
        },
        {
          id: "required",
          header: () => (
            <HeaderTooltip
              label={t`Required`}
              hint={
                <Trans>
                  Total quantity required across all active jobs and sales
                  orders at this location — not just this job.
                </Trans>
              }
            />
          ),
          cell: ({ row }) =>
            formatter.format(
              row.original.quantityFromProductionOrderInStorageUnit +
                row.original.quantityFromProductionOrderNotInStorageUnit +
                row.original.quantityOnSalesOrder
            ),
          meta: { icon: <LuArrowDown className="text-red-600" /> }
        },
        {
          id: "incoming",
          header: () => (
            <HeaderTooltip
              label={t`Incoming`}
              hint={
                <Trans>
                  Quantity arriving — on open purchase orders plus on production
                  (make) orders.
                </Trans>
              }
            />
          ),
          cell: ({ row }) =>
            formatter.format(
              row.original.quantityOnPurchaseOrder +
                row.original.quantityOnProductionOrder
            ),
          meta: {
            icon: <LuArrowUp className="text-emerald-600" />
          }
        },
        {
          id: "transfer",
          header: () => (
            <HeaderTooltip
              label={t`Transfer`}
              hint={
                <Trans>
                  Quantity in transit to the storage unit via open stock
                  transfers.
                </Trans>
              }
            />
          ),
          cell: ({ row }) =>
            formatter.format(row.original.quantityInTransitToStorageUnit),
          meta: {
            icon: <LuArrowLeftRight className="text-blue-600" />
          }
        }
      ];
      // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    }, [
      items,
      jobId,
      setSearchParams,
      isRequired,
      formatter,
      jobItemIdSet,
      orderStatusByMaterialId,
      picksByMaterialId,
      consumeFirstByItemId,
      nonNettable
    ]);

    const renderContextMenu = useMemo(() => {
      return (row: JobMaterial) => {
        // Route by how the item is replenished, not the job's method type:
        // buy items plan in Purchasing, make items in Production. "Buy and Make"
        // items can go to either.
        const replenishment = replenishmentByItemId.get(row.jobMaterialItemId);
        const canPurchase =
          replenishment === "Buy" || replenishment === "Buy and Make";
        const canProduce =
          replenishment === "Make" || replenishment === "Buy and Make";

        if (!canPurchase && !canProduce) return null;

        const search = encodeURIComponent(row.itemReadableId);
        const job = routeData?.job;
        const requestPurchase = `${path.to.newPurchaseRequisition}?${new URLSearchParams(
          {
            itemId: row.jobMaterialItemId,
            jobId,
            ...(job?.jobId && { job: job.jobId }),
            ...(job?.locationId && { locationId: job.locationId })
          }
        )}`;

        return (
          <>
            {canPurchase && (
              <MenuItem asChild>
                <Link to={requestPurchase}>
                  <MenuIcon icon={<LuShoppingCart />} />
                  {t`Request purchase`}
                </Link>
              </MenuItem>
            )}
            {canPurchase && (
              <MenuItem asChild>
                <a
                  href={`${path.to.purchasingPlanning}?search=${search}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MenuIcon icon={<LuShoppingCart />} />
                  {t`Purchase planning`}
                </a>
              </MenuItem>
            )}
            {canProduce && (
              <MenuItem asChild>
                <a
                  href={`${path.to.productionPlanning}?search=${search}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MenuIcon icon={<LuFactory />} />
                  {t`Production planning`}
                </a>
              </MenuItem>
            )}
          </>
        );
      };
    }, [t, replenishmentByItemId, jobId, routeData?.job]);

    const permissions = usePermissions();

    return (
      <Table<JobMaterial>
        compact
        count={orderStatusFilterKey ? filteredData.length : count}
        columns={columns}
        data={filteredData}
        primaryAction={
          data.length > 0 &&
          permissions.has(Permissions.Production.Jobs.Edit) ? (
            <fetcher.Form action={path.to.jobRecalculate(jobId)} method="post">
              <Button
                leftIcon={<LuRefreshCcwDot />}
                isLoading={fetcher.state !== "idle"}
                isDisabled={fetcher.state !== "idle"}
                type="submit"
                variant="secondary"
              >
                <Trans>Recalculate</Trans>
              </Button>
            </fetcher.Form>
          ) : undefined
        }
        renderContextMenu={renderContextMenu}
        title={t`Materials`}
      />
    );
  }
);

JobMaterialsTable.displayName = "JobMaterialsTable";

export default JobMaterialsTable;
