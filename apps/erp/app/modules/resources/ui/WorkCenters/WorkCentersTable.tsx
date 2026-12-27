// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { activeJobStatuses } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  toastError,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure,
  useMount,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  LuActivity,
  LuAlignLeft,
  LuBuilding2,
  LuCheck,
  LuDollarSign,
  LuLocateFixed,
  LuPower,
  LuRedoDot,
  LuTrash,
  LuTriangleAlert,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { EmployeeAvatar, Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { EnumerableGroup } from "~/components/EnumerableGroup";
import { useProcesses } from "~/components/Form/Process";
import { Confirm } from "~/components/Modals";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import {
  usePermissions,
  useUrlParams,
  useUser,
  useBaseCurrency
} from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { WorkCenter, WorkCenterListRow } from "~/modules/resources/types";
import { usePeople } from "~/stores";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";

const logger = getLogger("erp", "workcenterstable");

type WorkCentersTableProps = {
  data: WorkCenterListRow[];
  count: number;
  infinite: InfiniteOptions;
  departments: ListItem[];
  locations: ListItem[];
};

const defaultColumnVisibility = {
  description: false,
  createdAt: false,
  createdBy: false,
  updatedAt: false,
  updatedBy: false
};

const WorkCentersTable = memo(
  ({
    data,
    count,
    infinite,
    departments,
    locations
  }: WorkCentersTableProps) => {
    const { t } = useLingui();
    const navigate = useNavigate();
    const [params] = useUrlParams();
    const [people] = usePeople();

    const permissions = usePermissions();
    const deactivateModal = useDisclosure();
    const activateModal = useDisclosure();
    const [selectedWorkCenter, setSelectedWorkCenter] =
      useState<WorkCenter | null>(null);

    const baseCurrency = useBaseCurrency();
    const processes = useProcesses();

    const onActivate = (data: WorkCenter) => {
      setSelectedWorkCenter(data);
      activateModal.onOpen();
    };

    const onDeactivate = (data: WorkCenter) => {
      setSelectedWorkCenter(data);
      deactivateModal.onOpen();
    };

    const onCancel = () => {
      deactivateModal.onClose();
      activateModal.onClose();
    };

    const customColumns = useCustomColumns<WorkCenterListRow>("workCenter");
    const columns = useMemo<ColumnDef<WorkCenterListRow>[]>(() => {
      const defaultColumns: ColumnDef<WorkCenterListRow>[] = [
        {
          accessorKey: "name",
          header: t`Work Center`,
          cell: ({ row }) => (
            <HStack>
              {((row.original.processes as any[]) ?? []).length > 0 ? (
                <Hyperlink to={row.original.id!}>
                  <Enumerable
                    value={row.original.name}
                    className="cursor-pointer"
                  />
                </Hyperlink>
              ) : (
                <Hyperlink to={row.original.id!}>
                  <HStack spacing={2}>
                    <LuTriangleAlert />
                    <span>{row.original.name}</span>
                  </HStack>
                </Hyperlink>
              )}
            </HStack>
          ),
          meta: {
            mobile: "P1",
            icon: <LuLocateFixed />
          }
        },
        {
          id: "status",
          header: t`Machine Status`,
          cell: ({ row }) => {
            const occupants = row.original.occupants;
            if (occupants.length === 0) {
              return <Badge variant="green">{t`Free`}</Badge>;
            }
            return (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-help">
                    <Badge variant="orange">{t`Busy`}</Badge>
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">
                  {occupants.map((occupant) => (
                    <div key={occupant.productionEventId}>
                      {occupant.jobReadableId} ·{" "}
                      {occupant.isSensor
                        ? t`Machine sensor`
                        : occupant.employeeName}
                    </div>
                  ))}
                </TooltipContent>
              </Tooltip>
            );
          },
          meta: {
            icon: <LuActivity />
          }
        },
        {
          id: "processes",
          header: t`Processes`,
          cell: ({ row }) => (
            <EnumerableGroup
              items={((row.original.processes ?? []) as Array<string>).flatMap(
                (p) => {
                  const process = processes.find((proc) => proc.value === p);
                  if (!process) return [];
                  return {
                    label: process.label,
                    to: path.to.process(process.value)
                  };
                }
              )}
            />
          ),
          meta: {
            mobile: "P3",
            icon: <LuRedoDot />,
            filter: {
              type: "static",
              options: processes.map((process) => ({
                value: process.value,
                label: <Enumerable value={process.label} />
              })),
              isArray: true
            }
          }
        },
        {
          accessorKey: "locationName",
          header: t`Location`,
          cell: (item) => <Enumerable value={item.getValue<string>()} />,
          meta: {
            icon: <LuBuilding2 />,
            filter: {
              type: "static",
              options: locations.map(({ name }) => ({
                value: name,
                label: <Enumerable value={name} />
              }))
            }
          }
        },
        {
          accessorKey: "departmentName",
          header: t`Department`,
          cell: (item) => <Enumerable value={item.getValue<string>()} />,
          meta: {
            icon: <LuBuilding2 />,
            filter: {
              type: "static",
              options: departments.map(({ name }) => ({
                value: name,
                label: <Enumerable value={name} />
              }))
            }
          }
        },
        {
          accessorKey: "active",
          header: t`Active`,
          cell: (item) => (
            <Checkbox
              aria-label={t`Active`}
              isChecked={item.getValue<boolean>()}
            />
          ),
          meta: {
            filter: {
              type: "static",
              options: [
                { value: "true", label: "Active" },
                { value: "false", label: "Inactive" }
              ]
            },
            pluralHeader: t`Active Statuses`,
            icon: <LuCheck />
          }
        },
        {
          accessorKey: "description",
          header: t`Description`,
          cell: ({ row }) => (
            <span className="max-w-[300px] line-clamp-1">
              {row.original.description}
            </span>
          ),
          meta: {
            icon: <LuAlignLeft />
          }
        },
        {
          accessorKey: "laborRate",
          header: t`Labor Rate`,
          cell: ({ row }) => (
            <span>
              <Money
                value={row.original.laborRate ?? 0}
                currency={baseCurrency}
              />
            </span>
          ),
          meta: {
            icon: <LuDollarSign />
          }
        },
        {
          accessorKey: "machineRate",
          header: t`Machine Rate`,
          cell: ({ row }) => (
            <span>
              <Money
                value={row.original.machineRate ?? 0}
                currency={baseCurrency}
              />
            </span>
          ),
          meta: {
            icon: <LuDollarSign />
          }
        },
        {
          accessorKey: "overheadRate",
          header: t`Overhead Rate`,
          cell: ({ row }) => (
            <span>
              <Money
                value={row.original.overheadRate ?? 0}
                currency={baseCurrency}
              />
            </span>
          ),
          meta: {
            icon: <LuDollarSign />
          }
        },
        {
          id: "createdBy",
          header: t`Created By`,
          cell: ({ row }) => (
            <EmployeeAvatar employeeId={row.original.createdBy} />
          ),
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
          id: "updatedBy",
          header: t`Updated By`,
          cell: ({ row }) => (
            <EmployeeAvatar employeeId={row.original.updatedBy} />
          ),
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
        }
      ];
      return [...defaultColumns, ...customColumns];
      // `processes` arrives from a fetcher AFTER the first render. Without it
      // here the cell closure keeps the empty first-render array forever, so
      // every process id fails its label lookup and the column renders blank.
    }, [
      processes,
      locations,
      departments,
      people,
      customColumns,
      t,
      baseCurrency
    ]);

    const renderContextMenu = useCallback<(row: WorkCenter) => JSX.Element>(
      (row) => (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.workCenter(row.id!)}?${params?.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Work Center</Trans>
          </MenuItem>
          {row.active ? (
            <MenuItem
              disabled={
                !permissions.has(Permissions.Resources.WorkCenters.Full)
              }
              onClick={() => onDeactivate(row)}
            >
              <MenuIcon icon={<LuPower />} />
              <Trans>Deactivate Work Center</Trans>
            </MenuItem>
          ) : (
            <MenuItem
              disabled={
                !permissions.has(Permissions.Resources.WorkCenters.Full)
              }
              onClick={() => onActivate(row)}
            >
              <MenuIcon icon={<LuCheck />} />
              <Trans>Activate Work Center</Trans>
            </MenuItem>
          )}
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Resources.WorkCenters.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteWorkCenter(row.id!)}?${params?.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Work Center</Trans>
          </MenuItem>
        </>
      ),

      // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
      [navigate, params, permissions]
    );

    return (
      <>
        <Table<WorkCenterListRow>
          data={data}
          infinite={infinite}
          defaultColumnVisibility={defaultColumnVisibility}
          columns={columns}
          count={count ?? 0}
          importCSV={[
            {
              table: "workCenter" as const,
              label: "Work Centers"
            }
          ]}
          primaryAction={
            permissions.has(Permissions.Resources.WorkCenters.Edit) && (
              <New label={t`Work Center`} to={`new?${params.toString()}`} />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Work Centers`}
          table="workCenter"
          withSavedView
        />

        {selectedWorkCenter && selectedWorkCenter.id && (
          <DeactivateWorkCenterModal
            workCenter={selectedWorkCenter}
            isOpen={deactivateModal.isOpen}
            onCancel={onCancel}
            onSubmit={onCancel}
          />
        )}

        {selectedWorkCenter && selectedWorkCenter.id && (
          <Confirm
            action={path.to.workCenterActivate(selectedWorkCenter.id)}
            title={`Activate ${selectedWorkCenter?.name} Work Center`}
            text={`Are you sure you want to activate the ${selectedWorkCenter?.name} work center?`}
            confirmText="Activate"
            isOpen={activateModal.isOpen}
            onCancel={onCancel}
            onSubmit={onCancel}
          />
        )}
      </>
    );
  }
);

WorkCentersTable.displayName = "WorkCentersTable";
export default WorkCentersTable;

function DeactivateWorkCenterModal({
  workCenter,
  isOpen,
  onCancel,
  onSubmit
}: {
  workCenter: WorkCenter;
  isOpen: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <DeactivateWorkCenterBody
          workCenter={workCenter}
          onCancel={onCancel}
          onSubmit={onSubmit}
        />
      </ModalContent>
    </Modal>
  );
}

function DeactivateWorkCenterBody({
  workCenter,
  onCancel,
  onSubmit
}: {
  workCenter: WorkCenter;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const [hasNoActiveOperations, setHasNoActiveOperations] = useState(false);
  const [jobsWithActiveOperations, setJobsWithActiveOperations] = useState<
    {
      jobId: string;
      id: string;
    }[]
  >([]);

  const uniqueJobsWithActiveOperations = useMemo(() => {
    return jobsWithActiveOperations.filter(
      (job, index, self) =>
        index === self.findIndex((t) => t.jobId === job.jobId)
    );
  }, [jobsWithActiveOperations]);

  const { carbon } = useCarbon();
  const { company } = useUser();

  const getActiveOperations = async () => {
    if (!carbon) return;
    const { data, error } = await carbon
      .from("jobOperation")
      .select("job(jobId, id, status)")
      .in("job.status", [...activeJobStatuses])
      .neq("status", "Done")
      .eq("workCenterId", workCenter.id!)
      .eq("companyId", company?.id);
    if (error) {
      logger.error("Failed to load the active operations of a work center", {
        workCenterId: workCenter.id,
        error
      });
    }

    if (data) {
      setJobsWithActiveOperations(
        data.map((job) => job.job).filter((job) => Boolean(job))
      );
      setHasNoActiveOperations(data.length === 0);
    } else {
      toastError("Failed to check active operations", error);
    }
  };

  const fetcher = useAction<{}>({
    onSettled: () => {
      if (submitted.current) {
        onSubmit?.();
        submitted.current = false;
      }
    }
  });
  const submitted = useRef(false);
  useMount(() => {
    getActiveOperations();
  });

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Deactivate {workCenter.name}</Trans>
        </ModalTitle>
      </ModalHeader>

      <ModalBody>
        {uniqueJobsWithActiveOperations.length > 0 ? (
          <Alert variant="destructive">
            <LuTriangleAlert className="h-4 w-4" />
            <AlertTitle>
              <Trans>
                These jobs have operations assigned to this work center:
              </Trans>
            </AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4 mt-2 space-y-1">
                {uniqueJobsWithActiveOperations.map((job, index) => (
                  <li key={index} className="text-sm font-medium flex gap-2">
                    <Hyperlink to={path.to.jobDetails(job.id)}>
                      {job.jobId}
                    </Hyperlink>
                  </li>
                ))}
              </ul>
              <p className="mt-2">
                <Trans>
                  Move these operations to another work center, or finish them,
                  before you deactivate it.
                </Trans>
              </p>
            </AlertDescription>
          </Alert>
        ) : (
          <p>
            <Trans>
              Are you sure you want to deactivate the {workCenter.name} work
              center?
            </Trans>
          </p>
        )}
      </ModalBody>

      <ModalFooter>
        <Button variant="secondary" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <fetcher.Form
          method="post"
          action={path.to.workCenterDeactivate(workCenter.id!)}
          onSubmit={() => (submitted.current = true)}
        >
          <Button
            variant="destructive"
            isLoading={fetcher.state !== "idle"}
            isDisabled={
              fetcher.state !== "idle" || hasNoActiveOperations === false
            }
            type="submit"
          >
            <Trans>Deactivate</Trans>
          </Button>
        </fetcher.Form>
      </ModalFooter>
    </>
  );
}
