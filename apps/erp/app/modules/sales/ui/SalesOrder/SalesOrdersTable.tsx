// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Checkbox,
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure
} from "@carbon/react";
import {
  getLocalTimeZone,
  isSameDay,
  parseDate,
  today
} from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import type { ReactNode } from "react";
import { memo, useMemo, useState } from "react";
import {
  LuBookMarked,
  LuCalendar,
  LuCheck,
  LuCreditCard,
  LuDollarSign,
  LuEllipsisVertical,
  LuFactory,
  LuLoader,
  LuMapPin,
  LuPencil,
  LuQrCode,
  LuSquareUser,
  LuStar,
  LuTrash,
  LuTriangleAlert,
  LuTruck,
  LuUser
} from "react-icons/lu";
import { Link } from "react-router";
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
import { useLocations } from "~/components/Form/Location";
import { usePaymentTerm } from "~/components/Form/PaymentTerm";
import { useShippingMethod } from "~/components/Form/ShippingMethod";
import { useLineItemRows } from "~/components/LineItemRows";
import { ConfirmDelete } from "~/components/Modals";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import { useCurrencyFormatter, usePermissions, useBaseCurrency } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { jobStatus } from "~/modules/production/production.models";
import JobStatus from "~/modules/production/ui/Jobs/JobStatus";
import { salesOrderStatusType } from "~/modules/sales/sales.models";
import type { SalesOrderJob, SalesOrderListItem } from "~/modules/sales/types";
import { useCustomers, usePeople } from "~/stores";
import { path } from "~/utils/path";
import SalesStatus from "./SalesStatus";
import { useSalesOrder } from "./useSalesOrder";

type SalesOrdersTableProps = {
  data: SalesOrderListItem[];
  count: number;
  infinite: InfiniteOptions;
};

