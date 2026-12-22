// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack } from "@carbon/react";
import { toDisplayCredit, toDisplayDebit } from "@carbon/utils/accounting";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuAxis3D,
  LuBookmark,
  LuCalendar,
  LuCircleDollarSign,
  LuContainer,
  LuFileText,
  LuLandmark,
  LuQrCode,
  LuReceipt,
  LuShoppingCart,
  LuTag
} from "react-icons/lu";
import { DateTime, Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import {
  journalEntrySourceTypes,
  journalLineDocumentType
} from "~/modules/accounting/accounting.models";
import type {
  AccountClass,
  GeneralLedgerDimension,
  GeneralLedgerRow
} from "~/modules/accounting/types";
import JournalEntryStatus from "~/modules/accounting/ui/JournalEntries/JournalEntryStatus";
import { path } from "~/utils/path";

type GeneralLedgerTableProps = {
  data: GeneralLedgerRow[];
  count: number;
  // The loader's cursor for the next page (infinite scroll).
  nextCursor: string | null;
  accounts: { id: string; number: string | null; name: string | null }[];
  // The company group's active dimensions, one column each
  dimensions: GeneralLedgerDimension[];
  currencyCode: string;
};

const defaultColumnVisibility = {
  supplierInvoiceNumber: false
};

function accountLabel(line: GeneralLedgerRow) {
  return [line.account?.number, line.account?.name].filter(Boolean).join(" ");
}

// `amount` is signed by the account's natural balance, so debit and credit
// depend on the account's class
function debitOf(line: GeneralLedgerRow) {
  return toDisplayDebit(
    line.amount ?? 0,
    (line.account?.class ?? "Asset") as AccountClass
  );
}

function creditOf(line: GeneralLedgerRow) {
  return toDisplayCredit(
    line.amount ?? 0,
    (line.account?.class ?? "Asset") as AccountClass
  );
}

const GeneralLedgerTable = memo(
  ({
    data,
    count,
    nextCursor,
    accounts,
    dimensions,
    currencyCode
  }: GeneralLedgerTableProps) => {
    const { t } = useLingui();
    const columns = useMemo<ColumnDef<GeneralLedgerRow>[]>(
      () => [
        {
          accessorKey: "postingDate",
          header: t`Date`,
          cell: ({ row }) => (
            <DateTime value={row.original.postingDate} variant="date" />
          ),
          meta: {
            mobile: "P2",
            icon: <LuCalendar />
          }
        },
        {
          accessorKey: "journalEntryId",
          header: t`Journal Entry`,
          cell: ({ row }) => (
            <HStack spacing={2}>
              <Hyperlink
                to={path.to.journalEntryDetails(row.original.journalId!)}
              >
                {row.original.journalEntryId}
              </Hyperlink>
              {row.original.status !== "Posted" && row.original.status && (
                <JournalEntryStatus status={row.original.status} />
              )}
            </HStack>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookmark />
          }
        },
        {
          accessorKey: "accountId",
          header: t`Account`,
          cell: ({ row }) => accountLabel(row.original) || "—",
          // The journal line view has no account number to sort by, and
          // sorting by accountId would order by the id, not the number
          enableSorting: false,
          meta: {
            mobile: "P3",
            icon: <LuLandmark />,
            exportValue: accountLabel,
            filter: {
              type: "static",
              isArray: true,
              options: accounts.map((account) => ({
                label: [account.number, account.name].filter(Boolean).join(" "),
                value: account.id
              }))
            }
          }
        },
        {
          accessorKey: "description",
          header: t`Description`,
          cell: ({ row }) => (
            <span className="line-clamp-1 max-w-[320px]">
              {row.original.description ??
                row.original.journalDescription ??
                "—"}
            </span>
          ),
          meta: {
            icon: <LuFileText />,
            exportValue: (row) =>
              row.description ?? row.journalDescription ?? null
          }
        },
        {
          id: "debit",
          header: t`Debit`,
          cell: ({ row }) => {
            const debit = debitOf(row.original);
            return debit !== 0 ? (
              <Money value={debit} currency={currencyCode} />
            ) : (
              ""
            );
          },
          meta: {
            icon: <LuCircleDollarSign />,
            exportValue: debitOf
          }
        },
        {
          id: "credit",
          header: t`Credit`,
          cell: ({ row }) => {
            const credit = creditOf(row.original);
            return credit !== 0 ? (
              <Money value={credit} currency={currencyCode} />
            ) : (
              ""
            );
          },
          meta: {
            icon: <LuCircleDollarSign />,
            exportValue: creditOf
          }
        },
        {
          accessorKey: "sourceType",
          header: t`Source`,
          cell: ({ row }) => <Enumerable value={row.original.sourceType} />,
          meta: {
            icon: <LuTag />,
            filter: {
              type: "static",
              isArray: true,
              options: journalEntrySourceTypes.map((v) => ({
                label: <Enumerable value={v} />,
                value: v
              }))
            }
          }
        },
        {
          accessorKey: "documentType",
          header: t`Document Type`,
          cell: ({ row }) => <Enumerable value={row.original.documentType} />,
          meta: {
            icon: <LuTag />,
            filter: {
              type: "static",
              isArray: true,
              options: journalLineDocumentType.map((v) => ({
                label: <Enumerable value={v} />,
                value: v
              }))
            }
          }
        },
        // Read from the line's document, not columns of the view, so they
        // are neither sortable nor filterable
        {
          id: "party",
          header: t`Customer / Supplier`,
          cell: ({ row }) => row.original.party ?? "",
          meta: {
            icon: <LuContainer />,
            exportValue: (row) => row.party
          }
        },
        {
          id: "invoiceNumber",
          header: t`Invoice Number`,
          cell: ({ row }) => row.original.invoiceNumber ?? "",
          meta: {
            icon: <LuReceipt />,
            exportValue: (row) => row.invoiceNumber
          }
        },
        {
          id: "supplierInvoiceNumber",
          header: t`Supplier Invoice Number`,
          cell: ({ row }) => row.original.supplierInvoiceNumber ?? "",
          meta: {
            icon: <LuQrCode />,
            exportValue: (row) => row.supplierInvoiceNumber
          }
        },
        {
          id: "purchaseOrderNumber",
          header: t`Purchase Order`,
          cell: ({ row }) => row.original.purchaseOrderNumber ?? "",
          meta: {
            icon: <LuShoppingCart />,
            exportValue: (row) => row.purchaseOrderNumber
          }
        },
        // The value's name (an item's readable id, a customer's name), read
        // from the line's dimension assignments
        ...dimensions.map<ColumnDef<GeneralLedgerRow>>((dimension) => ({
          id: `dimension_${dimension.id}`,
          header: dimension.name,
          cell: ({ row }) => row.original.dimensions[dimension.id] ?? "",
          meta: {
            icon: <LuAxis3D />,
            exportValue: (row) => row.dimensions[dimension.id] ?? null
          }
        }))
      ],
      [accounts, dimensions, t, currencyCode]
    );

    return (
      <Table<GeneralLedgerRow>
        data={data}
        columns={columns}
        count={count}
        infinite={{ dataKey: "lines", nextCursor }}
        defaultColumnVisibility={defaultColumnVisibility}
        title={t`General Ledger`}
        // The page's Download exports every line of the period, not one page
        withCsvExport={false}
      />
    );
  }
);

GeneralLedgerTable.displayName = "GeneralLedgerTable";
export default GeneralLedgerTable;
