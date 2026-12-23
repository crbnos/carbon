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
  LuQrCode,
  LuSquareUser,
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
import { useLineItemRows } from "~/components/LineItemRows";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { supplierQuoteStatusType } from "~/modules/purchasing/purchasing.models";
import type { SupplierQuote } from "~/modules/purchasing/types";
import { usePeople, useSuppliers } from "~/stores";
import { path } from "~/utils/path";
import {
  default as QuoteStatus,
  default as SupplierQuoteStatus
} from "./SupplierQuoteStatus";

type SupplierQuotesTableProps = {
  data: SupplierQuote[];
  count: number;
  infinite: InfiniteOptions;
};

const SupplierQuotesTable = memo(
  ({ data, count, infinite }: SupplierQuotesTableProps) => {
    const { t } = useLingui();
    const permissions = usePermissions();
    const navigate = useNavigate();

    const [selectedSupplierQuote, setSelectedSupplierQuote] =
      useState<SupplierQuote | null>(null);
    const deleteSupplierQuoteModal = useDisclosure();

    const [suppliers] = useSuppliers();
    const [people] = usePeople();

    // const optimisticFavorite = useOptimisticFavorite();

    const customColumns = useCustomColumns<SupplierQuote>("quote");
    const columns = useMemo<ColumnDef<SupplierQuote>[]>(() => {
      const employeeOptions = people.map((employee) => ({
        value: employee.id,
        label: employee.name
      }));

      const defaultColumns: ColumnDef<SupplierQuote>[] = [
        {
          accessorKey: "supplierQuoteId",
          header: t`Quote Number`,
          cell: ({ row }) => (
            <HStack>
              <ItemThumbnail
                size="sm"
                thumbnailPath={row.original.thumbnailPath}
                // @ts-expect-error
                type={row.original.itemType}
              />
              <Hyperlink to={path.to.supplierQuoteDetails(row.original.id!)}>
                {row.original.supplierQuoteId}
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
            filter: {
              type: "static",
              options: suppliers?.map((supplier) => ({
                value: supplier.id,
                label: supplier.name
              }))
            },
            icon: <LuSquareUser />
          }
        },

        {
          accessorKey: "status",
          header: t`Status`,
          cell: ({ row }) => (
            <SupplierQuoteStatus status={row.original.status} />
          ),
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: supplierQuoteStatusType.map((status) => ({
                value: status,
                label: <QuoteStatus status={status} />
              }))
            },
            pluralHeader: t`Statuses`,
            icon: <LuStar />
          }
        },
        {
          accessorKey: "supplierReference",
          header: t`Supplier Reference`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuQrCode />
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
              options: employeeOptions
            },
            icon: <LuUser />
          }
        },
        {
          accessorKey: "quotedDate",
          header: t`Quoted Date`,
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
          accessorKey: "expirationDate",
          header: t`Expiration Date`,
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
    }, [suppliers, people, customColumns, t]);

    const renderContextMenu = useMemo(() => {
      return (row: SupplierQuote) => (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => navigate(path.to.supplierQuoteDetails(row.id!))}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={
              !permissions.has(Permissions.Purchasing.SupplierQuotes.Full)
            }
            onClick={() => {
              setSelectedSupplierQuote(row);
              deleteSupplierQuoteModal.onOpen();
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete</Trans>
          </MenuItem>
        </>
      );
    }, [deleteSupplierQuoteModal, navigate, permissions]);

    const lineItemRows = useLineItemRows<SupplierQuote>("supplier-quotes");

    return (
      <>
        <Table<SupplierQuote>
          count={count}
          columns={columns}
          data={data}
          {...lineItemRows}
          infinite={infinite}
          defaultColumnPinning={{
            left: ["supplierQuoteId"]
          }}
          defaultColumnVisibility={{
            createdAt: false,
            createdBy: false,
            updatedAt: false,
            updatedBy: false
          }}
          primaryAction={
            permissions.has(Permissions.Purchasing.SupplierQuotes.Create) && (
              <New label={t`Supplier Quote`} to={path.to.newSupplierQuote} />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Supplier Quotes`}
          table="supplierQuote"
          withSavedView
        />
        {selectedSupplierQuote && selectedSupplierQuote.id && (
          <ConfirmDelete
            action={path.to.deleteSupplierQuote(selectedSupplierQuote.id)}
            isOpen={deleteSupplierQuoteModal.isOpen}
            name={selectedSupplierQuote.supplierQuoteId!}
            text={`Are you sure you want to delete ${selectedSupplierQuote.supplierQuoteId!}? This cannot be undone.`}
            onCancel={() => {
              deleteSupplierQuoteModal.onClose();
            }}
            onSubmit={() => {
              deleteSupplierQuoteModal.onClose();
            }}
          />
        )}
      </>
    );
  }
);

SupplierQuotesTable.displayName = "SupplierQuotesTable";

export default SupplierQuotesTable;