const IconWithTooltip = ({
  icon,
  tooltip
}: {
  icon: ReactNode;
  tooltip?: string;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <span className="inline-flex">{icon}</span>
    </TooltipTrigger>
    {tooltip ? (
      <TooltipContent>
        <p>{tooltip}</p>
      </TooltipContent>
    ) : null}
  </Tooltip>
);

const SalesOrdersTable = memo((props: SalesOrdersTableProps) => {
  const { data, count, infinite } = props;
  const { t } = useLingui();
  const permissions = usePermissions();
  const currencyFormatter = useCurrencyFormatter();
  const baseCurrency = useBaseCurrency();

  const [selectedSalesOrder, setSelectedSalesOrder] =
    useState<SalesOrderListItem | null>(null);

  const deleteSalesOrderModal = useDisclosure();

  const [people] = usePeople();
  const [customers] = useCustomers();
  const shippingMethods = useShippingMethod();
  const paymentTerms = usePaymentTerm();
  const locations = useLocations();
  const todaysDate = useMemo(() => today(getLocalTimeZone()), []);

  const { edit } = useSalesOrder();

  const customColumns = useCustomColumns<SalesOrderListItem>("salesOrder");

  const columns = useMemo<ColumnDef<SalesOrderListItem>[]>(() => {
    const defaultColumns: ColumnDef<SalesOrderListItem>[] = [
      {
        accessorKey: "salesOrderId",
        header: t`Sales Order Number`,
        cell: ({ row }) => (
          <HStack>
            <ItemThumbnail
              size="md"
              thumbnailPath={row.original.thumbnailPath}
              // @ts-expect-error
              type={row.original.itemType}
            />
            <Hyperlink to={path.to.salesOrderDetails(row.original.id!)}>
              {row.original.salesOrderId}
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
        cell: ({ row }) => {
          return <CustomerAvatar customerId={row.original.customerId} />;
        },
        meta: {
          mobile: "P3",
          filter: {
            type: "static",
            options: customers?.map((customer) => ({
              value: customer.id,
              label: customer.name
            }))
          },
          icon: <LuSquareUser />
        }
      },
      {
        accessorKey: "displayStatus",
        header: t`Status`,
        cell: ({ row }) => <SalesStatus status={row.original.displayStatus} />,
        meta: {
          mobile: "P2",
          filter: {
            type: "static",
            options: salesOrderStatusType.map((status) => ({
              value: status,
              label: <SalesStatus status={status} />
            }))
          },
          pluralHeader: t`Statuses`,
          icon: <LuStar />
        }
      },
      {
        id: "jobs",
        header: t`Jobs`,
        cell: ({ row }) => {
          const jobs = (row.original.jobs ?? []) as SalesOrderJob[];
          const lines =
            (row.original.lines as {
              id: string;
              saleQuantity: number;
              methodType:
                | "Purchase to Order"
                | "Make to Order"
                | "Pull from Inventory";
            }[]) ?? [];

          if (
            lines.length === 0 ||
            lines.every((line) => line.methodType !== "Make to Order")
          ) {
            return null;
          }

          const everyMadeLineHasSufficientJobs = lines.every((line) => {
            if (line.methodType !== "Make to Order") return true;
            const relevantJobs =
              jobs.filter?.((job) => job.salesOrderLineId === line.id) ?? [];
            const totalJobQuantity = relevantJobs.reduce(
              (acc, job) => acc + job.quantity,
              0
            );

            return totalJobQuantity >= line.saleQuantity;
          });

          const everyMadeLineIsCompleted = lines.every((line) => {
            if (line.methodType !== "Make to Order") return true;
            const relevantJobs =
              jobs.filter?.((job) => job.salesOrderLineId === line.id) ?? [];
            const totalJobQuantity = relevantJobs.reduce(
              (acc, job) => acc + job.quantityComplete,
              0
            );
            return totalJobQuantity >= line.saleQuantity;
          });

          const statusIcon = everyMadeLineIsCompleted ? (
            <IconWithTooltip
              icon={<LuCheck className="w-3 h-3 mr-2 text-emerald-500" />}
            />
          ) : everyMadeLineHasSufficientJobs ? (
            <IconWithTooltip
              icon={<LuLoader className="w-3 h-3 mr-2 text-orange-500" />}
            />
          ) : (
            <IconWithTooltip
              icon={<LuTriangleAlert className="w-3 h-3 mr-2 text-red-500" />}
            />
          );

          const jobsStatusLabel = everyMadeLineIsCompleted
            ? t`complete`
            : everyMadeLineHasSufficientJobs
              ? t`in progress`
              : t`not enough jobs to cover quantity`;

          const orderId = row.original.salesOrderId;
          const jobCount = jobs.length;
          const firstJob = jobs[0];

          const jobList = (
            <div className="flex flex-col w-full gap-4 text-sm">
              {(
                jobs as {
                  id: string;
                  jobId: string;
                  dueDate?: string;
                  status: (typeof jobStatus)[number];
                }[]
              ).map((job) => (
                <div
                  key={job.id}
                  className="flex items-center justify-between gap-2"
                >
                  <Hyperlink
                    to={path.to.jobDetails(job.id)}
                    className="flex items-center justify-start gap-1"
                  >
                    {job.jobId}
                  </Hyperlink>
                  <div className="flex items-center justify-end gap-1 flex-wrap">
                    <JobStatus status={job.status} />
                    {[
                      "Draft",
                      "Planned",
                      "In Progress",
                      "Ready",
                      "Paused"
                    ].includes(job.status ?? "") && (
                      <>
                        {job.dueDate &&
                          isSameDay(parseDate(job.dueDate), todaysDate) && (
                            <JobStatus status="Due Today" />
                          )}
                        {job.dueDate && parseDate(job.dueDate) < todaysDate && (
                          <JobStatus status="Overdue" />
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          );

          return (
            <div
              className={cn(
                "flex flex-row items-center justify-center gap-2",
                !everyMadeLineHasSufficientJobs && jobs.length === 0
                  ? "justify-center"
                  : "justify-start"
              )}
            >
              {!everyMadeLineHasSufficientJobs && jobs.length === 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <LuTriangleAlert className="w-3 h-3 mr-2 text-red-500" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    <p>
                      <Trans>Not enough jobs to cover quantity</Trans>
                    </p>
                  </TooltipContent>
                </Tooltip>
              )}
              {jobCount === 1 && firstJob && (
                <HoverCard>
                  <HoverCardTrigger asChild>
                    <Link
                      to={path.to.jobDetails(firstJob.id)}
                      aria-label={t`Job ${firstJob.jobId} for ${orderId}, ${jobsStatusLabel}`}
                      className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Badge variant="secondary" className="cursor-pointer">
                        {statusIcon}
                        {jobs.length} <Trans>Job</Trans>
                        <LuEllipsisVertical className="w-3 h-3 ml-2" />
                      </Badge>
                    </Link>
                  </HoverCardTrigger>
                  <HoverCardContent className="w-[400px]">
                    {jobList}
                  </HoverCardContent>
                </HoverCard>
              )}
              {jobCount > 1 && (
                <Popover>
                  <PopoverTrigger
                    // "Jobs for X: 3" needs no plural agreement, so no plural() here: with
                    // variables inside its branches it is left to run at render and throws.
                    aria-label={t`Jobs for ${orderId}: ${jobCount}, ${jobsStatusLabel}`}
                    className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Badge variant="secondary" className="cursor-pointer">
                      {statusIcon}
                      {jobs.length} <Trans>Jobs</Trans>
                      <LuEllipsisVertical className="w-3 h-3 ml-2" />
                    </Badge>
                  </PopoverTrigger>
                  <PopoverContent
                    className="w-[400px]"
                    aria-label={t`Jobs for ${orderId}`}
                  >
                    {jobList}
                  </PopoverContent>
                </Popover>
              )}
            </div>
          );
        },
        meta: {
          icon: <LuFactory />,
          exportValue: (row) => {
            const jobs = (row.jobs ?? []) as SalesOrderJob[];
            return jobs.map((job) => job.jobId).join(", ");
          }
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
        accessorKey: "orderDate",
        header: t`Order Date`,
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
        accessorKey: "orderTotal",
        header: t`Order Total`,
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
        accessorKey: "receiptPromisedDate",
        header: t`Promised Date`,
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
        accessorKey: "shippingMethodId",
        header: t`Shipping Method`,
        cell: (item) => (
          <Enumerable
            value={
              shippingMethods.find((sm) => sm.value === item.getValue<string>())
                ?.label ?? null
            }
          />
        ),
        meta: {
          icon: <LuTruck />
        }
      },
      {
        accessorKey: "locationId",
        header: t`Location`,
        cell: ({ row }) => (
          <Enumerable
            value={
              locations.find((l) => l.value === row.original.locationId)
                ?.label ?? null
            }
          />
        ),
        meta: {
          icon: <LuMapPin />,
          filter: {
            type: "static",
            options: locations.map((l) => ({
              value: l.value,
              label: <Enumerable value={l.label} />
            }))
          }
        }
      },
      {
        accessorKey: "paymentTermId",
        header: t`Payment Terms`,
        cell: (item) => (
          <Enumerable
            value={
              paymentTerms.find((pt) => pt.value === item.getValue<string>())
                ?.label ?? null
            }
          />
        ),
        meta: {
          icon: <LuCreditCard />
        }
      },
      {
        accessorKey: "dropShipment",
        header: t`Drop Shipment`,
        cell: (item) => (
          <Checkbox
            aria-label={t`Drop Shipment`}
            isChecked={item.getValue<boolean>()}
          />
        ),
        meta: {
          filter: {
            type: "static",
            options: [
              {
                value: "true",
                label: t`Yes`
              },
              {
                value: "false",
                label: t`No`
              }
            ]
          },
          pluralHeader: t`Drop Shipment Statuses`,
          icon: <LuTruck />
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
    customers,
    people,
    locations,
    customColumns,
    todaysDate,
    currencyFormatter,
    shippingMethods,
    paymentTerms,
    t,
    baseCurrency
  ]);

  const renderContextMenu = useMemo(() => {
    return (row: SalesOrderListItem) => (
      <>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.edit}
          disabled={!permissions.has(Permissions.Sales.SalesOrders.View)}
          onClick={() => edit(row)}
        >
          <MenuIcon icon={<LuPencil />} />
          <Trans>Edit</Trans>
        </MenuItem>

        {/*<MenuItem
            disabled={
              !["To Recieve", "To Receive and Invoice"].includes(
                row.status ?? ""
              ) || !permissions.has({ "inventory.receipts": "Edit" })
            }
            onClick={() => {
              receive(row);
            }}
          >
            <MenuIcon icon={<MdCallReceived />} />
            Receive
          </MenuItem>*/}
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.delete}
          disabled={!permissions.has(Permissions.Sales.SalesOrders.Full)}
          destructive
          onClick={() => {
            setSelectedSalesOrder(row);
            deleteSalesOrderModal.onOpen();
          }}
        >
          <MenuIcon icon={<LuTrash />} />
          <Trans>Delete</Trans>
        </MenuItem>
      </>
    );
  }, [deleteSalesOrderModal, edit, permissions /*receive*/]);

  const lineItemRows = useLineItemRows<SalesOrderListItem>("sales-orders");

  return (
    <>
      <Table<SalesOrderListItem>
        getRowLabel={(row) => row.salesOrderId ?? undefined}
        count={count}
        columns={columns}
        data={data}
        {...lineItemRows}
        infinite={infinite}
        defaultColumnPinning={{
          left: ["salesOrderId"]
        }}
        defaultColumnVisibility={{
          receiptPromisedDate: false,
          dropShipment: false,
          createdBy: false,
          createdAt: false,
          updatedBy: false,
          updatedAt: false
        }}
        primaryAction={
          permissions.has(Permissions.Sales.SalesOrders.Create) && (
            <New label={t`Sales Order`} to={path.to.newSalesOrder} />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Sales Orders`}
        table="salesOrder"
        withSavedView
      />

      {selectedSalesOrder && selectedSalesOrder.id && (
        <ConfirmDelete
          action={path.to.deleteSalesOrder(selectedSalesOrder.id)}
          isOpen={deleteSalesOrderModal.isOpen}
          name={selectedSalesOrder.salesOrderId!}
          text={t`Are you sure you want to delete ${selectedSalesOrder.salesOrderId!}? This cannot be undone.`}
          onCancel={() => {
            deleteSalesOrderModal.onClose();
          }}
          onSubmit={() => {
            deleteSalesOrderModal.onClose();
          }}
        />
      )}
    </>
  );
});
SalesOrdersTable.displayName = "SalesOrdersTable";

export default SalesOrdersTable;
