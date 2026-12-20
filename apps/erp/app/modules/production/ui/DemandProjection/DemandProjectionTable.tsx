// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Combobox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  useUrlParams,
  useViewport,
  VStack
} from "@carbon/react";
import { distinctItemText } from "@carbon/utils/items";
import { getLocalTimeZone, parseDate } from "@internationalized/date";
import { useLingui } from "@lingui/react/macro";
import { useDateFormatter, useNumberFormatter } from "@react-aria/i18n";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuBookMarked,
  LuEllipsisVertical,
  LuPencil,
  LuTrash2
} from "react-icons/lu";
import { Link } from "react-router";
import { exportOnlyColumn, Hyperlink, New, Table } from "~/components";
import { useLocations } from "~/components/Form/Location";
import ItemThumbnail from "~/components/ItemThumbnail";
import { ConfirmDelete } from "~/components/Modals";
import { usePermissions } from "~/hooks";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import type { DemandProjection } from "~/modules/production/types";
import { usePlanningWeekLabel } from "~/modules/production/ui/Planning/usePlanningWeekLabel";
import { path } from "~/utils/path";

type DemandProjectionsTableProps = {
  data: DemandProjection[];
  count: number;
  // The loader's cursor for the next page (infinite scroll).
  nextCursor: string | null;
  locationId: string;
  periods: { id: string; startDate: string; endDate: string }[];
};

const defaultColumnPinning = {
  left: ["readableIdWithRevision"],
  right: ["actions"]
};

const DemandProjectionsTable = memo(
  ({
    data,
    count,
    nextCursor,
    locationId,
    periods
  }: DemandProjectionsTableProps) => {
    const numberFormatter = useNumberFormatter();
    const dateFormatter = useDateFormatter({
      month: "short",
      day: "numeric"
    });
    const [params] = useUrlParams();
    const { t } = useLingui();
    const weekLabel = usePlanningWeekLabel();
    const { isPhone } = useViewport();
    const permissions = usePermissions();
    const locations = useLocations();
    const selectedItem = useDrawerItem<DemandProjection>();
    const { open: openSelectedItem } = selectedItem;

    const columns = useMemo<ColumnDef<DemandProjection>[]>(() => {
      const periodColumns: ColumnDef<DemandProjection>[] = periods.map(
        (period, index) => {
          const weekKey = `week${index + 1}` as keyof DemandProjection;
          const label = weekLabel(period.startDate, index);
          const startDate = parseDate(period.startDate).toDate(
            getLocalTimeZone()
          );
          const endDate = parseDate(period.endDate).toDate(getLocalTimeZone());

          return {
            accessorKey: weekKey,
            header: () => (
              <VStack spacing={0}>
                <div>{label}</div>
                <div className="text-xs text-muted-foreground">
                  {dateFormatter.format(startDate)} -{" "}
                  {dateFormatter.format(endDate)}
                </div>
              </VStack>
            ),
            cell: ({ row }) => {
              const value = row.getValue<number>(weekKey);
              if (value === undefined || value === null || value === 0)
                return "-";
              return <span>{numberFormatter.format(value)}</span>;
            },
            meta: {
              filterHeader: label,
              exportValue: (row: DemandProjection) => {
                const value = row[weekKey] as number | undefined | null;
                return value === undefined || value === null || value === 0
                  ? null
                  : value;
              }
            }
          };
        }
      );

      return [
        {
          accessorKey: "readableIdWithRevision",
          header: t`Part ID`,
          cell: ({ row }) => (
            <Hyperlink
              to={path.to.demandProjection(row.original.id!, locationId)}
            >
              <HStack className="py-1 cursor-pointer max-md:min-w-0">
                <ItemThumbnail
                  size="sm"
                  thumbnailPath={row.original.thumbnailPath}
                  // @ts-expect-error
                  type={row.original.type}
                />

                <VStack spacing={0} className="font-medium max-md:min-w-0">
                  <span className="max-md:block max-md:w-full max-md:truncate">
                    {row.original.readableIdWithRevision}
                  </span>
                  {distinctItemText(
                    row.original.readableIdWithRevision,
                    row.original.name
                  ) && (
                    <div className="w-full truncate text-muted-foreground text-xs">
                      {row.original.name}
                    </div>
                  )}
                </VStack>
              </HStack>
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },
        exportOnlyColumn<DemandProjection>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.name ?? null
        }),
        ...periodColumns,
        {
          id: "actions",
          header: "",
          cell: ({ row }) => {
            const canDelete = permissions.has(
              Permissions.Production.DemandForecasts.Full
            );
            if (!canDelete) return null;

            return (
              <div className="flex justify-end">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      aria-label={t`Actions`}
                      variant="secondary"
                      icon={<LuEllipsisVertical />}
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      shortcut={MENU_ITEM_SHORTCUTS.edit}
                      asChild
                    >
                      <Link
                        to={path.to.demandProjection(
                          row.original.id!,
                          locationId
                        )}
                      >
                        <DropdownMenuIcon icon={<LuPencil />} />
                        Edit
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      shortcut={MENU_ITEM_SHORTCUTS.delete}
                      onSelect={() => openSelectedItem(row.original)}
                      destructive
                    >
                      <DropdownMenuIcon icon={<LuTrash2 />} />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          }
        }
      ];
    }, [
      periods,
      dateFormatter,
      numberFormatter,
      locationId,
      permissions,
      t,
      weekLabel,
      openSelectedItem
    ]);

    return (
      <>
        <Table<DemandProjection>
          mobileLayout="table"
          data={data}
          columns={columns}
          count={count}
          // Location-scoped: no list registry entry, so no `listKey`.
          infinite={{ dataKey: "projections", nextCursor }}
          defaultColumnPinning={defaultColumnPinning}
          title={t`Demand Forecasts`}
          table="demand-projection"
          withSavedView
          withSelectableRows={!isPhone}
          withSimpleSorting
          primaryAction={
            <div className="flex items-center gap-2">
              <Combobox
                aria-label={t`Location`}
                asButton
                size="sm"
                value={locationId}
                options={locations}
                onChange={(selected) => {
                  // hard refresh because initialValues update has no effect otherwise
                  window.location.href = getLocationPath(selected);
                }}
              />
              {permissions.has(
                Permissions.Production.DemandForecasts.Create
              ) && <New label={t`Part`} to={`new?${params.toString()}`} />}
            </div>
          }
        />

        {selectedItem.item && (
          <ConfirmDelete
            action={path.to.deleteDemandProjections(
              selectedItem.item.id!,
              locationId
            )}
            isOpen={selectedItem.isOpen}
            name={`${selectedItem.item.readableIdWithRevision} forecasts`}
            text={`Are you sure you want to delete all forecasts for ${selectedItem.item.readableIdWithRevision}? This action cannot be undone.`}
            onCancel={selectedItem.close}
            onSubmit={selectedItem.close}
          />
        )}
      </>
    );
  }
);

DemandProjectionsTable.displayName = "DemandProjectionsTable";
export default DemandProjectionsTable;

function getLocationPath(locationId: string) {
  return `${path.to.demandProjections}?location=${locationId}`;
}
