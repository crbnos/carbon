// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  HStack,
  MENU_ITEM_SHORTCUTS,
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
  LuContainer,
  LuCreditCard,
  LuDollarSign,
  LuHash,
  LuLayoutList,
  LuQrCode,
  LuStar,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import {
  DateTime,
  EmployeeAvatar,
  Hyperlink,
  ItemThumbnail,
  New,
  SupplierAvatar,
  Table
} from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useLineItemRows } from "~/components/LineItemRows";
import { ConfirmDelete } from "~/components/Modals";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import { useCurrencyFormatter, usePermissions, useBaseCurrency } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { purchaseInvoiceStatusType } from "~/modules/invoicing/invoicing.models";
import type { PurchaseInvoiceListItem } from "~/modules/invoicing/types";
import { PurchaseInvoicingStatus } from "~/modules/invoicing/ui";
import { usePeople, useSuppliers } from "~/stores";
import { path } from "~/utils/path";

type PurchaseInvoicesTableProps = {
  data: PurchaseInvoiceListItem[];
  count: number;
  infinite: InfiniteOptions;
};

// The Purchase Order column shows the invoice's order; with one, its lines
// need not repeat it.
const purchaseOrderShownOnRow = (row: PurchaseInvoiceListItem) =>
  row.purchaseOrderReadableIds?.length === 1
    ? (row.purchaseOrderReadableIds[0] ?? null)
    : null;

