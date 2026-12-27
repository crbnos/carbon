// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Combobox,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import {
  LuBookMarked,
  LuBuilding,
  LuCalendar,
  LuChartNoAxesColumnIncreasing,
  LuCircleAlert,
  LuDna,
  LuStar,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { DateTime, EmployeeAvatar, Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useWorkCenters } from "~/components/Form/WorkCenters";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import {
  maintenanceDispatchPriority,
  maintenanceDispatchStatuses,
  maintenanceSource,
  oeeImpact
} from "~/modules/resources/resources.models";
import type { MaintenanceDispatch } from "~/modules/resources/types";
import { usePeople } from "~/stores";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";
import MaintenanceOeeImpact from "./MaintenanceOeeImpact";
import MaintenancePriority from "./MaintenancePriority";
import MaintenanceSource from "./MaintenanceSource";
import MaintenanceStatus from "./MaintenanceStatus";

type MaintenanceDispatchesTableProps = {
  data: MaintenanceDispatch[];
  count: number;
  infinite: InfiniteOptions;
  failureModes: ListItem[];
  locations: { id: string; name: string }[];
  locationId: string | null;
};

const MaintenanceDispatchesTable = memo(
  ({
    data,
    count,
    infinite,
    failureModes,
    locations,
    locationId
  }: MaintenanceDispatchesTableProps) => {
    const { t } = useLingui();
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const workCenters = useWorkCenters();
    const [people] = usePeople();

    const locationOptions = useMemo(
      () => [
        { value: "all", label: t`All Locations` },
        ...locations.map((location) => ({
          value: location.id,
          label: location.name
        }))
      ],
      [locations, t]
    );

    const getLocationPath = (locId: string) => {
      return `${path.to.maintenanceDispatches}?location=${locId}`;
    };

    const columns = useMemo<ColumnDef<MaintenanceDispatch>[]>(() => {
      return [
        {
          accessorKey: "maintenanceDispatchId",
          header: t`Dispatch ID`,
          cell: ({ row }) => (
            <Hyperlink to={path.to.maintenanceDispatch(row.original.id)}>
              {row.original.maintenanceDispatchId}
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },
        {
          accessorKey: "workCenterId",
          header: t`Work Center`,
          cell: ({ row }) => {
            const workCenterId = row.original.workCenterId;
            if (!workCenterId) {
              return <span className="text-muted-foreground">Unassigned</span>;
            }
            const workCenter = workCenters.find(
              (wc) => wc.value === workCenterId
            );
            if (!workCenter) {
              return <span className="text-muted-foreground">Unknown</span>;
            }
            return (
              <Hyperlink to={path.to.workCenter(workCenterId)}>
                <Enumerable value={workCenter.label} />
              </Hyperlink>
            );
          },
          meta: {
            mobile: "P3",
            icon: <LuBuilding />,
            filter: {
              type: "static",
              options: workCenters.map((wc) => ({
                value: wc.value,
                label: <Enumerable value={wc.label} />
              }))
            }
          }
        },
        {
          accessorKey: "source",
          header: t`Source`,
          cell: (item) => {
            const source = item.getValue<(typeof maintenanceSource)[number]>();
            return <MaintenanceSource source={source} />;
          },
          meta: {
            mobile: "P2",
            icon: <LuDna />,
            filter: {
              type: "static",
              options: maintenanceSource.map((source) => ({
                value: source,
                label: source
              }))
            }
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: (item) => {
            const status =
              item.getValue<(typeof maintenanceDispatchStatuses)[number]>();
            return <MaintenanceStatus status={status} />;
          },
          meta: {
            mobile: "P2",
            icon: <LuStar />,
            filter: {
              type: "static",
              options: maintenanceDispatchStatuses.map((status) => ({
                value: status,
                label: <MaintenanceStatus status={status} />
              }))
            },
            pluralHeader: t`Statuses`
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
            icon: <LuChartNoAxesColumnIncreasing />,
            filter: {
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
          accessorKey: "oeeImpact",
          header: t`OEE Impact`,
          cell: (item) => {
            const impact = item.getValue<(typeof oeeImpact)[number]>();
            return <MaintenanceOeeImpact oeeImpact={impact} />;
          },
          meta: {
            icon: <LuChartNoAxesColumnIncreasing />,
            filter: {
              type: "static",
              options: oeeImpact.map((impact) => ({
                value: impact,
                label: <MaintenanceOeeImpact oeeImpact={impact} />
              }))
            }
          }
        },
        {
          accessorKey: "plannedStartTime",
          header: t`Planned Start`,
          cell: ({ row }) => {
            const date = row.original.plannedStartTime;
            return date ? <DateTime value={date} variant="date" /> : "-";
          },
          meta: {
            icon: <LuCalendar />
          }
        },
        {
          accessorKey: "assignee",
          header: t`Assignee`,
          cell: ({ row }) => {
            const assignee = row.original.assignee;
            if (!assignee) {
              return <span className="text-muted-foreground">Unassigned</span>;
            }
            return (
              <HStack>
                <EmployeeAvatar employeeId={assignee} size="xs" />
              </HStack>
            );
          },
          meta: {
            icon: <LuUser />
          }
        },
        {
          accessorKey: "actualFailureModeId",
          header: t`Actual Failure Mode`,
          cell: ({ row }) => {
            const actualFailureModeId = row.original.actualFailureModeId;
            const failureMode = failureModes.find(
              (mode) => mode.id === actualFailureModeId
            );
            if (!actualFailureModeId) {
              return null;
            }
            return <Enumerable value={failureMode?.name ?? null} />;
          },
          meta: {
            icon: <LuCircleAlert />,
            filter: {
              type: "static",
              options: failureModes?.map((mode) => ({
                value: mode.id,
                label: <Enumerable value={mode.name} />
              }))
            }
          }
        },
        {
          accessorKey: "suspectedFailureModeId",
          header: t`Suspected Failure Mode`,
          cell: ({ row }) => {
            const suspectedFailureModeId = row.original.suspectedFailureModeId;
            const failureMode = failureModes.find(
              (mode) => mode.id === suspectedFailureModeId
            );
            if (!suspectedFailureModeId) {
              return null;
            }
            return <Enumerable value={failureMode?.name ?? null} />;
          },
          meta: {
            icon: <LuCircleAlert />,
            filter: {
              type: "static",
              options: failureModes?.map((mode) => ({
                value: mode.id,
                label: <Enumerable value={mode.name} />
              }))
            }
          }
        },
        {
          accessorKey: "createdBy",
          header: t`Created By`,
          cell: ({ row }) => {
            const createdBy = row.original.createdBy;
            return <EmployeeAvatar employeeId={createdBy} size="xs" />;
          },
          meta: {
            icon: <LuUser />,
            filter: {
              type: "static",
              options: people.map((employee) => ({
                value: employee.id,
                label: employee.name
              }))
            }
          }
        },
        {
          accessorKey: "createdAt",
          header: t`Created At`,
          cell: ({ row }) => {
            const date = row.original.createdAt;
            return date ? <DateTime value={date} variant="date" /> : "-";
          },
          meta: {
            icon: <LuCalendar />
          }
        },
        {
          accessorKey: "updatedBy",
          header: t`Updated By`,
          cell: ({ row }) => {
            const updatedBy = row.original.updatedBy;
            return <EmployeeAvatar employeeId={updatedBy} size="xs" />;
          },
          meta: {
            icon: <LuUser />,
            filter: {
              type: "static",
              options: people.map((employee) => ({
                value: employee.id,
                label: employee.name
              }))
            }
          }
        },
        {
          accessorKey: "updatedAt",
          header: t`Updated At`,
          cell: ({ row }) => {
            const date = row.original.updatedAt;
            return date ? <DateTime value={date} variant="date" /> : "-";
          },
          meta: {
            icon: <LuCalendar />
          }
        }
      ];
    }, [workCenters, failureModes.find, failureModes?.map, people.map, t]);

    const renderContextMenu = useCallback(
      (row: MaintenanceDispatch) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              onClick={() => {
                navigate(path.to.maintenanceDispatch(row.id));
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              <Trans>Edit Dispatch</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={!permissions.has(Permissions.Resources.Dispatches.Full)}
              onClick={() => {
                navigate(
                  `${path.to.deleteMaintenanceDispatch(row.id)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              <Trans>Delete Dispatch</Trans>
            </MenuItem>
          </>
        );
      },
      [navigate, params, permissions]
    );

    return (
      <Table<MaintenanceDispatch>
        data={data}
        infinite={infinite}
        columns={columns}
        defaultColumnPinning={{
          left: ["maintenanceDispatchId"]
        }}
        defaultColumnVisibility={{
          suspectedFailureModeId: false,
          createdBy: false,
          createdAt: false,
          updatedBy: false,
          updatedAt: false
        }}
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
            {permissions.has(Permissions.Resources.Dispatches.Create) && (
              <New
                label={t`Dispatch`}
                to={`${path.to.newMaintenanceDispatch}?${params.toString()}`}
              />
            )}
          </div>
        }
        renderContextMenu={renderContextMenu}
        title={t`Maintenance Dispatches`}
      />
    );
  }
);

MaintenanceDispatchesTable.displayName = "MaintenanceDispatchesTable";
export default MaintenanceDispatchesTable;
