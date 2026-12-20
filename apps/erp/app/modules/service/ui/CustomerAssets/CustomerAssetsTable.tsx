// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { MenuIcon, MenuItem } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuBookMarked,
  LuCalendar,
  LuMapPin,
  LuPackage,
  LuShieldCheck,
  LuSquareUser,
  LuStar,
  LuTag,
  LuWrench
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { CustomerAvatar, Empty, Hyperlink, New, Table } from "~/components";
import { useDateFormatter, usePermissions } from "~/hooks";
import RentalStatus from "~/modules/sales/ui/Rentals/RentalStatus";
import {
  type CustomerAssetType,
  customerAssetListStatuses,
  customerAssetTypes,
  warrantyStatuses
} from "~/modules/service/service.models";
import type { CustomerAsset } from "~/modules/service/types";
import {
  CustomerAssetStatus,
  useWarrantyStatusLabels,
  WarrantyBadge
} from "~/modules/service/ui/ServiceStatus";
import { useCustomers } from "~/stores";
import { path } from "~/utils/path";

/** A sold unit opens its asset page; a rented unit opens its rental agreement. */
function assetPath(asset: CustomerAsset) {
  return asset.assetType === "Rental" && asset.rentalAgreementId
    ? path.to.rentalAgreement(asset.rentalAgreementId)
    : path.to.customerAsset(asset.id);
}

function AssetStatus({ asset }: { asset: Pick<CustomerAsset, "status"> }) {
  return asset.status === "On Rent" ? (
    <RentalStatus status={asset.status} />
  ) : (
    <CustomerAssetStatus status={asset.status} />
  );
}

type CustomerAssetsTableProps = {
  data: CustomerAsset[];
  count: number;
  /** On a customer's page: no customer column, no customer filter. */
  customerId?: string;
};

