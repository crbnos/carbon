// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Constants } from "@carbon/database";
import { TruncatedTooltipText } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuCalendar,
  LuClock,
  LuHash,
  LuLayers,
  LuListChecks,
  LuListTodo,
  LuStar,
  LuUser,
  LuZap
} from "react-icons/lu";
import { useSearchParams } from "react-router";
import { DateTime, EmployeeAvatar, Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import type { PlanningRunListItem } from "~/modules/production/types";
import { useItems } from "~/stores";
import { usePeople } from "~/stores/people";
import { path } from "~/utils/path";
import { PLANNING_RUN_LIST_EXPORT_VALUES } from "./planning-run-list-export";
import { PlanningRunStatus } from "./PlanningRunStatus";

type PlanningRunsTableProps = {
  data: PlanningRunListItem[];
  count: number;
  infinite: InfiniteOptions;
  /** The drawer a run opens: Production's (default) or Purchasing's. */
  runPath?: (id: string) => string;
};

const PlanningRunsTable = memo((props: PlanningRunsTableProps) => {
  const { data, count, infinite, runPath = path.to.planningRun } = props;
  const { t } = useLingui();
  const [people] = usePeople();
  const [items] = useItems();
  // a run opened while the list is filtered to an item opens on that item
  const [searchParams] = useSearchParams();
  const filteredItemId =
    searchParams
      .getAll("filter")
      .map((filter) => filter.split(":"))
      .find(([column]) => column === "itemId")?.[2]
      ?.split(",")[0] ?? null;
  // the list's own query (filter, sort, search) stays under the drawer, so
  // the list behind it does not reload as every run; `item` only names the
  // drawer's starting item
  const runSearch = useMemo(() => {
    const params = new URLSearchParams(searchParams);
    params.delete("item");
    if (filteredItemId) params.set("item", filteredItemId);
    return params.toString();
  }, [searchParams, filteredItemId]);
  const listInfinite = useMemo(
    () => ({
      ...infinite,
      ignoreParams: [...(infinite.ignoreParams ?? []), "item"]
    }),
    [infinite]
  );

  const columns = useMemo<ColumnDef<PlanningRunListItem>[]>(
    () => [
      {
        accessorKey: "startedAt",
        header: t`Started`,
        // opens the run's drawer: the planned orders it changed
        cell: ({ row }) => (
          <Hyperlink to={`${runPath(row.original.id)}?${runSearch}`}>
            {/* as the run's drawer titles it: the viewer's locale, and the
                time zones on hover */}
            <DateTime value={row.original.startedAt} variant="absolute" />
          </Hyperlink>
        ),
        meta: { mobile: "P1", icon: <LuCalendar /> }
      },
      {
        accessorKey: "status",
        header: t`Status`,
        cell: ({ row }) => <PlanningRunStatus status={row.original.status} />,
        meta: {
          mobile: "P2",
          icon: <LuStar />,
          filter: {
            type: "static",
            options: Constants.public.Enums.planningRunStatus.map((value) => ({
              value,
              label: <PlanningRunStatus status={value} />
            }))
          }
        }
      },
      {
        accessorKey: "trigger",
        header: t`Trigger`,
        cell: ({ row }) => <Enumerable value={row.original.trigger} />,
        meta: {
          mobile: "P3",
          icon: <LuZap />,
          filter: {
            type: "static",
            options: Constants.public.Enums.planningRunTrigger.map((value) => ({
              value,
              label: <Enumerable value={value} />
            }))
          }
        }
      },
      {
        accessorKey: "triggerReason",
        header: t`Reason`,
        cell: ({ row }) => row.original.triggerReason ?? "—",
        meta: { icon: <LuHash /> }
      },
      {
        // computed per row, so it neither sorts nor exports as a column of
        // the list; the export value is shared with the background export
        id: "duration",
        header: t`Duration`,
        enableSorting: false,
        cell: ({ row }) =>
          PLANNING_RUN_LIST_EXPORT_VALUES.duration(row.original),
        meta: {
          icon: <LuClock />,
          exportValue: PLANNING_RUN_LIST_EXPORT_VALUES.duration
        }
      },
      {
        // the Items count, and the item filter: `itemId` is no column of a
        // run, so `getPlanningRuns` keeps the runs that changed the item
        id: "itemId",
        accessorFn: (row) => row.itemCount,
        header: t`Items`,
        enableSorting: false,
        cell: ({ row }) => row.original.itemCount,
        meta: {
          icon: <LuListTodo />,
          filterHeader: t`Item`,
          exportValue: (row) => row.itemCount,
          filter: {
            type: "static",
            options: items.map((item) => ({
              value: item.id,
              label: item.readableIdWithRevision
            }))
          }
        }
      },
      {
        accessorKey: "plannedOrdersCreated",
        header: t`Orders created`,
        cell: ({ row }) => row.original.plannedOrdersCreated,
        meta: { icon: <LuLayers /> }
      },
      {
        accessorKey: "plannedOrdersUpdated",
        header: t`Orders updated`,
        cell: ({ row }) => row.original.plannedOrdersUpdated,
        meta: { icon: <LuLayers /> }
      },
      {
        accessorKey: "plannedOrdersDeleted",
        header: t`Orders deleted`,
        cell: ({ row }) => row.original.plannedOrdersDeleted,
        meta: { icon: <LuLayers /> }
      },
      {
        accessorKey: "planningActionsCreated",
        header: t`Actions created`,
        cell: ({ row }) => row.original.planningActionsCreated,
        meta: { icon: <LuListChecks /> }
      },
      {
        accessorKey: "planningActionsUpdated",
        header: t`Actions updated`,
        cell: ({ row }) => row.original.planningActionsUpdated,
        meta: { icon: <LuListChecks /> }
      },
      {
        accessorKey: "planningActionsDeleted",
        header: t`Actions deleted`,
        cell: ({ row }) => row.original.planningActionsDeleted,
        meta: { icon: <LuListChecks /> }
      },
      {
        accessorKey: "openActionCount",
        header: t`Open actions`,
        // null: the run did not write the worklist (skipped, failed, or a
        // newer run wrote it first), so the open count is not its own
        cell: ({ row }) => row.original.openActionCount ?? "—",
        meta: { icon: <LuListChecks /> }
      },
      {
        accessorKey: "createdBy",
        header: t`Started by`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.createdBy} />
        ),
        meta: {
          icon: <LuUser />,
          // the browser export writes the on-screen name; the background
          // export resolves it through the list's `exportNames`
          exportValue: (row) =>
            row.createdBy === "system"
              ? t`System`
              : (people.find((person) => person.id === row.createdBy)?.name ??
                row.createdBy)
        }
      },
      {
        accessorKey: "errorMessage",
        header: t`Error`,
        cell: ({ row }) =>
          // the whole text on hover; the run's drawer shows it too
          row.original.errorMessage ? (
            <TruncatedTooltipText
              tooltip={row.original.errorMessage}
              className="block max-w-[320px] truncate"
              contentClassName="max-w-md [overflow-wrap:anywhere]"
            >
              {row.original.errorMessage}
            </TruncatedTooltipText>
          ) : (
            "—"
          ),
        meta: { icon: <LuHash /> }
      }
    ],
    [t, people, items, runSearch, runPath]
  );

  return (
    <Table<PlanningRunListItem>
      data={data}
      columns={columns}
      count={count}
      infinite={listInfinite}
      title={t`MRP Runs`}
      table="planningRun"
    />
  );
});

PlanningRunsTable.displayName = "PlanningRunsTable";
export default PlanningRunsTable;
