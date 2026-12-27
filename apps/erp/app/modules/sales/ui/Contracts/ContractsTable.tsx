// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import type { ContractBillingBasis } from "@carbon/database/contract-schedule";
import {
  BarProgress,
  MenuIcon,
  MenuItem,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo, useState } from "react";
import {
  LuBookMarked,
  LuCalendar,
  LuCalendarClock,
  LuDollarSign,
  LuSquareUser,
  LuStar,
  LuTag,
  LuText,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { CustomerAvatar, Hyperlink, New, Table } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import {
  useCurrencyFormatter,
  useDateFormatter,
  usePermissions,
  useBaseCurrency
} from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import {
  customerContractStatuses,
  customerContractTypes
} from "~/modules/sales/sales.models";
import { useCustomers } from "~/stores";
import { path } from "~/utils/path";
import ContractStatus from "./ContractStatus";
import type { ContractListItem } from "./types";

type ContractsTableProps = {
  data: ContractListItem[];
  count: number;
  /** Which list this is: service contracts or project contracts. */
  billingBasis: ContractBillingBasis;
  infinite: InfiniteOptions;
};

/** The columns only a service contract fills: its value, what is invoiced of
 *  it and its next invoice all come from the invoice schedule. A project
 *  contract bills project cost, which the view does not sum. */
const scheduleOnlyColumns = new Set([
  "contractValue",
  "invoicedToDate",
  "nextInvoiceDate"
]);

const ContractsTable = memo((props: ContractsTableProps) => {
  const baseCurrency = useBaseCurrency();
  const { data, count, billingBasis, infinite } = props;
  const { t } = useLingui();
  const permissions = usePermissions();
  const navigate = useNavigate();
  const { formatDate } = useDateFormatter();
  const [customers] = useCustomers();

  const [selected, setSelected] = useState<ContractListItem | null>(null);
  const deleteModal = useDisclosure();

  const customColumns = useCustomColumns<ContractListItem>("customerContract");

  const columns = useMemo<ColumnDef<ContractListItem>[]>(() => {
    const contractTypeLabels: Record<
      (typeof customerContractTypes)[number],
      string
    > = {
      "New Sales": t`New Sales`,
      Existing: t`Existing`,
      Expansion: t`Expansion`,
      Reactivation: t`Reactivation`,
      Contraction: t`Contraction`
    };

    const defaultColumns: ColumnDef<ContractListItem>[] = [
      {
        accessorKey: "customerContractId",
        header: t`Contract`,
        cell: ({ row }) => (
          <Hyperlink to={path.to.contract(row.original.id!)}>
            <span className="whitespace-nowrap">
              {row.original.customerContractId}
            </span>
          </Hyperlink>
        ),
        meta: {
          icon: <LuBookMarked />
        }
      },
      {
        accessorKey: "name",
        header: t`Name`,
        cell: (item) => (
          <span className="line-clamp-1">{item.getValue<string>()}</span>
        ),
        meta: {
          icon: <LuText />
        }
      },
      {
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
          exportValue: (row: ContractListItem) =>
            row.customerName ?? row.customerId
        }
      },
      {
        accessorKey: "contractType",
        header: t`Type`,
        cell: ({ row }) =>
          row.original.contractType
            ? contractTypeLabels[row.original.contractType]
            : "—",
        meta: {
          filter: {
            type: "static",
            options: customerContractTypes.map((type) => ({
              value: type,
              label: contractTypeLabels[type]
            }))
          },
          icon: <LuTag />
        }
      },
      {
        accessorKey: "status",
        header: t`Status`,
        cell: ({ row }) => <ContractStatus status={row.original.status} />,
        meta: {
          filter: {
            type: "static",
            options: customerContractStatuses.map((status) => ({
              value: status,
              label: <ContractStatus status={status} />
            }))
          },
          pluralHeader: t`Statuses`,
          icon: <LuStar />
        }
      },
      {
        accessorKey: "contractValue",
        header: t`Contract Value`,
        cell: ({ row }) =>
          // A Draft's schedule is computed on its page, not stored — the view
          // has nothing to sum until it is confirmed or edited.
          row.original.status === "Draft" &&
          !Number(row.original.contractValue) ? (
            <span>—</span>
          ) : (
            <Money
              value={row.original.contractValue}
              currency={row.original.currencyCode ?? baseCurrency}
            />
          ),
        meta: {
          icon: <LuDollarSign />
        }
      },
      {
        accessorKey: "invoicedToDate",
        header: t`Invoiced to Date`,
        cell: ({ row }) => (
          <InvoicedProgress
            invoiced={Number(row.original.invoicedToDate ?? 0)}
            total={Number(row.original.contractValue ?? 0)}
            currencyCode={row.original.currencyCode}
          />
        ),
        meta: {
          icon: <LuDollarSign />
        }
      },
      {
        accessorKey: "nextInvoiceDate",
        header: t`Next Invoice`,
        cell: (item) => formatDate(item.getValue<string>()) || "—",
        meta: {
          icon: <LuCalendarClock />
        }
      },
      {
        accessorKey: "endDate",
        header: t`Ends On`,
        cell: (item) =>
          item.getValue<string | null>()
            ? formatDate(item.getValue<string>())
            : t`Open-ended`,
        meta: {
          icon: <LuCalendar />
        }
      },
      {
        accessorKey: "createdAt",
        header: t`Created At`,
        cell: (item) => formatDate(item.getValue<string>()),
        meta: {
          icon: <LuCalendar />
        }
      }
    ];

    const basisColumns =
      billingBasis === "Project"
        ? defaultColumns.filter(
            (column) =>
              !(
                "accessorKey" in column &&
                scheduleOnlyColumns.has(String(column.accessorKey))
              )
          )
        : defaultColumns;

    return [...basisColumns, ...customColumns];
  }, [billingBasis, customers, customColumns, formatDate, t, baseCurrency]);

  const isProject = billingBasis === "Project";

  const renderContextMenu = useMemo(() => {
    return (row: ContractListItem) => (
      <>
        <MenuItem
          disabled={!permissions.has(Permissions.Sales.ServiceContracts.View)}
          onClick={() => {
            navigate(path.to.contract(row.id!));
          }}
        >
          <MenuIcon icon={<EditIcon />} />
          <Trans>Edit</Trans>
        </MenuItem>
        <MenuItem
          disabled={
            !permissions.has(Permissions.Sales.ServiceContracts.Full) ||
            row.status !== "Draft"
          }
          destructive
          onClick={() => {
            setSelected(row);
            deleteModal.onOpen();
          }}
        >
          <MenuIcon icon={<LuTrash />} />
          <Trans>Delete</Trans>
        </MenuItem>
      </>
    );
  }, [deleteModal, navigate, permissions]);

  return (
    <>
      <Table<ContractListItem>
        count={count}
        infinite={infinite}
        columns={columns}
        data={data}
        defaultColumnPinning={{
          left: ["customerContractId"]
        }}
        primaryAction={
          permissions.has(Permissions.Sales.ServiceContracts.Create) && (
            <New
              label={isProject ? t`Project Contract` : t`Service Contract`}
              to={isProject ? path.to.newProjectContract : path.to.newContract}
            />
          )
        }
        renderContextMenu={renderContextMenu}
        title={isProject ? t`Project Contracts` : t`Service Contracts`}
        table="customerContract"
        withSavedView
      />

      {selected?.id && (
        <ConfirmDelete
          action={path.to.deleteContract(selected.id)}
          isOpen={deleteModal.isOpen}
          name={selected.customerContractId ?? ""}
          text={t`Are you sure you want to delete ${selected.customerContractId ?? ""}? This cannot be undone.`}
          onCancel={() => {
            deleteModal.onClose();
          }}
          onSubmit={() => {
            deleteModal.onClose();
          }}
        />
      )}
    </>
  );
});
ContractsTable.displayName = "ContractsTable";

/** Invoiced to date as a share of the contract value. A Draft with no stored
 *  schedule has no value to measure against, so it shows a dash. */
const InvoicedProgress = ({
  invoiced,
  total,
  currencyCode
}: {
  invoiced: number;
  total: number;
  currencyCode?: string | null;
}) => {
  const baseCurrency = useBaseCurrency();
  const currency = currencyCode ?? baseCurrency;
  const formatter = useCurrencyFormatter({ currency });
  if (total <= 0) return <span>—</span>;
  return (
    <BarProgress
      className="min-w-32"
      progress={invoiced}
      max={total}
      value={<Money value={invoiced} currency={currency} />}
      valueText={formatter.format(invoiced)}
    />
  );
};

export default ContractsTable;
