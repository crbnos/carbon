// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Checkbox,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo, useState } from "react";
import {
  LuBookMarked,
  LuCalendar,
  LuCalendarClock,
  LuContainer,
  LuCreditCard,
  LuDollarSign,
  LuHash,
  LuPencil,
  LuQrCode,
  LuStar,
  LuTrash,
  LuTriangleAlert,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import {
  CustomerAvatar,
  DateTime,
  EmployeeAvatar,
  Hyperlink,
  ItemThumbnail,
  New,
  Table
} from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useLineItemRows } from "~/components/LineItemRows";
import { ConfirmDelete } from "~/components/Modals";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import { useCurrencyFormatter, usePermissions, useBaseCurrency } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { salesInvoiceStatusType } from "~/modules/invoicing/invoicing.models";
import {
  STATUS_SHOWN,
  salesInvoiceShownStatus
} from "~/modules/invoicing/invoicing.utils";
import type { SalesInvoiceListItem } from "~/modules/invoicing/types";
import { useCustomers, usePeople } from "~/stores";
import { path } from "~/utils/path";
import SalesInvoiceStateBadge from "./SalesInvoiceStateBadge";
import SalesInvoiceStatus from "./SalesInvoiceStatus";

type SalesInvoicesTableProps = {
  data: SalesInvoiceListItem[];
  count: number;
  infinite: InfiniteOptions;
};