const PurchaseInvoicesTable = memo(
  ({ data, count, infinite }: PurchaseInvoicesTableProps) => {
    const { t } = useLingui();
    const permissions = usePermissions();
    const navigate = useNavigate();
    const currencyFormatter = useCurrencyFormatter();
    const baseCurrency = useBaseCurrency();

    const [selectedPurchaseInvoice, setSelectedPurchaseInvoice] =
      useState<PurchaseInvoiceListItem | null>(null);
    const closePurchaseInvoiceModal = useDisclosure();

    const [people] = usePeople();
    const [suppliers] = useSuppliers();
    const supplierNames = useMemo(
      () => new Map(suppliers.map((supplier) => [supplier.id, supplier.name])),
      [suppliers]
    );
    const customColumns =
      useCustomColumns<PurchaseInvoiceListItem>("purchaseInvoice");

    const hasMultiplePurchaseOrders = data.some(
      (row) => (row.purchaseOrderIds?.length ?? 0) > 1
    );

    const columns = useMemo<ColumnDef<PurchaseInvoiceListItem>[]>(() => {
      const defaultColumns: ColumnDef<PurchaseInvoiceListItem>[] = [
        {
          accessorKey: "invoiceId",
          header: t`Invoice Number`,
          cell: ({ row }) => (
            <HStack>
              <ItemThumbnail
                size="sm"
                thumbnailPath={row.original.thumbnailPath}
                // @ts-expect-error
                type={row.original.itemType}
              />
              <Hyperlink to={path.to.purchaseInvoiceDetails(row.original.id!)}>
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
          id: "supplierId",
          header: t`Supplier`,
          cell: ({ row }) => (
            <SupplierAvatar supplierId={row.original.supplierId} />
          ),
          meta: {
            mobile: "P3",
            exportValue: (row) =>
              supplierNames.get(row.supplierId ?? "") ?? row.supplierId,
            filter: {
              type: "static",
              options: suppliers?.map((supplier) => ({
                value: supplier.id,
                label: supplier.name
              }))
            },
            icon: <LuContainer />
          }
        },
        {
          id: "invoiceSupplierId",
          header: t`Invoice Supplier`,
          cell: ({ row }) => (
            <SupplierAvatar supplierId={row.original.invoiceSupplierId} />
          ),
          meta: {
            exportValue: (row) =>
              supplierNames.get(row.invoiceSupplierId ?? "") ??
              row.invoiceSupplierId,
            filter: {
              type: "static",
              options: suppliers?.map((supplier) => ({
                value: supplier.id,
                label: supplier.name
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
          accessorKey: "supplierReference",
          header: t`Supplier Ref.`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuQrCode />
          }
        },
        {
          accessorKey: "purchaseOrderReadableIds",
          header: hasMultiplePurchaseOrders
            ? t`Purchase Orders`
            : t`Purchase Order`,
          cell: ({ row }) => {
            const ids = row.original.purchaseOrderIds ?? [];
            const readableIds = row.original.purchaseOrderReadableIds ?? [];
            return (
              <HStack spacing={0} className="gap-2">
                {ids.map((id, index) => (
                  <Hyperlink key={id} to={path.to.purchaseOrder(id)}>
                    {readableIds[index]}
                  </Hyperlink>
                ))}
              </HStack>
            );
          },
          enableSorting: false,
          meta: {
            exportValue: (row) =>
              (row.purchaseOrderReadableIds ?? []).join(", "),
            icon: <LuLayoutList />
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: (item) => {
            const status =
              item.getValue<(typeof purchaseInvoiceStatusType)[number]>();
            return <PurchaseInvoicingStatus status={status} />;
          },
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: purchaseInvoiceStatusType.map((status) => ({
                value: status,
                label: <PurchaseInvoicingStatus status={status} />
              }))
            },
            pluralHeader: t`Statuses`,
            icon: <LuStar />
          }
        },
        {
          accessorKey: "orderTotal",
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
    }, [
      currencyFormatter,
      customColumns,
      hasMultiplePurchaseOrders,
      people,
      supplierNames,
      suppliers,
      t,
      baseCurrency
    ]);

    const renderContextMenu = useMemo(() => {
      return (row: PurchaseInvoiceListItem) => (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            disabled={
              !permissions.has(Permissions.Invoicing.PurchaseInvoices.View)
            }
            onClick={() => navigate(path.to.purchaseInvoice(row.id!))}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            disabled={
              row.status !== "Draft" ||
              !permissions.has(Permissions.Invoicing.PurchaseInvoices.Full)
            }
            destructive
            onClick={() => {
              setSelectedPurchaseInvoice(row);
              closePurchaseInvoiceModal.onOpen();
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete</Trans>
          </MenuItem>
        </>
      );
    }, [closePurchaseInvoiceModal, navigate, permissions]);

    const lineItemRows = useLineItemRows<PurchaseInvoiceListItem>(
      "purchase-invoices",
      purchaseOrderShownOnRow
    );

    return (
      <>
        <Table<PurchaseInvoiceListItem>
          getRowLabel={(row) => row.invoiceId ?? undefined}
          count={count}
          columns={columns}
          data={data}
          {...lineItemRows}
          infinite={infinite}
          serverExport={{
            csv: `${path.to.invoicingPurchasing}.csv`,
            xlsx: `${path.to.invoicingPurchasing}.xlsx`
          }}
          withCsvExport={false}
          defaultColumnPinning={{
            left: ["invoiceId"]
          }}
          defaultColumnVisibility={{
            invoiceSupplierId: false,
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
            permissions.has(Permissions.Invoicing.PurchaseInvoices.Create) && (
              <New
                label={t`Purchase Invoice`}
                to={path.to.newPurchaseInvoice}
              />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Purchase Invoices`}
          table="purchaseInvoice"
          withSavedView
        />

        {selectedPurchaseInvoice && selectedPurchaseInvoice.id && (
          <ConfirmDelete
            action={path.to.deletePurchaseInvoice(selectedPurchaseInvoice.id)}
            isOpen={closePurchaseInvoiceModal.isOpen}
            name={selectedPurchaseInvoice.invoiceId!}
            text={t`Are you sure you want to permanently delete ${selectedPurchaseInvoice.invoiceId!}?`}
            onCancel={() => {
              closePurchaseInvoiceModal.onClose();
            }}
            onSubmit={() => {
              closePurchaseInvoiceModal.onClose();
            }}
          />
        )}
      </>
    );
  }
);

PurchaseInvoicesTable.displayName = "PurchaseInvoicesTable";

export default PurchaseInvoicesTable;
