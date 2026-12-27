// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import {
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import {
  LuCalendar,
  LuCircleDot,
  LuCoins,
  LuEye,
  LuHash,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import {
  CustomerAvatar,
  DateTime,
  Hyperlink,
  New,
  SupplierAvatar,
  Table
} from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { ConfirmDelete } from "~/components/Modals";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import { useBaseCurrency, useCurrencyFormatter, usePermissions } from "~/hooks";
import {
  paymentStatus,
  paymentType
} from "~/modules/invoicing/invoicing.models";
import { useCustomers, useSuppliers } from "~/stores";
import { path } from "~/utils/path";
import PaymentStatus from "./PaymentStatus";

type PaymentRow = Database["public"]["Tables"]["payment"]["Row"];

type PaymentsTableProps = {
  data: PaymentRow[];
  count: number;
  infinite: InfiniteOptions;
};

const PaymentsTable = memo((props: PaymentsTableProps) => {
  const { data, count, infinite } = props;
  const { t } = useLingui();
  const permissions = usePermissions();
  const navigate = useNavigate();
  const baseCurrency = useBaseCurrency();
  const baseFormatter = useCurrencyFormatter({ currency: baseCurrency });
  const [customers] = useCustomers();
  const [suppliers] = useSuppliers();
  const deleteModal = useDisclosure();
  const [selectedPayment, setSelectedPayment] = useState<PaymentRow | null>(
    null
  );

  const renderContextMenu = useCallback(
    (row: PaymentRow) => (
      <>
        <MenuItem
          shortcut={
            row.status === "Draft"
              ? MENU_ITEM_SHORTCUTS.edit
              : MENU_ITEM_SHORTCUTS.view
          }
          onClick={() => navigate(path.to.payment(row.id))}
        >
          <MenuIcon icon={row.status === "Draft" ? <EditIcon /> : <LuEye />} />
          {row.status === "Draft" ? (
            <Trans>Edit Payment</Trans>
          ) : (
            <Trans>View Payment</Trans>
          )}
        </MenuItem>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.delete}
          destructive
          disabled={
            row.status !== "Draft" ||
            !permissions.has(Permissions.Invoicing.Payments.Full)
          }
          onClick={() => {
            setSelectedPayment(row);
            deleteModal.onOpen();
          }}
        >
          <MenuIcon icon={<LuTrash />} />
          <Trans>Delete Payment</Trans>
        </MenuItem>
      </>
    ),
    [navigate, permissions, deleteModal]
  );

  const columns = useMemo<ColumnDef<PaymentRow>[]>(
    () => [
      {
        accessorKey: "paymentId",
        header: t`Payment ID`,
        cell: ({ row }) => (
          <Hyperlink to={path.to.payment(row.original.id)}>
            {row.original.paymentId}
          </Hyperlink>
        ),
        meta: { icon: <LuHash />, mobile: "P1" }
      },
      {
        accessorKey: "paymentType",
        header: t`Type`,
        cell: ({ row }) => <Enumerable value={row.original.paymentType} />,
        meta: {
          mobile: "P2",
          icon: <LuCircleDot />,
          filter: {
            type: "static",
            options: paymentType.map((type) => ({
              value: type,
              label: <Enumerable value={type} />
            }))
          },
          pluralHeader: t`Types`
        }
      },
      {
        id: "counterparty",
        header: t`Counterparty`,
        cell: ({ row }) =>
          row.original.customerId ? (
            <CustomerAvatar customerId={row.original.customerId} />
          ) : row.original.supplierId ? (
            <SupplierAvatar supplierId={row.original.supplierId} />
          ) : null,
        meta: {
          mobile: "P3",
          icon: <LuUser />,
          filter: {
            type: "static",
            // Combined customer + supplier options; the loader maps the chosen
            // ids onto customerId OR supplierId.
            options: [
              ...(customers ?? []).map((c) => ({
                value: c.id,
                label: c.name
              })),
              ...(suppliers ?? []).map((s) => ({
                value: s.id,
                label: s.name
              }))
            ]
          },
          pluralHeader: t`Counterparties`
        }
      },
      {
        accessorKey: "paymentDate",
        header: t`Payment Date`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: { filter: { type: "dateRange" }, icon: <LuCalendar /> }
      },
      {
        accessorKey: "totalAmount",
        header: t`Total`,
        // In the payment's own currency; the total converts each row to base,
        // since amounts in different currencies cannot be added.
        cell: ({ row }) => (
          <Money
            value={row.original.totalAmount}
            currency={row.original.currencyCode}
          />
        ),
        meta: {
          mobile: "P2",
          icon: <LuCoins />,
          renderTotal: true,
          totalValue: (row) => toBaseAmount(row.totalAmount, row.exchangeRate),
          totalCurrency: baseCurrency,
          formatter: baseFormatter.format
        }
      },
      {
        accessorKey: "currencyCode",
        header: t`Currency`,
        cell: ({ row }) => <Enumerable value={row.original.currencyCode} />
      },
      {
        accessorKey: "status",
        header: t`Status`,
        cell: ({ row }) => <PaymentStatus status={row.original.status} />,
        meta: {
          mobile: "P2",
          icon: <LuCircleDot />,
          filter: {
            type: "static",
            options: paymentStatus.map((status) => ({
              value: status,
              label: <PaymentStatus status={status} />
            }))
          },
          pluralHeader: t`Statuses`
        }
      },
      {
        accessorKey: "reference",
        header: t`Reference`,
        cell: ({ row }) => row.original.reference ?? null
      }
    ],
    [t, baseCurrency, baseFormatter, customers, suppliers]
  );

  return (
    <>
      <Table<PaymentRow>
        infinite={infinite}
        count={count}
        columns={columns}
        data={data}
        defaultColumnPinning={{ left: ["paymentId"] }}
        defaultColumnVisibility={{
          reference: false
        }}
        primaryAction={
          permissions.has(Permissions.Invoicing.Payments.Create) && (
            <New label={t`Payment`} to={path.to.paymentNew} />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Payments`}
        table="payment"
        withSavedView
      />
      {selectedPayment && (
        <ConfirmDelete
          action={path.to.paymentDelete(selectedPayment.id)}
          isOpen={deleteModal.isOpen}
          name={selectedPayment.paymentId}
          text={t`Are you sure you want to delete ${selectedPayment.paymentId}? This cannot be undone.`}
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

PaymentsTable.displayName = "PaymentsTable";

export default PaymentsTable;
