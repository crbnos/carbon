// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLocationTimeZone } from "@carbon/database";
import { holdsGate } from "@carbon/database/access";
import {
  nextJobAllows,
  nextUpByWorkCenter,
  startedOperationIds
} from "@carbon/lib/production/next-job";
import { compareQueueCards } from "@carbon/lib/production/queue-order";
import { getLogger } from "@carbon/logger";
import { useChangedRows } from "@carbon/query";
import {
  Button,
  CarbonPulse,
  ClientOnly,
  cn,
  HStack,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  Switch,
  toast,
  useInterval,
  useLocalStorage,
  useMount,
  VStack
} from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import {
  getLocalTimeZone,
  now,
  parseAbsolute,
  toZoned
} from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useState } from "react";
import { LuFactory, LuSettings2, LuX } from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, useFetcher, useLoaderData } from "react-router";
import type { ColumnFilter } from "#/components/Filter";
import { ActiveFilters, Filter, useFilters } from "#/components/Filter";
import type { Column, DisplaySettings, Item } from "#/components/Kanban";
import { Kanban } from "#/components/Kanban";
import { MesAppBar, MesQueueHeader } from "#/components/MesAppBar";
import { MesEmptyState } from "#/components/MesEmptyState";
import SearchFilter from "#/components/SearchFilter";
import { userContext } from "#/context";
import { useUrlParams, useUser } from "#/hooks";
import { getCompanySettings } from "#/services/inventory.service";
import { getFilters, setFilters } from "#/services/operation.server";
import {
  getActiveJobOperationsByLocation,
  getCustomers,
  getJobOperationBatchMembers,
  getJobProjects,
  getMyPeopleAssignment,
  getProcessesList,
  getWorkCentersByLocation
} from "#/services/operations.service";
import { getPeopleOverride } from "#/services/people.server";
import { usePeople } from "#/stores";
import { type BatchTotals, collapseBatches } from "#/utils/collapseBatches";
import { makeDurations } from "#/utils/durations";
import type { Handle } from "#/utils/handle";
import { pageMeta } from "#/utils/meta";
import { path } from "#/utils/path";
import {
  matchesDates,
  parseDates,
  type ScheduleDate
} from "#/utils/scheduleFilters";

export const handle: Handle = {
  realtime: ["job", "jobOperation", "productionEvent"]
};

const log = getLogger("mes");

/** A batch card ties by its smallest member id, as Next up does. */
function comparePriorityThenId(a: Item, b: Item): number {
  return compareQueueCards(
    { priority: a.priority, sortId: a.sortId ?? a.id },
    { priority: b.priority, sortId: b.sortId ?? b.id }
  );
}

/**
 * Per batch: the member count, summed quantities and member job numbers, from
 * the batch members' rows.
 */
function getBatchTotals(
  members: NonNullable<
    Awaited<ReturnType<typeof getJobOperationBatchMembers>>["data"]
  >
): Map<string, BatchTotals> {
  const totals = new Map<string, BatchTotals>();
  for (const member of members) {
    if (!member.jobOperationBatchId) continue;
    const total = totals.get(member.jobOperationBatchId) ?? {
      size: 0,
      quantity: 0,
      targetQuantity: 0,
      jobReadableIds: []
    };
    total.size += 1;
    total.quantity += member.operationQuantity ?? 0;
    total.targetQuantity +=
      member.targetQuantity ?? member.operationQuantity ?? 0;
    if (member.job?.jobId) total.jobReadableIds.push(member.job.jobId);
    totals.set(member.jobOperationBatchId, total);
  }
  return totals;
}

export const meta: MetaFunction = () => pageMeta("Schedule");

