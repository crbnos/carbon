// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Constants } from "@carbon/database";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import { DateTime, EmployeeAvatar, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useQuantityFormatter } from "~/hooks";
import type { PartialIdTag } from "~/modules/production/types";
import { usePeople } from "~/stores";

type PartialIdTagsTableProps = {
  data: PartialIdTag[];
  count: number;
  // The loader's cursor for the next page (infinite scroll).
  nextCursor: string | null;
  operations: { id: string; description: string | null }[];
};

/** A job's partial ID tags, read-only: tags are made and voided in the MES. */
const PartialIdTagsTable = memo(
  ({ data, count, nextCursor, operations }: PartialIdTagsTableProps) => {
    const { t } = useLingui();
    const [people] = usePeople();
    const formatQuantity = useQuantityFormatter();

    const columns = useMemo<ColumnDef<PartialIdTag>[]>(() => {
      // The CSV writes the name the avatar shows (`EmployeeAvatar`).
      const names = new Map(people.map((person) => [person.id, person.name]));
      const personName = (id: string | null | undefined) =>
        !id ? null : id === "system" ? t`System` : (names.get(id) ?? null);
      return [
        {
          accessorKey: "partialIdTagId",
          header: t`Tag`,
          cell: ({ row }) => row.original.partialIdTagId,
          meta: { mobile: "P1" }
        },
        {
          accessorKey: "jobOperationId",
          header: t`Operation`,
          cell: ({ row }) => row.original.jobOperation?.description ?? null,
          meta: {
            exportValue: (row) => row.jobOperation?.description ?? null,
            filter: {
              type: "static",
              options: operations.map((operation) => ({
                value: operation.id,
                label: <Enumerable value={operation.description} />
              }))
            }
          }
        },
        {
          id: "item",
          header: t`Item`,
          cell: ({ row }) => row.original.item?.readableIdWithRevision,
          meta: {
            exportValue: (row) => row.item?.readableIdWithRevision ?? null
          }
        },
        {
          accessorKey: "quantity",
          header: t`Quantity`,
          cell: ({ row }) =>
            row.original.unitOfMeasureCode
              ? `${formatQuantity(row.original.quantity)} ${row.original.unitOfMeasureCode}`
              : formatQuantity(row.original.quantity),
          meta: {
            mobile: "P2",
            // The CSV says the unit, as the column does.
            exportValue: (row) =>
              row.unitOfMeasureCode
                ? `${row.quantity} ${row.unitOfMeasureCode}`
                : row.quantity
          }
        },
        {
          accessorKey: "containerNumber",
          header: t`Container`,
          cell: ({ row }) => {
            const { containerNumber: n, containerCount: count } = row.original;
            return t`${n} of ${count}`;
          },
          meta: {
            exportValue: ({ containerNumber: n, containerCount: count }) =>
              t`${n} of ${count}`
          }
        },
        {
          accessorKey: "remarks",
          header: t`Remarks`,
          cell: ({ row }) => (
            <span
              className="max-w-[200px] truncate block"
              title={row.original.remarks ?? ""}
            >
              {row.original.remarks}
            </span>
          )
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: ({ row }) => <Enumerable value={row.original.status} />,
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: Constants.public.Enums.partialIdTagStatus.map(
                (status) => ({
                  value: status,
                  label: <Enumerable value={status} />
                })
              )
            }
          }
        },
        {
          id: "prints",
          header: t`Prints`,
          cell: ({ row }) => row.original.printCount[0]?.count ?? 0,
          meta: { exportValue: (row) => row.printCount[0]?.count ?? 0 }
        },
        {
          id: "lastPrintedBy",
          header: t`Last Printed By`,
          cell: ({ row }) => {
            const [last] = row.original.lastPrint;
            return last ? <EmployeeAvatar employeeId={last.createdBy} /> : null;
          },
          meta: {
            exportValue: (row) => personName(row.lastPrint[0]?.createdBy)
          }
        },
        {
          id: "lastPrintedAt",
          header: t`Last Printed At`,
          cell: ({ row }) => {
            const [last] = row.original.lastPrint;
            return last ? (
              <DateTime value={last.createdAt} variant="absolute" />
            ) : null;
          },
          // The timestamp as stored, as Created At exports it.
          meta: { exportValue: (row) => row.lastPrint[0]?.createdAt ?? null }
        },
        {
          accessorKey: "createdBy",
          header: t`Created By`,
          cell: ({ row }) => (
            <EmployeeAvatar employeeId={row.original.createdBy} />
          ),
          meta: {
            exportValue: (row) => personName(row.createdBy),
            filter: {
              type: "static",
              options: people.map((employee) => ({
                value: employee.id,
                label: <Enumerable value={employee.name} />
              }))
            }
          }
        },
        {
          accessorKey: "createdAt",
          header: t`Created At`,
          cell: ({ row }) => (
            <DateTime value={row.original.createdAt} variant="absolute" />
          )
        },
        {
          accessorKey: "voidedBy",
          header: t`Voided By`,
          cell: ({ row }) => (
            <EmployeeAvatar employeeId={row.original.voidedBy} />
          ),
          meta: { exportValue: (row) => personName(row.voidedBy) }
        },
        {
          accessorKey: "voidedAt",
          header: t`Voided At`,
          cell: ({ row }) => (
            <DateTime value={row.original.voidedAt} variant="absolute" />
          )
        }
      ];
    }, [formatQuantity, operations, people, t]);

    return (
      <Table<PartialIdTag>
        compact
        count={count}
        // Scoped to one job: no list registry entry, so no `listKey`.
        infinite={{ dataKey: "tags", nextCursor }}
        columns={columns}
        data={data}
        title={t`Partial ID Tags`}
      />
    );
  }
);

PartialIdTagsTable.displayName = "PartialIdTagsTable";

export default PartialIdTagsTable;
