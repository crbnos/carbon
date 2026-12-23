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
  LuMap,
  LuStar,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { DateTime, EmployeeAvatar, Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useLineItemRows } from "~/components/LineItemRows";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { purchasingRfqStatusType } from "~/modules/purchasing/purchasing.models";
import type { PurchasingRFQ } from "~/modules/purchasing/types";
import { usePeople, useSuppliers } from "~/stores";
import { path } from "~/utils/path";
import { PurchasingRFQStatus } from ".";

type PurchasingRFQsTableProps = {
  data: PurchasingRFQ[];
  count: number;
  infinite: InfiniteOptions;
};

const PurchasingRFQsTable = memo(
  ({ data, count, infinite }: PurchasingRFQsTableProps) => {
    const { t } = useLingui();
    const permissions = usePermissions();
    const navigate = useNavigate();
    const [suppliers] = useSuppliers();

    const [selectedPurchasingRFQ, setSelectedPurchasingRFQ] =
      useState<PurchasingRFQ | null>(null);
    const deletePurchasingRFQModal = useDisclosure();

    // const [suppliers] = useSuppliers();
    const [people] = usePeople();

    const customColumns = useCustomColumns<PurchasingRFQ>("purchasingRfq");
    const columns = useMemo<ColumnDef<PurchasingRFQ>[]>(() => {
      const defaultColumns: ColumnDef<PurchasingRFQ>[] = [
        {
          accessorKey: "rfqId",
          header: t`RFQ Number`,
          cell: ({ row }) => (
            <HStack>
              <Hyperlink to={path.to.purchasingRfqDetails(row.original.id!)}>
                {row.original.rfqId}
              </Hyperlink>
            </HStack>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },
        {
          accessorKey: "supplierIds",
          header: t`Suppliers`,
          cell: ({ row }) => {
            return (
              <div className="flex items-center gap-1">
                {row.original.supplierIds
                  ?.slice(0, 2)
                  .map((supplierId, index) => (
                    <span key={index} className="text-sm">
                      {suppliers.find((s) => s.id === supplierId)?.name ?? ""}
                      {index <
                        Math.min(row.original.supplierIds?.length ?? 0, 2) -
                          1 && ","}
                    </span>
                  ))}
                {(row.original.supplierIds?.length ?? 0) > 2 && (
                  <span className="text-sm text-muted-foreground">
                    +{(row.original.supplierIds?.length ?? 0) - 2}
                  </span>
                )}
              </div>
            );
          },
          meta: {
            mobile: "P3",
            icon: <LuContainer />,
            filter: {
              type: "static",
              options: suppliers.map((supplier) => ({
                value: supplier.id,
                label: <Enumerable value={supplier.name} />
              })),
              isArray: true
            }
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: (item) => {
            const status =
              item.getValue<(typeof purchasingRfqStatusType)[number]>();
            return <PurchasingRFQStatus status={status} />;
          },
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: purchasingRfqStatusType.map((status) => ({
                value: status,
                label: <PurchasingRFQStatus status={status} />
              }))
            },
            pluralHeader: t`Statuses`,
            icon: <LuStar />
          }
        },
        {
          accessorKey: "rfqDate",
          header: t`RFQ Date`,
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
          accessorKey: "locationName",
          header: t`Location`,
          cell: (item) => <Enumerable value={item.getValue<string>()} />,
          meta: {
            filter: {
              type: "fetcher",
              endpoint: path.to.api.locations,
              transform: (data: { id: string; name: string }[] | null) =>
                data?.map(({ name }) => ({
                  value: name,
                  label: <Enumerable value={name} />
                })) ?? []
            },
            icon: <LuMap />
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
    }, [people, customColumns, suppliers.find, suppliers.map, t]);

    const renderContextMenu = useMemo(() => {
      return (row: PurchasingRFQ) => (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => navigate(path.to.purchasingRfqDetails(row.id!))}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Purchasing.Rfqs.Full)}
            onClick={() => {
              setSelectedPurchasingRFQ(row);
              deletePurchasingRFQModal.onOpen();
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete</Trans>
          </MenuItem>
        </>
      );
    }, [deletePurchasingRFQModal, navigate, permissions]);

    const lineItemRows = useLineItemRows<PurchasingRFQ>("purchasing-rfqs");

    return (
      <>
        <Table<PurchasingRFQ>
          count={count}
          columns={columns}
          data={data}
          {...lineItemRows}
          infinite={infinite}
          defaultColumnPinning={{
            left: ["rfqId"]
          }}
          defaultColumnVisibility={{
            createdAt: false,
            updatedAt: false,
            updatedBy: false
          }}
          primaryAction={
            permissions.has(Permissions.Purchasing.Rfqs.Create) && (
              <New label={t`RFQ`} to={path.to.newPurchasingRFQ} />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`RFQs`}
          table="purchasingRfq"
          withSavedView
        />
        {selectedPurchasingRFQ && selectedPurchasingRFQ.id && (
          <ConfirmDelete
            action={path.to.deletePurchasingRfq(selectedPurchasingRFQ.id)}
            isOpen={deletePurchasingRFQModal.isOpen}
            name={selectedPurchasingRFQ.rfqId!}
            text={`Are you sure you want to delete ${selectedPurchasingRFQ.rfqId!}? This cannot be undone.`}
            onCancel={() => {
              deletePurchasingRFQModal.onClose();
            }}
            onSubmit={() => {
              deletePurchasingRFQModal.onClose();
            }}
          />
        )}
      </>
    );
  }
);

PurchasingRFQsTable.displayName = "PurchasingRFQsTable";

export default PurchasingRFQsTable;
