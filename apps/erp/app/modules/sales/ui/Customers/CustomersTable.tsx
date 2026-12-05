// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Badge,
  Button,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  toast,
  useDisclosure
} from "@carbon/react";
import { asColor } from "@carbon/utils/color";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import {
  LuBookMarked,
  LuCalendar,
  LuEuro,
  LuGlobe,
  LuHash,
  LuPencil,
  LuPhone,
  LuPrinter,
  LuShapes,
  LuStar,
  LuTag,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import {
  CustomerAvatar,
  DateTime,
  EmployeeAvatar,
  Hyperlink,
  New,
  Table
} from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useCustomerTypes } from "~/components/Form/CustomerType";
import { useTaxCodes } from "~/components/Form/TaxCode";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { useCompanySettings, usePermissions } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { action } from "~/routes/x+/customer+/update";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import type { CustomerListItem, CustomerStatus } from "../../types";

type CustomersTableProps = {
  data: CustomerListItem[];
  count: number;
  infinite: InfiniteOptions;
  customerStatuses: CustomerStatus[];
  tags: { name: string }[];
};

const CustomersTable = memo(
  ({ data, count, infinite, customerStatuses, tags }: CustomersTableProps) => {
    const { t } = useLingui();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const [people] = usePeople();
    const deleteModal = useDisclosure();
    const [selectedCustomer, setSelectedCustomer] =
      useState<CustomerListItem | null>(null);

    const customerTypes = useCustomerTypes();
    const companySettings = useCompanySettings();
    const showCustomerReadableId =
      companySettings?.showCustomerReadableId ?? false;

    const customColumns = useCustomColumns<CustomerListItem>("customer");
    const columns = useMemo<ColumnDef<CustomerListItem>[]>(() => {
      const idColumn: ColumnDef<CustomerListItem> = {
        accessorKey: "readableId",
        header: t`ID`,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.original.readableId ?? ""}
          </span>
        ),
        meta: {
          icon: <LuHash />
        }
      };
      const defaultColumns: ColumnDef<CustomerListItem>[] = [
        ...(showCustomerReadableId ? [idColumn] : []),
        {
          accessorKey: "name",
          header: t`Name`,
          cell: ({ row }) => (
            <div className="max-w-[320px] truncate">
              <Hyperlink to={path.to.customerDetails(row.original.id!)}>
                <CustomerAvatar customerId={row.original.id!} />
              </Hyperlink>
            </div>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: (item) => (
            <Enumerable
              value={item.getValue<string>()}
              color={asColor(
                customerStatuses?.find(
                  (status) => status.name === item.getValue<string>()
                )?.color
              )}
            />
          ),
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: customerStatuses?.map((status) => ({
                value: status.name,
                label: (
                  <Enumerable
                    value={status.name ?? ""}
                    color={asColor(status.color)}
                  />
                )
              }))
            },
            pluralHeader: t`Statuses`,
            icon: <LuStar />
          }
        },
        {
          accessorKey: "customerTypeId",
          header: t`Type`,
          cell: (item) => {
            if (!item.getValue<string>()) return null;
            const customerType = customerTypes?.find(
              (type) => type.value === item.getValue<string>()
            )?.label;
            return <Enumerable value={customerType ?? ""} />;
          },
          meta: {
            mobile: "P2",
            icon: <LuShapes />,
            filter: {
              type: "static",
              options: customerTypes?.map((type) => ({
                value: type.value,
                label: <Enumerable value={type.label} />
              }))
            }
          }
        },
        {
          id: "accountManagerId",
          header: t`Account Manager`,
          cell: ({ row }) => (
            <EmployeeAvatar employeeId={row.original.accountManagerId} />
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
          accessorKey: "tags",
          header: t`Tags`,
          cell: ({ row }) => (
            <HStack spacing={0} className="gap-1">
              {row.original.tags?.map((tag) => (
                <Badge key={tag} variant="secondary">
                  {tag}
                </Badge>
              ))}
            </HStack>
          ),
          meta: {
            filter: {
              type: "static",
              options: tags?.map((tag) => ({
                value: tag.name,
                label: <Badge variant="secondary">{tag.name}</Badge>
              })),
              isArray: true
            },
            icon: <LuTag />
          }
        },
        {
          accessorKey: "currencyCode",
          header: t`Currency`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuEuro />
          }
        },
        {
          accessorKey: "phone",
          header: t`Phone`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuPhone />
          }
        },
        {
          accessorKey: "fax",
          header: t`Fax`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuPrinter />
          }
        },
        {
          accessorKey: "website",
          header: t`Website`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuGlobe />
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
      customerStatuses,
      customerTypes,
      people,
      customColumns,
      tags,
      t,
      showCustomerReadableId
    ]);

    const taxCodes = useTaxCodes();
    const fetcher = useAction<typeof action>({
      onError: (data) => {
        if (data?.error) {
          toast.error(data.error.message);
        }
      }
    });
    const { submit } = fetcher;
    const onBulkUpdate = useCallback(
      (selectedRows: typeof data, field: "taxCodeId", value: string) => {
        const formData = new FormData();
        selectedRows.forEach((row) => {
          if (row.id) formData.append("ids", row.id);
        });
        formData.append("field", field);
        formData.append("value", value);
        submit(formData, {
          method: "post",
          action: path.to.bulkUpdateCustomers
        });
      },
      [submit]
    );

    const renderActions = useCallback(
      (selectedRows: typeof data) => {
        return (
          <DropdownMenuContent align="end" className="min-w-[200px]">
            <DropdownMenuLabel>
              <Trans>Update</Trans>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Trans>Assign Tax Code</Trans>
                </DropdownMenuSubTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuSubContent>
                    {taxCodes.map((taxCode) => (
                      <DropdownMenuItem
                        key={taxCode.value}
                        onClick={() =>
                          onBulkUpdate(selectedRows, "taxCodeId", taxCode.value)
                        }
                      >
                        {taxCode.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              </DropdownMenuSub>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        );
      },
      [onBulkUpdate, taxCodes]
    );

    const renderContextMenu = useMemo(
      () => (row: CustomerListItem) => (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => navigate(path.to.customer(row.id!))}
          >
            <MenuIcon icon={<LuPencil />} />
            <Trans>Edit</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has({ "sales.customers": "Full" })}
            onClick={() => {
              setSelectedCustomer(row);
              deleteModal.onOpen();
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Customer</Trans>
          </MenuItem>
        </>
      ),
      [navigate, deleteModal, permissions]
    );

    return (
      <>
        <Table<CustomerListItem>
          getRowLabel={(row) => row.name ?? undefined}
          count={count}
          infinite={infinite}
          columns={columns}
          data={data}
          defaultColumnPinning={{
            left: ["name"]
          }}
          defaultColumnVisibility={{
            currencyCode: false,
            phone: false,
            fax: false,
            website: false,
            createdBy: false,
            createdAt: false,
            updatedBy: false,
            updatedAt: false
          }}
          importCSV={[
            {
              table: "customer",
              label: t`Customers`
            },
            {
              table: "customerContact",
              label: t`Contacts`
            },
            {
              table: "customerLocation",
              label: t`Customer Locations`
            },
            {
              table: "customerPartToItem",
              label: t`Customer Part Numbers`
            }
          ]}
          primaryAction={
            permissions.has({ "sales.customers": "Create" }) && (
              <div className="flex items-center gap-2">
                <Button
                  className="hidden md:inline-flex"
                  variant="secondary"
                  leftIcon={<LuShapes />}
                  asChild
                >
                  <Link to={path.to.customerTypes}>
                    <Trans>Customer Types</Trans>
                  </Link>
                </Button>
                <New label={t`Customer`} to={path.to.newCustomer} />
              </div>
            )
          }
          renderActions={renderActions}
          renderContextMenu={renderContextMenu}
          table="customer"
          title={t`Customers`}
          withSavedView
          withSelectableRows
        />
        {selectedCustomer && selectedCustomer.id && (
          <ConfirmDelete
            action={path.to.deleteCustomer(selectedCustomer.id)}
            isOpen={deleteModal.isOpen}
            name={selectedCustomer.name!}
            text={t`Are you sure you want to delete ${selectedCustomer.name!}? This cannot be undone.`}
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
  }
);

CustomersTable.displayName = "CustomerTable";

export default CustomersTable;