export async function loader({ context, request }: LoaderFunctionArgs) {
  const { companyId, permissions } = await authorize(request, {});
  const serviceRole = getCarbonServiceRole();
  const canPickAnyJob = holdsGate(
    permissions,
    { "production.priorities": "Edit" },
    companyId
  );

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  const search = searchParams.get("search");
  const filterParam = searchParams.getAll("filter").filter(Boolean);
  const saved = searchParams.get("saved") === "1";

  // Handle saved filters
  const headers = new Headers();
  const savedFilters = await getFilters(request);

  if (saved) {
    if (savedFilters && typeof savedFilters === "string") {
      const savedFiltersArray = savedFilters.split(",");
      const newUrl = new URL(request.url);
      newUrl.searchParams.delete("saved");
      savedFiltersArray.forEach((filter) => {
        newUrl.searchParams.append("filter", filter);
      });
      return redirect(`${newUrl.pathname}${newUrl.search}`);
    } else if (filterParam.length === 0) {
      // No saved filters and no current filters, just remove the saved param
      const newUrl = new URL(request.url);
      newUrl.searchParams.delete("saved");
      return redirect(`${newUrl.pathname}${newUrl.search}`);
    }
  } else {
    // Save current filters if they differ from saved ones
    const currentFiltersString = filterParam?.filter(Boolean).join(",");
    if (savedFilters !== currentFiltersString) {
      headers.append(
        "Set-Cookie",
        await setFilters(request, currentFiltersString)
      );
      // Continue with the rest of the loader but include the cookie header
      // in the final response
    }
  }

  let selectedWorkCenterIds: string[] = [];
  let selectedProcessIds: string[] = [];
  let selectedSalesOrderIds: string[] = [];
  let selectedTags: string[] = [];
  let selectedAssignee: string[] = [];
  let selectedDates: ScheduleDate[] = [];

  if (filterParam) {
    for (const filter of filterParam) {
      const [key, operator, value] = filter.split(":");
      if (key === "workCenterId") {
        if (operator === "in") {
          selectedWorkCenterIds = value.split(",");
        } else if (operator === "eq") {
          selectedWorkCenterIds = [value];
        }
      } else if (key === "processId") {
        if (operator === "in") {
          selectedProcessIds = value.split(",");
        } else if (operator === "eq") {
          selectedProcessIds = [value];
        }
      } else if (key === "salesOrderId") {
        if (operator === "in") {
          selectedSalesOrderIds = value.split(",");
        } else if (operator === "eq") {
          selectedSalesOrderIds = [value];
        }
      } else if (key === "tag") {
        if (operator === "in") {
          selectedTags = value.split(",");
        } else if (operator === "eq") {
          selectedTags = [value];
        }
      } else if (key === "assignee") {
        if (operator === "in") {
          selectedAssignee = value.split(",");
        } else if (operator === "eq") {
          selectedAssignee = [value];
        }
      } else if (key === "date") {
        selectedDates = parseDates(value);
      }
    }
  }

  const locationId = context.get(userContext)?.locationId;

  // People-assignment station default: when the operator has a manning-board
  // assignment for today and no explicit work-center filter (and hasn't
  // dismissed the default this session), open on their station.
  const effectiveUserId = context.get(userContext)?.effectiveUserId;
  // The factory's calendar day: card urgency and the people assignment both
  // read it, never the operator device's day.
  const timeZone = locationId
    ? await getLocationTimeZone(serviceRole, locationId, companyId)
    : null;
  const today = timeZone ? datetime.today(timeZone).toString() : null;
  const weekEnd = timeZone
    ? datetime
        .businessDay(datetime.weekBounds(timeZone).to, timeZone)
        .toString()
    : null;
  let peopleStation: { workCenterId: string; name: string } | null = null;
  let peopleDate: string | null = null;
  if (selectedWorkCenterIds.length === 0 && effectiveUserId && today) {
    peopleDate = today;
    const dismissed = await getPeopleOverride(request);
    if (dismissed !== today) {
      const myAssignment = await getMyPeopleAssignment(serviceRole, {
        companyId,
        employeeId: effectiveUserId,
        date: today
      });
      const assignment = myAssignment.data?.[0];
      if (assignment) {
        selectedWorkCenterIds = [assignment.workCenterId];
        peopleStation = { workCenterId: assignment.workCenterId, name: "" };
      }
    }
  }

  const [workCenters, processes, operations, settings] = await Promise.all([
    getWorkCentersByLocation(serviceRole, locationId, companyId),
    getProcessesList(serviceRole, companyId),
    getActiveJobOperationsByLocation(
      serviceRole,
      locationId,
      selectedWorkCenterIds
    ),
    getCompanySettings(serviceRole, companyId)
  ]);
  const requireNextJob = settings.data?.requireNextJob ?? false;

  if (operations.error) {
    log.error("Failed to load operations", { error: operations.error });
  }

  // Next up from the full queue, before any filter, so filtering the board
  // never changes which job is next.
  const allOperations = operations.data ?? [];
  const started = await startedOperationIds(
    serviceRole,
    companyId,
    allOperations
      .filter((op) => op.operationStatus === "Ready")
      .map((op) => op.id)
  );
  const nextUp = nextUpByWorkCenter(allOperations, started);
  const queueMembersByBatch = Map.groupBy(
    allOperations.filter((op) => op.jobOperationBatchId),
    (op) => op.jobOperationBatchId!
  );

  let filteredOperations = selectedWorkCenterIds.length
    ? (operations.data?.filter((op) =>
        selectedWorkCenterIds.includes(op.workCenterId)
      ) ?? [])
    : (operations.data ?? []);

  if (selectedSalesOrderIds.length) {
    filteredOperations = filteredOperations.filter((op) =>
      selectedSalesOrderIds.includes(op.salesOrderId)
    );
  }

  if (selectedTags.length) {
    filteredOperations = filteredOperations.filter((op) =>
      op.tags?.some((tag) => selectedTags.includes(tag))
    );
  }

  if (selectedAssignee.length) {
    filteredOperations = filteredOperations.filter((op) =>
      selectedAssignee.includes(op.assignee)
    );
  }

  if (selectedProcessIds.length) {
    filteredOperations = filteredOperations.filter((op) =>
      selectedProcessIds.includes(op.processId)
    );
  }

  if (search) {
    const term = search.toLowerCase();
    filteredOperations = filteredOperations.filter(
      (op) =>
        op.jobReadableId?.toLowerCase().includes(term) ||
        op.itemReadableId?.toLowerCase().includes(term) ||
        op.itemDescription?.toLowerCase().includes(term) ||
        op.description?.toLowerCase().includes(term) ||
        op.batchReadableId?.toLowerCase().includes(term)
    );
  }

  const batchIds = Array.from(
    new Set(
      filteredOperations
        .map((op) => op.jobOperationBatchId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const batchMembers = batchIds.length
    ? await getJobOperationBatchMembers(serviceRole, batchIds, companyId)
    : null;
  if (batchMembers?.error) {
    log.error("Failed to load batch members", { error: batchMembers.error });
  }
  const batchTotals = getBatchTotals(batchMembers?.data ?? []);

  const filteredWorkCenters =
    workCenters.data?.filter((wc: any) => {
      if (selectedWorkCenterIds.length && selectedProcessIds.length) {
        return (
          selectedWorkCenterIds.includes(wc.id!) &&
          wc.processes?.some((p: string) => selectedProcessIds.includes(p))
        );
      } else if (selectedWorkCenterIds.length) {
        return selectedWorkCenterIds.includes(wc.id!);
      } else if (selectedProcessIds.length) {
        return wc.processes?.some((p: string) =>
          selectedProcessIds.includes(p)
        );
      }
      return true;
    }) ?? [];

  const customerIds = filteredOperations.map((op) => op.jobCustomerId);
  const [customers, jobProjects] = await Promise.all([
    getCustomers(serviceRole, companyId, customerIds),
    getJobProjects(
      serviceRole,
      companyId,
      Array.from(new Set(filteredOperations.map((op) => op.jobId)))
    )
  ]);
  if (jobProjects.error) {
    log.error("Failed to load job projects", { error: jobProjects.error });
  }

  // Get unique tags and assignees for filters
  const availableTags = Array.from(
    new Set(filteredOperations.flatMap((op) => op.tags || []))
  ).sort();

  if (peopleStation) {
    peopleStation.name =
      workCenters.data?.find((wc: any) => wc.id === peopleStation?.workCenterId)
        ?.name ?? "";
  }

  return data(
    {
      peopleStation,
      peopleDate,
      today,
      columns: filteredWorkCenters
        .map((wc: any) => ({
          id: wc.id!,
          title: wc.name!,
          type: wc.processes ?? [],
          // Busy / Free: open Machine time on the work center.
          active: !!wc.occupants?.length,
          occupant: wc.occupants?.[0]
            ? {
                jobReadableId: wc.occupants[0].jobReadableId,
                employeeName: wc.occupants[0].employeeName,
                isSensor: wc.occupants[0].isSensor
              }
            : null,
          isBlocked: wc.isBlocked ?? false,
          blockingDispatchId: wc.blockingDispatchId ?? undefined,
          blockingDispatchReadableId: wc.blockingDispatchReadableId ?? undefined
        }))
        .sort((a, b) => a.title.localeCompare(b.title)) satisfies Column[],
      items: collapseBatches(
        (filteredOperations.map((op) => {
          const operation = makeDurations(op);
          return {
            id: op.id,
            assignee: op.assignee,
            tags: op.tags,
            columnId: op.workCenterId,
            columnType: op.processId,
            priority: op.priority,
            title: op.jobReadableId,
            subtitle: op.itemReadableId,
            description: op.description,
            // The JOB's due date, as on the operation view: the op's need-by
            // target labelled "Due" read as the job being due weeks early.
            dueDate: op.jobDueDate ?? undefined,
            duration:
              operation.setupDuration +
              Math.max(operation.laborDuration, operation.machineDuration),
            deadlineType: op.jobDeadlineType,
            customerId: op.jobCustomerId,
            operationQuantity: op.operationQuantity,
            targetQuantity: op.targetQuantity ?? op.operationQuantity,
            jobReadableId: op.jobReadableId,
            itemReadableId: op.itemReadableId,
            itemDescription: op.itemDescription,
            salesOrderReadableId: op.salesOrderReadableId,
            salesOrderId: op.salesOrderId,
            salesOrderLineId: op.salesOrderLineId,
            ...jobProjects.data[op.jobId],
            status: op.operationStatus,
            thumbnailPath: op.thumbnailPath,
            quantity: op.operationQuantity,
            quantityCompleted: op.quantityComplete,
            quantityReworked: op.quantityReworked,
            quantityScrapped: op.quantityScrapped,
            reworkId: op.reworkId,
            setupDuration: operation.setupDuration,
            laborDuration: operation.laborDuration,
            machineDuration: operation.machineDuration,
            batchId: op.jobOperationBatchId,
            batchReadableId: op.batchReadableId,
            hasConflict: op.hasConflict ?? undefined,
            conflictReason: op.conflictReason ?? undefined,
            startDate: op.startDate ?? undefined
          };
        }) ?? []) satisfies Item[],
        batchTotals,
        queueMembersByBatch
      )
        .sort(comparePriorityThenId)
        .map((item) => {
          const next = nextUp.get(item.columnId);
          // A hint only: the board reads events for Ready operations alone, so
          // an In Progress or Paused card counts as resumable. The gate decides.
          const hasTime =
            started.has(item.id) ||
            item.status === "In Progress" ||
            item.status === "Paused";
          return {
            ...item,
            isNextUp: !!next?.operationIds.includes(item.id),
            locked:
              requireNextJob &&
              !canPickAnyJob &&
              !nextJobAllows(next, item.id, hasTime)
          };
        })
        .filter((item) =>
          matchesDates(
            item,
            selectedDates,
            today && weekEnd ? { today, weekEnd } : null
          )
        ),
      processes: processes.data ?? [],
      workCenters: workCenters.data ?? [],
      customers: customers.data ?? [],
      availableTags
    },
    { headers }
  );
}

export default function ScheduleRoute() {
  return (
    <ClientOnly
      fallback={
        <div className="flex w-full flex-1 items-center justify-center">
          <CarbonPulse />
        </div>
      }
    >
      {() => <KanbanSchedule />}
    </ClientOnly>
  );
}

const defaultDisplaySettings: DisplaySettings = {
  emptyWorkCenters: true,
  showDuration: true,
  showCustomer: true,
  showDescription: true,
  showDueDate: true,
  showEmployee: true,
  showProgress: true,
  showStatus: true,
  showSalesOrder: true,
  showProject: true,
  showThumbnail: true
};

const DISPLAY_SETTINGS_KEY = "kanban-schedule-display-settings";
const displaySettingsMigration = {
  key: DISPLAY_SETTINGS_KEY,
  parse: (value: unknown): DisplaySettings | null =>
    value && typeof value === "object" && !Array.isArray(value)
      ? { ...defaultDisplaySettings, ...(value as Partial<DisplaySettings>) }
      : null
};

function KanbanSchedule() {
  const { t } = useLingui();
  const { id: userId, company } = useUser();
  const {
    columns,
    items: initialItems,
    processes,
    workCenters,
    availableTags,
    peopleStation,
    peopleDate
  } = useLoaderData<typeof loader>();
  const peopleOverrideFetcher = useFetcher();
  const [items, setItems] = useState<Item[]>(initialItems);

  useEffect(() => {
    setItems(initialItems);
  }, [initialItems]);

  const displayKey = `${DISPLAY_SETTINGS_KEY}:${userId}:${company.id}`;
  const [displaySettings, setDisplaySettings] = useLocalStorage(
    displayKey,
    defaultDisplaySettings,
    displaySettingsMigration
  );
  const mergedDisplaySettings = useMemo(
    () => ({ ...defaultDisplaySettings, ...displaySettings }),
    [displaySettings]
  );

  const sortItems = useCallback((items: Item[]) => {
    return [...items].sort(comparePriorityThenId);
  }, []);

  const visibleColumns = useMemo(() => {
    if (mergedDisplaySettings.emptyWorkCenters) {
      return columns;
    }

    const workCenterIdsWithOperations = new Set(
      items.map((item) => item.columnId)
    );
    return columns.filter((column) =>
      workCenterIdsWithOperations.has(column.id)
    );
  }, [columns, items, mergedDisplaySettings.emptyWorkCenters]);

  const { progressByOperation } = useProgressByOperation(
    items,
    setItems,
    sortItems
  );

  const [people] = usePeople();
  const [params] = useUrlParams();
  const { hasFilters, clearFilters } = useFilters();
  const currentFilters = params.getAll("filter").filter(Boolean);
  const filters = useMemo<ColumnFilter[]>(() => {
    return [
      {
        accessorKey: "workCenterId",
        header: t`Work Center`,
        filter: {
          type: "static",
          options: workCenters.map((col) => ({
            label: col.name!,
            value: col.id!
          }))
        }
      },
      {
        accessorKey: "processId",
        header: t`Process`,
        pluralHeader: t`Processes`,
        filter: {
          type: "static",
          options: processes
            .filter(
              (p): p is { id: string; name: string } =>
                p.id != null && p.name != null
            )
            .map((p) => ({
              label: p.name,
              value: p.id
            }))
        }
      },
      {
        accessorKey: "tag",
        header: t`Tag`,
        filter: {
          type: "static",
          options: availableTags.map((tag) => ({
            label: tag,
            value: tag
          }))
        }
      },
      {
        accessorKey: "assignee",
        header: t`Assignee`,
        filter: {
          type: "static",
          options: people.map((person) => ({
            label: person.name,
            value: person.id
          }))
        }
      },
      {
        accessorKey: "date",
        header: t`Date`,
        pluralHeader: t`Dates`,
        filter: {
          type: "static",
          options: [
            { label: t`Today`, value: "today" },
            { label: t`This week`, value: "week" },
            { label: t`Overdue`, value: "overdue" }
          ]
        }
      }
    ];
  }, [processes, workCenters, availableTags, people, t]);

  const showStationChip =
    !!peopleStation &&
    !currentFilters.some((filter) => filter.startsWith("workCenterId:"));

  const renderStationChip = (className?: string) =>
    showStationChip && peopleStation ? (
      <HStack
        spacing={0}
        className={cn("rounded-md border border-border bg-card", className)}
      >
        <span className="flex items-center gap-1.5 px-2 py-1 text-sm whitespace-nowrap">
          <LuFactory className="flex-shrink-0" />
          <Trans>Your station: {peopleStation.name}</Trans>
        </span>
        <IconButton
          aria-label={t`Clear station default`}
          icon={<LuX />}
          variant="ghost"
          size="sm"
          onClick={() =>
            peopleOverrideFetcher.submit(
              { date: peopleDate ?? "" },
              { method: "post", action: path.to.peopleOverride }
            )
          }
        />
      </HStack>
    ) : null;

  const displayPopoverContent = (
    <PopoverContent className="w-56">
      <VStack>
        <span className="text-xs font-medium text-muted-foreground">
          <Trans>Columns</Trans>
        </span>
        {[{ key: "emptyWorkCenters", label: t`Empty work centers` }].map(
          ({ key, label }) => (
            <Switch
              key={key}
              variant="small"
              label={label}
              checked={mergedDisplaySettings[key as keyof DisplaySettings]}
              onCheckedChange={(checked) =>
                setDisplaySettings((prev) => ({
                  ...defaultDisplaySettings,
                  ...prev,
                  [key]: checked
                }))
              }
            />
          )
        )}
        <Separator />
        <span className="text-xs font-medium text-muted-foreground">
          <Trans>Cards</Trans>
        </span>
        {[
          { key: "showCustomer", label: t`Customer` },
          { key: "showDescription", label: t`Description` },
          { key: "showDueDate", label: t`Due Date` },
          { key: "showDuration", label: t`Duration` },
          { key: "showProgress", label: t`Progress` },
          { key: "showStatus", label: t`Status` },
          { key: "showSalesOrder", label: t`Sales Order` },
          { key: "showProject", label: t`Project` },
          { key: "showThumbnail", label: t`Thumbnail` }
        ].map(({ key, label }) => (
          <Switch
            key={key}
            variant="small"
            label={label}
            checked={mergedDisplaySettings[key as keyof DisplaySettings]}
            onCheckedChange={(checked) =>
              setDisplaySettings((prev) => ({
                ...defaultDisplaySettings,
                ...prev,
                [key]: checked
              }))
            }
          />
        ))}
      </VStack>
    </PopoverContent>
  );

  return (
    // Phones: the shell grows with its content, so the page takes the screen
    // above the tab bar itself; each column then scrolls under its header.
    <div className="flex flex-col flex-1 min-h-0 w-full max-md:h-[calc(100dvh-var(--mes-tab-bar-h)-var(--announcement-height,0px))] max-md:flex-none">
      <MesAppBar
        title={<Trans>Schedule</Trans>}
        actions={
          <Popover>
            <PopoverTrigger asChild>
              <IconButton
                aria-label={t`Display`}
                variant="ghost"
                size="lg"
                icon={<LuSettings2 />}
              />
            </PopoverTrigger>
            {displayPopoverContent}
          </Popover>
        }
      />
      <MesQueueHeader title={<Trans>Schedule</Trans>} />
      <div className="flex flex-col flex-1 min-h-0 overflow-auto relative">
        <HStack className="px-4 py-2 justify-between bg-card border-b border-border max-md:gap-2 max-md:space-x-0 max-md:pt-3">
          <HStack className="max-md:min-w-0 max-md:flex-1 max-md:space-x-0 max-md:gap-2">
            <SearchFilter
              param="search"
              size="sm"
              placeholder={t`Search`}
              groupClassName="max-md:min-w-0 max-md:flex-1"
              className="max-md:w-full"
            />
            <Filter filters={filters} />
            {renderStationChip("max-md:hidden")}
          </HStack>

          <Popover>
            <PopoverTrigger asChild>
              <Button
                leftIcon={<LuSettings2 />}
                variant="secondary"
                className="border-dashed border-border max-md:hidden"
              >
                <Trans>Display</Trans>
              </Button>
            </PopoverTrigger>
            {displayPopoverContent}
          </Popover>
        </HStack>
        {(showStationChip || currentFilters.length > 0) && (
          <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide scroll-fade-x border-b border-border bg-card px-4 py-1.5 md:hidden [&>*]:shrink-0">
            {renderStationChip()}
            {currentFilters.length > 0 && <ActiveFilters filters={filters} />}
          </div>
        )}
        {currentFilters.length > 0 && (
          <HStack className="px-4 py-1.5 justify-between bg-card border-b border-border w-full max-md:hidden">
            <HStack>
              <ActiveFilters filters={filters} />
            </HStack>
          </HStack>
        )}
        <div className="flex flex-grow h-full items-stretch overflow-hidden relative">
          <div className="flex flex-1 min-h-full w-full relative">
            {columns.length > 0 ? (
              <Kanban
                columns={visibleColumns}
                items={items}
                {...mergedDisplaySettings}
                showEmployee={false}
                progressByItemId={progressByOperation}
              />
            ) : hasFilters ? (
              <MesEmptyState
                className="w-full h-full"
                title={<Trans>No results</Trans>}
                action={
                  <Button onClick={clearFilters}>
                    <Trans>Clear Filters</Trans>
                  </Button>
                }
              />
            ) : (
              <MesEmptyState
                className="w-full h-full"
                title={<Trans>No work centers exist</Trans>}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface Event {
  id: string;
  jobOperationId: string;
  duration: number | null;
  startTime: string | null;
  endTime: string | null;
  employeeId: string | null;
}

interface Progress {
  totalDuration: number;
  progress: number;
  active: boolean;
  employees?: Set<string>;
}

function useProgressByOperation(
  items: Item[],
  setItems: React.Dispatch<React.SetStateAction<Item[]>>,
  sortItems: (items: Item[]) => Item[]
) {
  const {
    company: { id: companyId }
  } = useUser();
  // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
  const { carbon, accessToken } = useCarbon();

  const [productionEventsByOperation, setProductionEventsByOperation] =
    useState<Record<string, Event[]>>({});

  const [progressByOperation, setProgressByOperation] = useState<
    Record<string, Progress>
  >({});

  const getProductionEvents = useCallback(
    async (operationIds: string[]) => {
      if (!carbon) return;

      const { data, error } = await carbon
        .from("productionEvent")
        .select(
          "id, jobOperationId, duration, startTime, endTime, duration, employeeId"
        )
        .eq("companyId", companyId)
        .in("jobOperationId", operationIds);

      if (error) {
        toast.error(error.message);
      }

      if (data) {
        setProductionEventsByOperation(
          data.reduce<Record<string, Event[]>>((acc, event) => {
            acc[event.jobOperationId] = [
              ...(acc[event.jobOperationId] ?? []),
              event
            ];
            return acc;
          }, {})
        );
      }
    },
    [carbon, companyId]
  );

  useMount(() => {
    getProductionEvents(items.map((item) => item.id));
  });

  const getProgress = useCallback(() => {
    const timeNow = now(getLocalTimeZone());
    const progress: Record<string, Progress> = {};

    Object.entries(productionEventsByOperation).forEach(
      ([operationId, events]) => {
        const operation = items.find((item) => item.id === operationId);
        const totalDuration =
          (operation?.setupDuration ?? 0) +
          (operation?.laborDuration ?? 0) +
          (operation?.machineDuration ?? 0);

        let currentProgress = 0;
        let active = false;
        let employees: Set<string> = new Set();
        events.forEach((event) => {
          if (event.endTime && event.duration) {
            currentProgress += event.duration * 1000;
          } else if (event.startTime) {
            active = true;

            if (event.employeeId) {
              employees.add(event.employeeId);
            }

            const startTime = toZoned(
              parseAbsolute(event.startTime, getLocalTimeZone()),
              getLocalTimeZone()
            );

            const difference = timeNow.compare(startTime);
            if (difference > 0) {
              currentProgress += difference;
            }
          }
        });

        progress[operationId] = {
          totalDuration,
          progress: currentProgress,
          active,
          employees
        };
      }
    );

    return { progress };
  }, [productionEventsByOperation, items]);

  useInterval(() => {
    const { progress } = getProgress();

    setProgressByOperation(progress);
  }, 5000);

  useEffect(() => {
    if (Object.keys(productionEventsByOperation).length > 0) {
      const { progress } = getProgress();
      setProgressByOperation(progress);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
  }, [productionEventsByOperation]);

  useChangedRows<{ id: string; workCenterId: string; priority: number }>({
    companyId,
    table: "jobOperation",
    columns: "id, workCenterId, priority",
    onChange: ({ op, ids, rows }) => {
      if (op === "DELETE") {
        setItems((prevItems: Item[]) =>
          sortItems(prevItems.filter((item: Item) => !ids.includes(item.id)))
        );
        return;
      }
      const changed = new Map(rows.map((row) => [row.id, row]));
      setItems((prevItems: Item[]) =>
        sortItems(
          prevItems.map((item: Item) => {
            const updated = changed.get(item.id);
            return updated
              ? {
                  ...item,
                  columnId: updated.workCenterId,
                  priority: updated.priority
                }
              : item;
          })
        )
      );
    }
  });

  useChangedRows<Event>({
    companyId,
    table: "productionEvent",
    onChange: ({ op, ids, rows }) => {
      setProductionEventsByOperation((prev) => {
        if (op === "DELETE") {
          return Object.fromEntries(
            Object.entries(prev).map(([operationId, events]) => [
              operationId,
              events.filter((event) => !ids.includes(event.id))
            ])
          );
        }
        const next = { ...prev };
        for (const row of rows) {
          if (!row.jobOperationId) continue;
          if (!items.some((item) => item.id === row.jobOperationId)) continue;
          const events = next[row.jobOperationId] ?? [];
          next[row.jobOperationId] = events.some((event) => event.id === row.id)
            ? events.map((event) => (event.id === row.id ? row : event))
            : [...events, row];
        }
        return next;
      });
    }
  });

  return { progressByOperation };
}
