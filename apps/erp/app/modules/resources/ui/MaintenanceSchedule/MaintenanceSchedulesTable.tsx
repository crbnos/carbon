// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Combobox,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  Status,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import {
  LuActivity,
  LuBuilding,
  LuCalendar,
  LuChartNoAxesColumnIncreasing,
  LuClock,
  LuMapPin,
  LuPower,
  LuToggleRight,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { DateTime, Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useLocations } from "~/components/Form/Location";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import {
  maintenanceDispatchPriority,
  maintenanceFrequency
} from "~/modules/resources/resources.models";
import type { MaintenanceSchedule } from "~/modules/resources/types";
import MaintenancePriority from "~/modules/resources/ui/Maintenance/MaintenancePriority";
import { path } from "~/utils/path";

type MaintenanceSchedulesTableProps = {
  data: MaintenanceSchedule[];
  count: number;
  infinite: InfiniteOptions;
  locations: { id: string; name: string }[];
  locationId: string | null;
};

const MaintenanceSchedulesTable = memo(
  ({
    data,
    count,
    infinite,
    locations,
    locationId
  }: MaintenanceSchedulesTableProps) => {
    const { t } = useLingui();
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const allLocations = useLocations();

    const renderDays = useCallback((row: MaintenanceSchedule) => {
      const days = [
        row.monday && "M",
        row.tuesday && "Tu",
        row.wednesday && "W",
        row.thursday && "Th",
        row.friday && "F",
        row.saturday && "Sa",
        row.sunday && "Su"
      ].filter(Boolean);

      return days.map((day) => (
        <Badge key={day as string} variant="outline" className="mr-0.5">
          {day}
        </Badge>
      ));
    }, []);

    const allDaysSelected = useCallback((row: MaintenanceSchedule) => {
      return (
        row.monday &&
        row.tuesday &&
        row.wednesday &&
        row.thursday &&
        row.friday &&
        row.saturday &&
        row.sunday
      );
    }, []);

    const locationOptions = useMemo(
      () =>
        locations.map((location) => ({
          value: location.id,
          label: location.name
        })),
      [locations]
    );

    const getLocationPath = (locId: string) => {
      return `${path.to.maintenanceSchedules}?location=${locId}`;
    };

    const columns = useMemo<ColumnDef<MaintenanceSchedule>[]>(() => {
      return [
        {
          accessorKey: "name",
          header: t`Schedule Name`,
          cell: ({ row }) => (
            <Hyperlink to={row.original.id!}>{row.original.name}</Hyperlink>
          ),
          meta: { mobile: "P1" }
        },
        {
          accessorKey: "workCenterName",
          header: t`Work Center`,
          cell: ({ row }) => <Enumerable value={row.original.workCenterName} />,
          meta: {
            mobile: "P3",
            icon: <LuBuilding />
          }
        },
        {
          accessorKey: "locationId",
          header: t`Location`,
          cell: ({ row }) => <Enumerable value={row.original.locationName} />,
          meta: {
            icon: <LuMapPin />,
            filter: {
              type: "static",
              options: allLocations.map((location) => ({
                value: location.value,
                label: <Enumerable value={location.label!} />
              }))
            }
          }
        },
        {
          accessorKey: "frequency",
          header: t`Frequency`,
          cell: ({ row }) => {
            const frequency = row.original.frequency;
            const showDays =
              frequency === "Daily" && !allDaysSelected(row.original);
            return (
              <HStack>
                {showDays ? (
                  renderDays(row.original)
                ) : (
                  <Enumerable value={frequency} />
                )}
              </HStack>
            );
          },
          meta: {
            icon: <LuActivity />,
            filter: {
              type: "static",
              options: maintenanceFrequency.map((freq) => ({
                value: freq,
                label: freq
              }))
            },
            pluralHeader: t`Frequencies`
          }
        },
        {
          accessorKey: "priority",
          header: t`Priority`,
          cell: (item) => {
            const priority =
              item.getValue<(typeof maintenanceDispatchPriority)[number]>();
            return <MaintenancePriority priority={priority} />;
          },
          meta: {
            filter: {
              icon: <LuChartNoAxesColumnIncreasing />,
              type: "static",
              options: maintenanceDispatchPriority.map((priority) => ({
                value: priority,
                label: <MaintenancePriority priority={priority} />
              }))
            },
            pluralHeader: t`Priorities`
          }
        },
        {
          accessorKey: "estimatedDuration",
          header: t`Est. Duration`,
          cell: ({ row }) =>
            row.original.estimatedDuration
              ? `${row.original.estimatedDuration} min`
              : "-",
          meta: {
            icon: <LuClock />
          }
        },
        {
          accessorKey: "takesWorkCenterOffline",
          header: t`Blocks Machine`,
          cell: ({ row }) =>
            row.original.takesWorkCenterOffline ? (
              <Status color="red">Offline</Status>
            ) : (
              <Status color="gray">No</Status>
            ),
          meta: {
            icon: <LuPower />
          }
        },
        {
          accessorKey: "active",
          header: t`Status`,
          cell: ({ row }) =>
            row.original.active ? (
              <Status color="green">Active</Status>
            ) : (
              <Status color="gray">Inactive</Status>
            ),
          meta: {
            icon: <LuToggleRight />
          }
        },
        {
          accessorKey: "nextDueAt",
          header: t`Next Due`,
          // nextDueAt is a due *date* stored as midnight UTC. Format the date
          // portion (a CalendarDate) so the table matches the form instead of
          // shifting a day back for viewers behind UTC.
          cell: ({ row }) =>
            row.original.nextDueAt ? (
              <DateTime
                value={row.original.nextDueAt.slice(0, 10)}
                variant="date"
              />
            ) : (
              "-"
            ),
          meta: {
            mobile: "P2",
            icon: <LuCalendar />
          }
        }
      ];
    }, [allDaysSelected, allLocations, renderDays, t]);

    const renderContextMenu = useCallback(
      (row: MaintenanceSchedule) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              onClick={() => {
                navigate(
                  `${path.to.maintenanceSchedule(row.id!)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              <Trans>Edit Schedule</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={!permissions.has(Permissions.Resources.Schedules.Full)}
              onClick={() => {
                navigate(
                  `${path.to.deleteMaintenanceSchedule(row.id!)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              <Trans>Delete Schedule</Trans>
            </MenuItem>
          </>
        );
      },
      [navigate, params, permissions]
    );

    return (
      <Table<MaintenanceSchedule>
        data={data}
        infinite={infinite}
        columns={columns}
        count={count}
        primaryAction={
          <div className="flex items-center gap-2">
            {locationId && (
              <Combobox
                asButton
                aria-label={t`Location`}
                size="sm"
                value={locationId}
                options={locationOptions}
                onChange={(selected) => {
                  // hard refresh because initialValues update has no effect otherwise
                  window.location.href = getLocationPath(selected);
                }}
              />
            )}
            {permissions.has(Permissions.Resources.Schedules.Create) && (
              <New
                label={t`Scheduled Maintenance`}
                to={`${path.to.newMaintenanceSchedule}?${params.toString()}`}
              />
            )}
          </div>
        }
        renderContextMenu={renderContextMenu}
        title={t`Scheduled Maintenances`}
      />
    );
  }
);

MaintenanceSchedulesTable.displayName = "MaintenanceSchedulesTable";
export default MaintenanceSchedulesTable;
