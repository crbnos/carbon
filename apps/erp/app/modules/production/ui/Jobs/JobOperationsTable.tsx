// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { Button, HStack } from "@carbon/react";
import { patchOf } from "@carbon/utils/object";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { AiOutlinePartition } from "react-icons/ai";
import {
  LuCircleCheckBig,
  LuClipboardList,
  LuHash,
  LuPlay,
  LuRefreshCcwDot,
  LuRotateCcw,
  LuTriangleAlert,
  LuWrench
} from "react-icons/lu";
import { useFetcher, useFetchers, useParams } from "react-router";
import { Hyperlink, Table } from "~/components";
import { EditableNumber } from "~/components/Editable";
import { Enumerable } from "~/components/Enumerable";
import { usePermissions, useUser } from "~/hooks";
import type { JobOperation } from "~/modules/production/types";
import { operationTypes } from "~/modules/shared/shared.models";
import { path } from "~/utils/path";
import { JobOperationStatus } from "./JobOperationStatus";

type JobOperationsTableProps = {
  data: JobOperation[];
  count: number;
  // The loader's cursor for the next page (infinite scroll).
  nextCursor: string | null;
  // Whether a scrap approval rule is on: Qty. Scrapped is then not typed here.
  scrapNeedsApproval: boolean;
};

const editableOperationQuantities = [
  "operationQuantity",
  "quantityScrapped",
  "quantityComplete",
  "quantityReworked"
] as const;