const SalesInvoicesTable = memo((props: SalesInvoicesTableProps) => {
  const { data, count, infinite } = props;

  const { t } = useLingui();
  const permissions = usePermissions();
  const navigate = useNavigate();
  const currencyFormatter = useCurrencyFormatter();
  const baseCurrency = useBaseCurrency();

  const [selectedSalesInvoice, setSelectedSalesInvoice] =
    useState<SalesInvoiceListItem | null>(null);
  const closeSalesInvoiceModal = useDisclosure();

  const [people] = usePeople();
  const [customers] = useCustomers();
  const customColumns = useCustomColumns<SalesInvoiceListItem>("salesInvoice");

  const columns = useMemo<ColumnDef<SalesInvoiceListItem>[]>(() => {
    const defaultColumns: ColumnDef<SalesInvoiceListItem>[] = [
      {
        accessorKey: "invoiceId",
        header: t`Invoice Number`,
        cell: ({ row }) => (
          <HStack>
            <ItemThumbnail
              size="sm"
              thumbnailPath={row.original.thumbnailPath}
              // @ts-expect-error
              type={row.original.itemType || "Part"}
            />
            <Hyperlink to={path.to.salesInvoiceDetails(row.original.id!)}>
              {row.original?.invoiceId}
            </Hyperlink>
          </HStack>
        ),
        meta: {
          mobile: "P1",
          icon: <LuBookMarked />
        }
      },
      {
        id: "customerId",
        header: t`Customer`,
        cell: ({ row }) => (
          <CustomerAvatar customerId={row.original.customerId} />
        ),
        meta: {
          mobile: "P3",
          exportValue: (row) => row.customerName,
          filter: {
            type: "static",
            options: customers?.map((customer) => ({
              value: customer.id,
              label: customer.name
            }))
          },
          icon: <LuContainer />
        }
      },
      {
        id: "invoiceCustomerId",
        header: t`Invoice Customer`,
        cell: ({ row }) => (
          <CustomerAvatar customerId={row.original.invoiceCustomerId} />
        ),
        meta: {
          exportValue: (row) => row.invoiceCustomerName,
          filter: {
            type: "static",
            options: customers?.map((customer) => ({
              value: customer.id,
              label: customer.name
            }))
          },
          icon: <LuContainer />
        }
      },
      {
        id: "glCodes",
        header: t`GL Codes`,
        cell: ({ row }) => row.original.glCodes,
        enableSorting: false,
        meta: {
          exportValue: (row) => row.glCodes,
          icon: <LuHash />
        }
      },
      {
        accessorKey: "customerReference",
        header: t`Customer PO`,
        cell: (item) => item.getValue(),
        meta: {
          icon: <LuQrCode />
        }
      },
      {
        accessorKey: "status",
        header: t`Status`,
        cell: ({ row }) => {
          const invoice = row.original;
          // A held draft needs review; a posted invoice shows whether it went
          // out, as its page does. Held drafts and failed sends filter under
          // "Needs Review".
          return (
            <span className="flex items-center gap-1">
              <SalesInvoiceStatus
                status={salesInvoiceShownStatus(invoice.status, invoice.state)}
              />
              {!STATUS_SHOWN.has(invoice.state) && (
                <SalesInvoiceStateBadge
                  state={invoice.state}
                  invoice={invoice}
                />
              )}
            </span>
          );
        },
        meta: {
          mobile: "P2",
          filter: {
            type: "static",
            options: salesInvoiceStatusType.map((status) => ({
              value: status,
              label: <SalesInvoiceStatus status={status} />
            }))
          },
          pluralHeader: t`Statuses`,
          icon: <LuStar />
        }
      },
      {
        accessorKey: "needsReview",
        header: t`Needs Review`,
        cell: (item) => {
          const invoiceId = item.row.original.invoiceId;
          return (
            <Checkbox
              isChecked={item.getValue<boolean>()}
              aria-label={t`Needs review: ${invoiceId}`}
            />
          );
        },
        meta: {
          filter: {
            type: "static",
            options: [
              { value: "true", label: t`Yes` },
              { value: "false", label: t`No` }
            ]
          },
          icon: <LuTriangleAlert />
        }
      },
      {
        accessorKey: "scheduled",
        header: t`Scheduled`,
        cell: (item) => {
          const invoiceId = item.row.original.invoiceId;
          return (
            <Checkbox
              isChecked={item.getValue<boolean>()}
              aria-label={t`Scheduled: ${invoiceId}`}
            />
          );
        },
        meta: {
          filter: {
            type: "static",
            options: [
              { value: "true", label: t`Yes` },
              { value: "false", label: t`No` }
            ]
          },
          icon: <LuCalendarClock />
        }
      },
      {
        accessorKey: "invoiceTotal",
        header: t`Invoice Total`,
        cell: (item) => (
          <Money
            value={item.getValue<number | null>() ?? 0}
            currency={baseCurrency}
          />
        ),
        meta: {
          mobile: "P2",
          icon: <LuDollarSign />,
          totalCurrency: baseCurrency,
          formatter: currencyFormatter.format,
          renderTotal: true
        }
      },
      {
        accessorKey: "balance",
        header: t`Balance`,
        cell: (item) => (
          <Money
            value={item.getValue<number | null>() ?? 0}
            currency={baseCurrency}
          />
        ),
        meta: {
          icon: <LuDollarSign />,
          totalCurrency: baseCurrency,
          formatter: currencyFormatter.format,
          renderTotal: true
        }
      },
      {
        id: "assignee",
        header: t`Assignee`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.assignee} />
        ),
        meta: {
          filter: {
            type: "static",
            options: people.map((employee) => ({
              value: employee.id,
              label: employee.name
            }))
          },
          icon: <LuUser />
        }
      },
      {
        accessorKey: "dateIssued",
        header: t`Issued Date`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          filter: {
            type: "dateRange"
          },
          icon: <LuCalendar />
        }
      },
      {
        accessorKey: "dateDue",
        header: t`Due Date`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          filter: {
            type: "dateRange"
          },
          icon: <LuCalendar />
        }
      },
      {
        accessorKey: "datePaid",
        header: t`Paid Date`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          filter: {
            type: "dateRange"
          },
          icon: <LuCalendar />
        }
      },
      {
        accessorKey: "postingDate",
        header: t`Posting Date`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          filter: {
            type: "dateRange"
          },
          icon: <LuCalendar />
        }
      },
      {
        accessorKey: "paymentTermName",
        header: t`Payment Terms`,
        cell: (item) => <Enumerable value={item.getValue<string>()} />,
        meta: {
          icon: <LuCreditCard />
        }
      },
      {
        id: "createdBy",
        header: t`Created By`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.createdBy} />
        ),
        meta: {
          filter: {
            type: "static",
            options: people.map((employee) => ({
              value: employee.id,
              label: employee.name
            }))
          },
          icon: <LuUser />
        }
      },
      {
        accessorKey: "createdAt",
        header: t`Created At`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          icon: <LuCalendar />
        }
      },
      {
        id: "updatedBy",
        header: t`Updated By`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.updatedBy} />
        ),
        meta: {
          filter: {
            type: "static",
            options: people.map((employee) => ({
              value: employee.id,
              label: employee.name
            }))
          },
          icon: <LuUser />
        }
      },
      {
        accessorKey: "updatedAt",
        header: t`Updated At`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          icon: <LuCalendar />
        }
      }
    ];

    return [...defaultColumns, ...customColumns];
  }, [currencyFormatter, customColumns, people, customers, t, baseCurrency]);

  const renderContextMenu = useMemo(() => {
    return (row: SalesInvoiceListItem) => (
      <>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.edit}
          disabled={!permissions.has({ "invoicing.salesInvoices": "View" })}
          onClick={() => navigate(path.to.salesInvoice(row.id!))}
        >
          <MenuIcon icon={<LuPencil />} />
          <Trans>Edit</Trans>
        </MenuItem>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.delete}
          disabled={
            row.status !== "Draft" ||
            !permissions.has({ "invoicing.salesInvoices": "Full" })
          }
          destructive
          onClick={() => {
            setSelectedSalesInvoice(row);
            closeSalesInvoiceModal.onOpen();
          }}
        >
          <MenuIcon icon={<LuTrash />} />
          <Trans>Delete</Trans>
        </MenuItem>
      </>
    );
  }, [closeSalesInvoiceModal, navigate, permissions]);

  const lineItemRows = useLineItemRows<SalesInvoiceListItem>("sales-invoices");

  return (
    <>
      <Table<SalesInvoiceListItem>
        getRowLabel={(row) => row.invoiceId ?? undefined}
        count={count}
        columns={columns}
        data={data}
        {...lineItemRows}
        infinite={infinite}
        serverExport={{
          csv: `${path.to.invoicingSales}.csv`,
          xlsx: `${path.to.invoicingSales}.xlsx`
        }}
        withCsvExport={false}
        defaultColumnPinning={{
          left: ["invoiceId"]
        }}
        defaultColumnVisibility={{
          invoiceCustomerId: false,
          needsReview: false,
          paymentTermName: false,
          dateIssued: false,
          datePaid: false,
          postingDate: false,
          createdAt: false,
          createdBy: false,
          updatedAt: false,
          updatedBy: false
        }}
        primaryAction={
          permissions.has({ "invoicing.salesInvoices": "Create" }) && (
            <New label={t`Sales Invoice`} to={path.to.newSalesInvoice} />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Sales Invoices`}
        table="salesInvoice"
        withSavedView
      />

      {selectedSalesInvoice && selectedSalesInvoice.id && (
        <ConfirmDelete
          action={path.to.deleteSalesInvoice(selectedSalesInvoice.id)}
          isOpen={closeSalesInvoiceModal.isOpen}
          name={selectedSalesInvoice.invoiceId!}
          text={t`Are you sure you want to permanently delete ${selectedSalesInvoice.invoiceId!}?`}
          onCancel={() => {
            closeSalesInvoiceModal.onClose();
          }}
          onSubmit={() => {
            closeSalesInvoiceModal.onClose();
          }}
        />
      )}
    </>
  );
});

SalesInvoicesTable.displayName = "SalesInvoicesTable";

export default SalesInvoicesTable;
