// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { MenuIcon, MenuItem } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import type { ReactNode } from "react";
import { memo, useCallback, useMemo } from "react";
import {
  LuBookMarked,
  LuBox,
  LuCircleCheck,
  LuCircleDollarSign,
  LuFactory,
  LuHash,
  LuKeyRound,
  LuLayers,
  LuPackageCheck,
  LuPencil,
  LuStar,
  LuWrench
} from "react-icons/lu";
import { useFetcher, useNavigate } from "react-router";
import { Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUser } from "~/hooks";
import { visibleFleetStatuses } from "~/modules/accounting/accounting.models";
import type { getFleetAssets } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";
import FleetStatus from "./FleetStatus";

export type FleetAssetRow = NonNullable<
  Awaited<ReturnType<typeof getFleetAssets>>["data"]
>[number];

type FleetAssetsTableProps = {
  data: FleetAssetRow[];
  count: number;
  infinite: InfiniteOptions;
  primaryAction?: ReactNode;
};

// Active or Fully Depreciated — the states in which a fleet unit is on the
// books and can be taken out of service or returned to stock.
const isOnBooks = (row: FleetAssetRow) =>
  row.status === "Active" || row.status === "Fully Depreciated";

const FleetAssetsTable = memo(
  ({ data, count, primaryAction, infinite }: FleetAssetsTableProps) => {
    const { t } = useLingui();
    const navigate = useNavigate();
    const fetcher = useFetcher();
    const permissions = usePermissions();
    const { company } = useUser();
    const columns = useMemo<ColumnDef<FleetAssetRow>[]>(
      () => [
        {
          accessorKey: "fixedAssetId",
          header: t`Asset ID`,
          cell: ({ row }) =>
            row.original.id ? (
              <Hyperlink to={path.to.fixedAsset(row.original.id)}>
                {row.original.fixedAssetId}
              </Hyperlink>
            ) : (
              row.original.fixedAssetId
            ),
          meta: {
            icon: <LuBookMarked />
          }
        },
        {
          accessorKey: "itemReadableId",
          header: t`Item`,
          cell: ({ row }) => (
            <div className="flex flex-col">
              <span>{row.original.itemReadableId}</span>
              {row.original.itemName && (
                <span className="text-xs text-muted-foreground">
                  {row.original.itemName}
                </span>
              )}
            </div>
          ),
          meta: {
            icon: <LuBox />
          }
        },
        {
          accessorKey: "serialNumber",
          header: t`Serial Number`,
          meta: {
            icon: <LuHash />
          }
        },
        {
          accessorKey: "className",
          header: t`Asset Class`,
          cell: ({ row }) => <Enumerable value={row.original.className} />,
          meta: {
            icon: <LuLayers />
          }
        },
        {
          accessorKey: "fleetStatus",
          header: t`Status`,
          cell: ({ row }) => <FleetStatus status={row.original.fleetStatus} />,
          meta: {
            filter: {
              type: "static",
              options: visibleFleetStatuses.map((v) => ({
                label: <FleetStatus status={v} />,
                value: v
              }))
            },
            icon: <LuStar />
          }
        },
        {
          accessorKey: "netBookValue",
          header: t`Net Book Value`,
          cell: ({ row }) => (
            <Money
              value={Number(row.original.netBookValue ?? 0)}
              currency={company.baseCurrencyCode}
            />
          ),
          meta: {
            icon: <LuCircleDollarSign />
          }
        },
        {
          accessorKey: "workCenterName",
          header: t`Work Center`,
          cell: ({ row }) => <Enumerable value={row.original.workCenterName} />,
          meta: {
            icon: <LuFactory />
          }
        },
        {
          accessorKey: "outOfServiceReason",
          header: t`Out of Service Reason`,
          meta: {
            icon: <LuWrench />
          }
        }
      ],
      [t, company.baseCurrencyCode]
    );

    const renderContextMenu = useCallback(
      (row: FleetAssetRow) => {
        const id = row.id;
        if (!id) return null;
        const onBooks = isOnBooks(row);
        const isOutOfService = Boolean(row.outOfServiceSince);
        const canUpdate = permissions.has(Permissions.Accounting.Assets.Edit);
        const canCreate = permissions.has(Permissions.Accounting.Assets.Create);

        return (
          <>
            <MenuItem
              disabled={!permissions.has(Permissions.Accounting.Assets.View)}
              onClick={() => navigate(path.to.fixedAsset(id))}
            >
              <MenuIcon icon={<LuPencil />} />
              <Trans>View Asset</Trans>
            </MenuItem>
            {row.fleetStatus === "Available" && (
              <MenuItem
                disabled={
                  !permissions.has(Permissions.Sales.RentalAgreements.Create)
                }
                onClick={() =>
                  navigate(`${path.to.newRentalAgreement}?fixedAssetId=${id}`)
                }
              >
                <MenuIcon icon={<LuKeyRound />} />
                <Trans>Rent</Trans>
              </MenuItem>
            )}
            {isOutOfService ? (
              <MenuItem
                disabled={!canUpdate}
                onClick={() =>
                  fetcher.submit(
                    {},
                    {
                      method: "post",
                      action: `${path.to.fixedAssetOutOfService(id)}?intent=return`
                    }
                  )
                }
              >
                <MenuIcon icon={<LuCircleCheck />} />
                <Trans>Return to Service</Trans>
              </MenuItem>
            ) : (
              onBooks &&
              row.fleetStatus !== "On Rent" && (
                <MenuItem
                  disabled={!canUpdate}
                  onClick={() => navigate(path.to.fixedAssetOutOfService(id))}
                >
                  <MenuIcon icon={<LuWrench />} />
                  <Trans>Take Out of Service</Trans>
                </MenuItem>
              )
            )}
            {/* A unit on a live rental line is returned from its agreement. */}
            {row.itemId &&
              onBooks &&
              row.fleetStatus !== "On Rent" &&
              row.fleetStatus !== "Reserved" && (
                <MenuItem
                  disabled={!canCreate}
                  onClick={() =>
                    navigate(path.to.fixedAssetReturnToInventory(id))
                  }
                >
                  <MenuIcon icon={<LuPackageCheck />} />
                  <Trans>Return to Inventory</Trans>
                </MenuItem>
              )}
          </>
        );
      },
      [fetcher, navigate, permissions]
    );

    return (
      <Table<FleetAssetRow>
        infinite={infinite}
        data={data}
        columns={columns}
        count={count}
        primaryAction={primaryAction}
        renderContextMenu={renderContextMenu}
        title={t`Fleet`}
        table="fleetAssets"
        withSavedView
      />
    );
  }
);

FleetAssetsTable.displayName = "FleetAssetsTable";
export default FleetAssetsTable;