const CustomerAssetsTable = memo(
  ({ data, count, customerId }: CustomerAssetsTableProps) => {
    const { t } = useLingui();
    const permissions = usePermissions();
    const navigate = useNavigate();
    const { formatDate } = useDateFormatter();
    const [customers] = useCustomers();
    const warrantyLabels = useWarrantyStatusLabels();
    const assetTypeLabels: Record<CustomerAssetType, string> = useMemo(
      () => ({ Sale: t`Sale`, Rental: t`Rental` }),
      [t]
    );

    const columns = useMemo<ColumnDef<CustomerAsset>[]>(() => {
      const all: (ColumnDef<CustomerAsset> | null)[] = [
        {
          accessorKey: "serialNumber",
          header: t`Serial`,
          cell: ({ row }) => (
            <Hyperlink to={assetPath(row.original)}>
              <span className="whitespace-nowrap">
                {row.original.serialNumber}
              </span>
            </Hyperlink>
          ),
          meta: {
            icon: <LuBookMarked />
          }
        },
        {
          accessorKey: "itemId",
          header: t`Item`,
          cell: ({ row }) => (
            <div className="flex flex-col min-w-0">
              <span className="truncate">
                {row.original.itemReadableIdWithRevision}
              </span>
              {row.original.itemName && (
                <span className="text-xs text-muted-foreground truncate">
                  {row.original.itemName}
                </span>
              )}
            </div>
          ),
          meta: {
            icon: <LuPackage />,
            exportValue: (row: CustomerAsset) =>
              row.itemReadableIdWithRevision ?? row.itemId
          }
        },
        customerId
          ? null
          : {
              accessorKey: "customerId",
              header: t`Customer`,
              cell: ({ row }) => (
                <CustomerAvatar customerId={row.original.customerId} />
              ),
              meta: {
                filter: {
                  type: "static",
                  options: customers?.map((customer) => ({
                    value: customer.id,
                    label: customer.name
                  }))
                },
                icon: <LuSquareUser />,
                exportValue: (row: CustomerAsset) =>
                  row.customerName ?? row.customerId
              }
            },
        {
          id: "site",
          header: t`Site`,
          enableSorting: false,
          accessorFn: (row) => row.customerLocationName ?? "",
          cell: ({ row }) => row.original.customerLocationName ?? "—",
          meta: {
            icon: <LuMapPin />
          }
        },
        {
          accessorKey: "assetType",
          header: t`Type`,
          cell: ({ row }) => assetTypeLabels[row.original.assetType],
          meta: {
            filter: {
              type: "static",
              options: customerAssetTypes.map((assetType) => ({
                value: assetType,
                label: assetTypeLabels[assetType]
              }))
            },
            icon: <LuTag />,
            exportValue: (row: CustomerAsset) => assetTypeLabels[row.assetType]
          }
        },
        {
          accessorKey: "shippedDate",
          header: t`Ship Date`,
          cell: (item) => formatDate(item.getValue<string>()) || "—",
          meta: {
            icon: <LuCalendar />
          }
        },
        {
          id: "warrantyStatus",
          header: t`Warranty`,
          enableSorting: false,
          cell: ({ row }) =>
            row.original.assetType === "Rental" ? (
              "—"
            ) : (
              <WarrantyBadge asset={row.original} />
            ),
          meta: {
            filter: {
              type: "static",
              options: warrantyStatuses.map((status) => ({
                value: status,
                label: warrantyLabels[status]
              }))
            },
            icon: <LuShieldCheck />
          }
        },
        {
          accessorKey: "openServiceJobs",
          header: t`Open Jobs`,
          // Counted per page by `getCustomerAssets`, not a view column.
          enableSorting: false,
          cell: ({ row }) => row.original.openServiceJobs || "—",
          meta: {
            icon: <LuWrench />
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: ({ row }) => <AssetStatus asset={row.original} />,
          meta: {
            filter: {
              type: "static",
              options: customerAssetListStatuses.map((status) => ({
                value: status,
                label: <AssetStatus asset={{ status }} />
              }))
            },
            pluralHeader: t`Statuses`,
            icon: <LuStar />
          }
        }
      ];
      return all.filter(
        (column): column is ColumnDef<CustomerAsset> => column !== null
      );
    }, [assetTypeLabels, customerId, customers, formatDate, t, warrantyLabels]);

    const renderContextMenu = useMemo(() => {
      return (row: CustomerAsset) =>
        row.assetType === "Rental" ? (
          <>
            <MenuItem onClick={() => navigate(assetPath(row))}>
              <MenuIcon icon={<LuBookMarked />} />
              <Trans>View Rental Agreement</Trans>
            </MenuItem>
            <MenuItem
              disabled={!permissions.has(Permissions.Service.Jobs.Create)}
              onClick={() =>
                navigate(
                  `${path.to.newServiceJob}?customerId=${row.customerId}&rentalAgreementLineId=${row.id}`
                )
              }
            >
              <MenuIcon icon={<LuWrench />} />
              <Trans>New Service Job</Trans>
            </MenuItem>
          </>
        ) : (
          <>
            <MenuItem onClick={() => navigate(assetPath(row))}>
              <MenuIcon icon={<LuBookMarked />} />
              <Trans>View Asset</Trans>
            </MenuItem>
            <MenuItem
              disabled={!permissions.has(Permissions.Service.Jobs.Create)}
              onClick={() =>
                navigate(
                  `${path.to.newServiceJob}?customerId=${row.customerId}&customerAssetId=${row.id}`
                )
              }
            >
              <MenuIcon icon={<LuWrench />} />
              <Trans>New Service Job</Trans>
            </MenuItem>
          </>
        );
    }, [navigate, permissions]);

    const newAssetPath = customerId
      ? `${path.to.newCustomerAsset}?customerId=${customerId}`
      : path.to.newCustomerAsset;

    return (
      <Table<CustomerAsset>
        count={count}
        columns={columns}
        data={data}
        defaultColumnPinning={{
          left: ["serialNumber"]
        }}
        primaryAction={
          permissions.has(Permissions.Service.CustomerAssets.Create) && (
            <New label={t`Asset`} to={newAssetPath} />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Customer Assets`}
        table="customerAsset"
        withSavedView={!customerId}
        emptyState={
          customerId ? (
            <Empty
              title={<Trans>No assets</Trans>}
              description={
                <Trans>Units this customer bought or rents show here.</Trans>
              }
            />
          ) : undefined
        }
      />
    );
  }
);
CustomerAssetsTable.displayName = "CustomerAssetsTable";

export default CustomerAssetsTable;