const JobOperationsTable = memo((props: JobOperationsTableProps) => {
  const { data, count, nextCursor, scrapNeedsApproval } = props;
  const { jobId } = useParams();
  const { t } = useLingui();
  if (!jobId) throw new Error("Job ID is required");

  const fetcher = useFetcher<{}>();
  const permissions = usePermissions();

  const columns = useMemo<ColumnDef<JobOperation>[]>(() => {
    return [
      {
        accessorKey: "description",
        header: t`Description`,
        cell: ({ row }) => (
          <HStack className="py-1">
            <JobOperationStatus
              operation={{
                id: row.original.id,
                jobId,
                status: row.original.status
              }}
            />
            <Hyperlink
              to={`${path.to.jobProductionEvents(
                jobId
              )}?filter=jobOperationId:eq:${row.original.id}`}
              className="max-w-[260px] truncate"
            >
              {row.original.description}
            </Hyperlink>
          </HStack>
        ),
        meta: {
          mobile: "P1",
          icon: <LuClipboardList />
        }
      },
      {
        id: "mes",
        header: t`MES`,
        cell: ({ row }) => (
          <Button size="sm" variant="secondary" leftIcon={<LuPlay />} asChild>
            <a href={path.to.external.mesJobOperation(row.original.id)}>
              {t`Open`}
            </a>
          </Button>
        ),
        meta: {
          icon: <LuPlay />
        }
      },
      {
        id: "item",
        header: t`Item`,
        cell: ({ row }) => {
          return row.original.jobMakeMethod?.item?.readableIdWithRevision;
        },
        meta: {
          icon: <AiOutlinePartition />
        }
      },
      {
        accessorKey: "operationType",
        header: t`Operation Type`,
        cell: (item) => <Enumerable value={item.getValue<string>() ?? null} />,
        meta: {
          filter: {
            type: "static",
            options: operationTypes.map((value) => ({
              value,
              label: <Enumerable value={value ?? null} />
            }))
          },
          icon: <LuWrench />
        }
      },

      {
        accessorKey: "targetQuantity",
        header: t`Quantity`,
        cell: (item) =>
          item.getValue<number>() ?? item.row.original.operationQuantity ?? 0,
        meta: {
          icon: <LuHash />
        }
      },
      {
        accessorKey: "quantityComplete",
        header: t`Qty. Complete`,
        cell: (item) => item.getValue(),
        meta: {
          icon: <LuCircleCheckBig />
        }
      },
      {
        accessorKey: "quantityScrapped",
        header: t`Qty. Scrapped`,
        cell: (item) => item.getValue(),
        meta: {
          icon: <LuTriangleAlert />
        }
      },
      {
        accessorKey: "quantityReworked",
        header: t`Qty. Reworked`,
        cell: (item) => item.getValue(),
        meta: {
          icon: <LuRotateCcw />
        }
      }
    ];
  }, [jobId, t]);

  const { carbon } = useCarbon();
  const { id: userId } = useUser();
  const onCellEdit = useCallback(
    async (id: string, value: unknown, row: JobOperation) => {
      if (!carbon) throw new Error("Carbon client not found");
      const field = editableOperationQuantities.find((name) => name === id);
      if (!field || typeof value !== "number") {
        throw new Error(`${id} cannot be set to ${String(value)}`);
      }
      const patch: Database["public"]["Tables"]["jobOperation"]["Update"] =
        patchOf(field, value);
      return await carbon
        .from("jobOperation")
        .update({ ...patch, updatedBy: userId })
        .eq("id", row.id!);
    },
    [carbon, userId]
  );

  // While a scrap rule is on, scrap is recorded on the job's Quantities, which
  // keep the reason and the sign-off; the database refuses a typed total.
  const editableComponents = useMemo(() => {
    return {
      operationQuantity: EditableNumber(onCellEdit),
      ...(scrapNeedsApproval
        ? {}
        : { quantityScrapped: EditableNumber(onCellEdit) }),
      quantityComplete: EditableNumber(onCellEdit),
      quantityReworked: EditableNumber(onCellEdit)
    };
  }, [onCellEdit, scrapNeedsApproval]);

  const pendingItems = usePendingItems();
  // The Table reads a new `data` array as a revalidation and re-reads every
  // loaded page, so the overlay keeps `data` itself while nothing is pending
  // and changes only with the pending statuses.
  const pendingKey = pendingItems
    .map((pendingItem) => `${pendingItem.id}:${pendingItem.status}`)
    .join(",");

  const optimisticData = useMemo<typeof data>(() => {
    if (pendingItems.length === 0) return data;
    return data.map((item) => {
      const pendingItem = pendingItems.find(
        (pendingItem) => pendingItem.id === item.id
      );
      if (pendingItem) {
        return {
          ...item,
          status: pendingItem.status
        };
      }
      return item;
    });
    // oxlint-disable-next-line react/exhaustive-deps -- pendingKey stands in for pendingItems
  }, [data, pendingKey]);

  return (
    <Table<JobOperation>
      mobileLayout="table"
      compact
      count={count}
      // Scoped to one job: no list registry entry, so no `listKey`.
      infinite={{ dataKey: "operations", nextCursor }}
      columns={columns}
      data={optimisticData}
      primaryAction={
        data.length > 0 && permissions.has(Permissions.Production.Jobs.Edit) ? (
          <fetcher.Form action={path.to.jobRecalculate(jobId)} method="post">
            <Button
              leftIcon={<LuRefreshCcwDot />}
              isLoading={fetcher.state !== "idle"}
              isDisabled={fetcher.state !== "idle"}
              type="submit"
              variant="secondary"
            >
              Recalculate
            </Button>
          </fetcher.Form>
        ) : undefined
      }
      editableComponents={editableComponents}
      title={t`Operations`}
      withInlineEditing={permissions.has(Permissions.Production.Jobs.Edit)}
    />
  );
});

JobOperationsTable.displayName = "JobOperationsTable";

export default JobOperationsTable;

const usePendingItems = () => {
  type PendingItem = ReturnType<typeof useFetchers>[number] & {
    formData: FormData;
  };

  return useFetchers()
    .filter((fetcher): fetcher is PendingItem => {
      return fetcher.formAction === path.to.jobOperationStatus;
    })
    .reduce<{ id: string; status: JobOperation["status"] }[]>(
      (acc, fetcher) => {
        const id = fetcher.formData.get("id") as string;
        const status = fetcher.formData.get("status") as JobOperation["status"];

        if (id && status) {
          const newItem: { id: string; status: JobOperation["status"] } = {
            id,
            status
          };

          return [...acc, newItem];
        }
        return acc;
      },
      []
    );
};
