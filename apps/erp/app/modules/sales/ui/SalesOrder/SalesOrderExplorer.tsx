// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { getSalesOrderLinePartNumber } from "@carbon/documents/utils";
import {
  Button,
  Count,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  MENU_ITEM_SHORTCUTS,
  PrefetchLink,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { formatDate } from "@carbon/utils/date";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import { Suspense, useMemo, useState } from "react";
import {
  LuCalendarClock,
  LuCalendarOff,
  LuCalendarRange,
  LuCalendarX,
  LuChevronDown,
  LuChevronRight,
  LuCirclePlus,
  LuEllipsisVertical,
  LuHammer,
  LuSearch,
  LuSettings2,
  LuTrash,
  LuTruck
} from "react-icons/lu";
import { Await, Link, useParams } from "react-router";
import {
  Empty,
  Hyperlink,
  ItemThumbnail,
  MethodIcon,
  MethodItemTypeIcon
} from "~/components";
import type { DragHandleBindings } from "~/components/LineReorder";
import {
  ReorderableLineList,
  ReorderableRow,
  ReorderEditBar,
  useLineOrderEditMode
} from "~/components/LineReorder";
import { Confirm } from "~/components/Modals";
import { LevelLine } from "~/components/TreeView";
import {
  useOptimisticLocation,
  usePermissions,
  useRealtime,
  useRouteData,
  useUser
} from "~/hooks";
import { useResolved } from "~/hooks/useResolved";
import ShipmentStatus from "~/modules/inventory/ui/Shipments/ShipmentStatus";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { isSalesOrderLocked } from "~/modules/sales/sales.models";
import {
  groupLinesBySchedule,
  schedulableLineTypes
} from "~/modules/sales/sales.utils";
import type {
  Customer,
  SalesOrder,
  SalesOrderLine,
  SalesOrderRelatedItems
} from "~/modules/sales/types";
import { itemType } from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import { EXPLORER_SHORTCUTS } from "~/shortcuts";
import { useItems } from "~/stores/items";
import { usePeople } from "~/stores/people";
import { path } from "~/utils/path";
import DeleteSalesOrderLine from "./DeleteSalesOrderLine";
import type { SalesOrderDeliverySchedule } from "./DeliveryScheduleModal";
import DeliveryScheduleModal, {
  useDeliveryFrequencyLabels
} from "./DeliveryScheduleModal";
import SalesOrderLineForm from "./SalesOrderLineForm";

// Define types for the related items
type RelatedItem = {
  id: string;
  documentReadableId: string;
  documentId?: string;
};

type RelatedItemNode = {
  key: "jobs" | "shipments";
  name: string;
  module: string;
  children: RelatedItem[];
};

function getRelatedItems(
  items: SalesOrderRelatedItems,
  lineId: string
): RelatedItemNode[] {
  return [
    {
      key: "jobs",
      name: "Jobs",
      module: "production",
      children:
        items.jobs
          ?.filter((job) => job.salesOrderLineId === lineId)
          .map((job) => ({
            id: job.id ?? "",
            documentReadableId: job.jobId ?? "",
            documentId: job.id ?? ""
          })) ?? []
    },
    {
      key: "shipments",
      name: "Shipments",
      module: "inventory",
      children: items.shipments
        .filter((shipment) =>
          shipment.shipmentLine.some(
            (line) => line.lineId === lineId && line.shippedQuantity > 0
          )
        )
        .map((shipment) => ({
          id: shipment.id ?? "",
          documentReadableId: shipment.shipmentId ?? "",
          documentId: shipment.id ?? ""
        }))
    }
  ];
}

/** The line the delivery dialog is for, and the schedule it reschedules. */
type ScheduleTarget = { lineId: string; scheduleId: string | null };

export default function SalesOrderExplorer() {
  const { t } = useLingui();
  const { defaults } = useUser();
  const { orderId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");
  const salesOrderData = useRouteData<{
    salesOrder: SalesOrder;
    lines: SalesOrderLine[];
    deliverySchedules: SalesOrderDeliverySchedule[];
    relatedItems: Promise<SalesOrderRelatedItems>;
    customer: Customer;
    resolvedTax: { taxCodeId: string | null; taxPercent: number } | null;
  }>(path.to.salesOrder(orderId));
  const permissions = usePermissions();
  const relatedItems = useResolved<SalesOrderRelatedItems | null>(
    salesOrderData?.relatedItems,
    null,
    orderId
  );
  // Schedules folded away by the user; every schedule starts open.
  const [collapsedSchedules, setCollapsedSchedules] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleSchedule = (scheduleId: string) =>
    setCollapsedSchedules((current) => {
      const next = new Set(current);
      if (next.has(scheduleId)) next.delete(scheduleId);
      else next.add(scheduleId);
      return next;
    });
  // What a delivery row marks: the jobs that build it and the shipments that
  // hold it, by line id.
  const recordsByLineId = useMemo(() => {
    const records = new Map<string, DeliveryRecords>();
    const recordsOf = (lineId: string) => {
      const found = records.get(lineId) ?? { jobs: [], shipments: [] };
      records.set(lineId, found);
      return found;
    };
    for (const job of relatedItems?.jobs ?? []) {
      if (job.salesOrderLineId && job.jobId) {
        recordsOf(job.salesOrderLineId).jobs.push(job.jobId);
      }
    }
    for (const shipment of relatedItems?.shipments ?? []) {
      for (const shipmentLine of shipment.shipmentLine ?? []) {
        if (!shipmentLine.lineId) continue;
        recordsOf(shipmentLine.lineId).shipments.push({
          id: shipment.shipmentId,
          status: shipment.status
        });
      }
    }
    return records;
  }, [relatedItems]);
  const hasJob = (lineId: string) =>
    (recordsByLineId.get(lineId)?.jobs.length ?? 0) > 0;

  const salesOrderLineInitialValues = {
    salesOrderId: orderId,
    salesOrderLineType: "Part" as const,
    saleQuantity: 1,
    unitPrice: 0,
    addOnCost: 0,
    nonTaxableAddOnCost: 0,
    locationId:
      salesOrderData?.salesOrder?.locationId ?? defaults.locationId ?? "",
    taxPercent:
      salesOrderData?.resolvedTax?.taxPercent ??
      salesOrderData?.customer?.taxPercent ??
      0,
    taxCodeId: salesOrderData?.resolvedTax?.taxCodeId ?? undefined,
    promisedDate:
      salesOrderData?.salesOrder?.receiptPromisedDate ??
      salesOrderData?.salesOrder?.receiptRequestedDate ??
      "",
    requestedDate: salesOrderData?.salesOrder?.receiptRequestedDate ?? "",
    shippingCost: 0
  };

  const newSalesOrderLineDisclosure = useDisclosure();
  const deleteLineDisclosure = useDisclosure();
  const [deleteLine, setDeleteLine] = useState<SalesOrderLine | null>(null);
  const scheduleDisclosure = useDisclosure();
  const [scheduleTarget, setScheduleTarget] = useState<ScheduleTarget | null>(
    null
  );
  const unscheduleDisclosure = useDisclosure();
  const [unscheduleId, setUnscheduleId] = useState<string | null>(null);
  const isLocked = isSalesOrderLocked(salesOrderData?.salesOrder?.status);
  const isDisabled = isLocked
    ? true
    : salesOrderData?.salesOrder?.status !== "Draft";

  const modelPaths = (salesOrderData?.lines ?? [])
    .map((d) => d.modelPath)
    .filter(Boolean);
  useRealtime(
    "modelUpload",
    modelPaths.length ? `modelPath=in.(${modelPaths.join(",")})` : undefined
  );

  const onDeleteLine = (line: SalesOrderLine) => {
    setDeleteLine(line);
    deleteLineDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteLineDisclosure.onClose();
  };

  const lines = salesOrderData?.lines ?? [];
  const entries = groupLinesBySchedule(lines);
  const schedulesById = new Map(
    (salesOrderData?.deliverySchedules ?? []).map((schedule) => [
      schedule.id,
      schedule
    ])
  );

  const onSchedule = (line: SalesOrderLine) => {
    setScheduleTarget({ lineId: line.id!, scheduleId: null });
    scheduleDisclosure.onOpen();
  };

  const onReschedule = (line: SalesOrderLine) => {
    if (!line.deliveryScheduleId) return;
    setScheduleTarget({
      lineId: line.id!,
      scheduleId: line.deliveryScheduleId
    });
    scheduleDisclosure.onOpen();
  };

  const targetSchedule = scheduleTarget?.scheduleId
    ? schedulesById.get(scheduleTarget.scheduleId)
    : undefined;
  const targetScheduleLines = targetSchedule
    ? lines.filter((line) => line.deliveryScheduleId === targetSchedule.id)
    : undefined;
  // A reschedule can replace the line the dialog was opened from; the
  // schedule's other lines still name it.
  const scheduleLine = scheduleTarget
    ? (lines.find((line) => line.id === scheduleTarget.lineId) ??
      targetScheduleLines?.[0])
    : undefined;

  const onUnschedule = (line: SalesOrderLine) => {
    if (!line.deliveryScheduleId) return;
    setUnscheduleId(line.deliveryScheduleId);
    unscheduleDisclosure.onOpen();
  };

  const lineItemProps = {
    isDisabled,
    isLocked,
    onDelete: onDeleteLine,
    onSchedule,
    onReschedule,
    onUnschedule
  };

  const canReorder =
    !isDisabled &&
    permissions.has(Permissions.Sales.SalesOrders.Edit) &&
    lines.length > 1;

  const editMode = useLineOrderEditMode<SalesOrderLine>({
    actionPath: path.to.salesOrderLineOrder(orderId),
    lines
  });

  return (
    <>
      <VStack className="w-full h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] justify-between">
        <VStack
          className="flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
          spacing={0}
        >
          {lines.length > 0 ? (
            editMode.isEditing ? (
              <ReorderableLineList<SalesOrderLine>
                lines={editMode.draft}
                activeLine={editMode.activeLine}
                onDragStart={editMode.handleDragStart}
                onDragEnd={editMode.handleDragEnd}
                renderRow={(line, dragHandle) => (
                  <SalesOrderLineBody line={line} dragHandle={dragHandle} />
                )}
                renderOverlay={(line) => (
                  <SalesOrderLineBody line={line} isOverlay />
                )}
              />
            ) : (
              entries.map((entry) =>
                entry.type === "line" ? (
                  <SalesOrderLineItem
                    key={entry.line.id}
                    line={entry.line}
                    hasJob={hasJob(entry.line.id!)}
                    {...lineItemProps}
                  />
                ) : (
                  <VStack key={entry.scheduleId} spacing={0}>
                    <DeliveryScheduleHeader
                      schedule={schedulesById.get(entry.scheduleId)}
                      lines={entry.lines}
                      isExpanded={!collapsedSchedules.has(entry.scheduleId)}
                      onToggle={() => toggleSchedule(entry.scheduleId)}
                    />
                    {!collapsedSchedules.has(entry.scheduleId) &&
                      entry.lines.map((line, index) => (
                        <DeliveryBranch
                          key={line.id}
                          isLast={index === entry.lines.length - 1}
                        >
                          <SalesOrderLineItem
                            line={line}
                            hasJob={hasJob(line.id!)}
                            delivery={{
                              number: index + 1,
                              count: entry.lines.length,
                              records: recordsByLineId.get(line.id!)
                            }}
                            {...lineItemProps}
                          />
                        </DeliveryBranch>
                      ))}
                  </VStack>
                )
              )
            )
          ) : (
            <Empty>
              {permissions.has(Permissions.Sales.SalesOrders.Edit) && (
                <Button
                  isDisabled={isDisabled}
                  leftIcon={<LuCirclePlus />}
                  variant="secondary"
                  onClick={newSalesOrderLineDisclosure.onOpen}
                >
                  <Trans>Add Line Item</Trans>
                </Button>
              )}
            </Empty>
          )}
        </VStack>
        <div className="w-full flex border-t border-border p-4 gap-2">
          {editMode.isEditing ? (
            <ReorderEditBar
              isSaving={editMode.isSaving}
              isDirty={editMode.isDirty}
              onSave={editMode.save}
              onCancel={editMode.cancelEditMode}
            />
          ) : (
            <>
              <Button
                data-testid={getTestId("action", "salesOrder.addLine")}
                className="flex-1"
                shortcut={EXPLORER_SHORTCUTS.addLine}
                isDisabled={
                  isDisabled ||
                  !permissions.has(Permissions.Sales.SalesOrders.Edit)
                }
                leftIcon={<LuCirclePlus />}
                variant="secondary"
                onClick={newSalesOrderLineDisclosure.onOpen}
              >
                <Trans>Add Line Item</Trans>
              </Button>
              {canReorder && lines.length > 0 && (
                <IconButton
                  aria-label={t`Reorder lines`}
                  icon={<LuSettings2 />}
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={editMode.enterEditMode}
                />
              )}
            </>
          )}
        </div>
      </VStack>
      {newSalesOrderLineDisclosure.openCount > 0 && (
        <SalesOrderLineForm
          key={newSalesOrderLineDisclosure.openCount}
          open={newSalesOrderLineDisclosure.isOpen}
          initialValues={salesOrderLineInitialValues}
          type="modal"
          onClose={newSalesOrderLineDisclosure.onClose}
        />
      )}
      {deleteLine && (
        <DeleteSalesOrderLine
          isOpen={deleteLineDisclosure.isOpen}
          line={deleteLine}
          onCancel={onDeleteCancel}
        />
      )}
      {scheduleLine && (
        <DeliveryScheduleModal
          key={targetSchedule?.id ?? scheduleLine.id}
          open={scheduleDisclosure.isOpen}
          line={scheduleLine}
          schedule={targetSchedule}
          scheduleLines={targetScheduleLines}
          onClose={scheduleDisclosure.onClose}
        />
      )}
      {unscheduleId && (
        <Confirm
          action={path.to.deleteSalesOrderDeliverySchedule(
            orderId,
            unscheduleId
          )}
          isOpen={unscheduleDisclosure.isOpen}
          title={t`Unschedule Deliveries`}
          text={t`The deliveries stay on the order as separate lines, with their dates and quantities. Only the schedule that groups them is removed, so the next shipment takes every open line, whatever its date.`}
          confirmText={t`Unschedule`}
          onCancel={unscheduleDisclosure.onClose}
          onSubmit={unscheduleDisclosure.onClose}
        />
      )}
    </>
  );
}

/**
 * The parent row of a schedule's deliveries. Clicking it folds them away.
 * The calendar icon sits on the axis the branch lines below hang from.
 */
function DeliveryScheduleHeader({
  schedule,
  lines,
  isExpanded,
  onToggle
}: {
  schedule: SalesOrderDeliverySchedule | undefined;
  lines: SalesOrderLine[];
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const { locale } = useLocale();
  const [items] = useItems();
  const frequencyLabels = useDeliveryFrequencyLabels();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);

  const first = lines[0];
  const last = lines[lines.length - 1];
  const total = lines.reduce((sum, line) => sum + (line.saleQuantity ?? 0), 0);
  const shipped = lines.reduce(
    (sum, line) => sum + (line.quantitySent ?? 0),
    0
  );
  const itemName = getItemReadableId(items, first?.itemId) ?? "";
  const frequency = schedule ? frequencyLabels[schedule.frequency] : "";
  const firstDate = formatDate(first?.promisedDate, undefined, locale);
  const lastDate = formatDate(last?.promisedDate, undefined, locale);
  const totalText = quantityFormatter.format(total);
  const shippedText = quantityFormatter.format(shipped);
  // An over-shipment leaves nothing to ship, not a negative remainder.
  const remainingText = quantityFormatter.format(
    total > shipped ? total - shipped : 0
  );
  const count = lines.length;

  return (
    <button
      type="button"
      aria-expanded={isExpanded}
      onClick={onToggle}
      className={cn(
        "relative flex w-full items-start gap-2 bg-muted/40 px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        !isExpanded && "border-b"
      )}
    >
      <LuCalendarRange
        className="relative z-10 mt-0.5 size-4 shrink-0 text-foreground"
        aria-hidden
      />
      {/* The trunk the deliveries branch from. */}
      {isExpanded && (
        <span
          aria-hidden
          className={cn("absolute bottom-0 top-6", BRANCH_LINE)}
        />
      )}
      <VStack spacing={0} className="min-w-0 flex-1">
        <span className="font-medium text-foreground line-clamp-1">
          {frequency ? `${itemName} · ${frequency}` : itemName}
        </span>
        <span className="tabular-nums">
          {firstDate} – {lastDate} ·{" "}
          <span className="whitespace-nowrap">
            <Plural value={count} one="# delivery" other="# deliveries" />
          </span>
        </span>
        <span className="tabular-nums">
          <Trans>
            {totalText} total · {shippedText} shipped · {remainingText}{" "}
            remaining
          </Trans>
        </span>
      </VStack>
      {isExpanded ? (
        <LuChevronDown className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <LuChevronRight className="mt-0.5 size-4 shrink-0" aria-hidden />
      )}
    </button>
  );
}

// The branch lines hang from the schedule header's calendar icon (`left-5`,
// its centre). The elbow meets a delivery row at its date line: the row's
// padding plus half that line, the same on desktop and phone.
const BRANCH_LINE = "left-5 border-l border-muted-foreground/40";
const BRANCH_ELBOW_TOP = "top-[21px]";
const BRANCH_ELBOW_HEIGHT = "h-[21px]";

/**
 * One delivery hung from its schedule's trunk: the trunk runs on past every
 * delivery but the last, which ends it in an elbow. The elbow sits at a
 * fixed height (`BRANCH_ELBOW_TOP`), so opening a row's details below it
 * does not move it.
 */
function DeliveryBranch({
  isLast,
  children
}: {
  isLast: boolean;
  children: React.ReactNode;
}) {
  return (
    // An open schedule reads as one block: no divider between its deliveries,
    // one under the last, drawn across the full width under the branch lines.
    <div
      className={cn(
        "relative w-full pl-8 [&>*]:border-b-0",
        isLast && "border-b"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-0",
          BRANCH_LINE,
          isLast ? BRANCH_ELBOW_HEIGHT : "bottom-0"
        )}
      />
      <span
        aria-hidden
        className={cn(
          "absolute left-5 w-3 border-t border-muted-foreground/40",
          BRANCH_ELBOW_TOP
        )}
      />
      {children}
    </div>
  );
}

function SalesOrderLineBody({
  line,
  dragHandle,
  isOverlay
}: {
  line: SalesOrderLine;
  dragHandle?: DragHandleBindings;
  isOverlay?: boolean;
}) {
  const [items] = useItems();
  const readableId = getItemReadableId(items, line.itemId);
  const description = distinctItemText(readableId, line.description);
  return (
    <ReorderableRow dragHandle={dragHandle} isOverlay={isOverlay}>
      <HStack spacing={2} className="flex-grow min-w-0 p-2 pr-10">
        <ItemThumbnail thumbnailPath={line.thumbnailPath} type="Part" />
        <VStack spacing={0} className="min-w-0 [&>*]:max-w-full">
          <span className="font-semibold line-clamp-1">
            {getSalesOrderLinePartNumber(line)}
          </span>
          {description && (
            <span className="text-muted-foreground text-xs truncate line-clamp-1">
              {description}
            </span>
          )}
        </VStack>
      </HStack>
    </ReorderableRow>
  );
}

/** The jobs (by readable id) and shipments that name one delivery. */
type DeliveryRecords = {
  jobs: string[];
  shipments: {
    id: string;
    status: Database["public"]["Enums"]["shipmentStatus"];
  }[];
};

type SalesOrderLineItemProps = {
  line: SalesOrderLine;
  isDisabled: boolean;
  isLocked: boolean;
  hasJob: boolean;
  /** Set on a delivery of a schedule: its place in the schedule and the
   *  records naming it. */
  delivery?: { number: number; count: number; records?: DeliveryRecords };
  onDelete: (line: SalesOrderLine) => void;
  onSchedule: (line: SalesOrderLine) => void;
  onReschedule: (line: SalesOrderLine) => void;
  onUnschedule: (line: SalesOrderLine) => void;
};

/**
 * A mark on a line's delivery date check. A spinner while the background
 * capacity check still runs (`Pending`). For a date the check failed: amber
 * while nobody has confirmed it (a converted line), muted once a user saved
 * the line and kept the date, naming that user.
 */
function DeliveryDateFlag({ line }: { line: SalesOrderLine }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [people] = usePeople();
  if (line.deliveryDateStatus === "Pending") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="relative z-10 shrink-0 text-muted-foreground">
            <Spinner
              className="h-3 w-3"
              aria-label={t`Checking the delivery date`}
            />
          </span>
        </TooltipTrigger>
        <TooltipContent>{t`Checking the delivery date…`}</TooltipContent>
      </Tooltip>
    );
  }
  if (line.deliveryDateStatus !== "Missed") return null;
  const earliest = formatDate(line.earliestDeliveryDate, undefined, locale);
  const keptBy = line.deliveryDateOverriddenBy
    ? (people.find((person) => person.id === line.deliveryDateOverriddenBy)
        ?.name ?? t`a user`)
    : null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "relative z-10 shrink-0",
            keptBy ? "text-muted-foreground" : "text-amber-500"
          )}
        >
          <LuCalendarX
            className="h-3.5 w-3.5"
            aria-label={keptBy ? t`Date kept` : t`Date not confirmed`}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {keptBy
          ? t`${keptBy} kept this date. The earliest delivery date is ${earliest}.`
          : t`Date not confirmed. The earliest delivery date is ${earliest}.`}
      </TooltipContent>
    </Tooltip>
  );
}

function SalesOrderLineItem({
  line,
  isDisabled,
  isLocked,
  hasJob,
  delivery,
  onDelete,
  onSchedule,
  onReschedule,
  onUnschedule
}: SalesOrderLineItemProps) {
  const { orderId, lineId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");

  const [items] = useItems();
  const permissions = usePermissions();
  const disclosure = useDisclosure();
  const location = useOptimisticLocation();
  const searchDisclosure = useDisclosure();
  const { t } = useLingui();
  const { locale } = useLocale();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);

  useMount(() => {
    if (lineId === line.id) {
      disclosure.onOpen();
    }
  });

  const isSelected =
    location.pathname === path.to.salesOrderLine(orderId, line.id!);

  const itemName =
    line.salesOrderLineType === "Fixed Asset"
      ? (line as any).assetReadableId || t`Fixed Asset`
      : getItemReadableId(items, line.itemId);
  // Deliveries share an item; their buttons are told apart by date.
  const lineName = delivery
    ? `${itemName} ${formatDate(line.promisedDate, undefined, locale)}`
    : itemName;

  // A hint only: the server decides (`writeDeliverySchedule`).
  const canSchedule =
    !isLocked &&
    !!line.itemId &&
    (schedulableLineTypes as readonly string[]).includes(
      line.salesOrderLineType ?? ""
    ) &&
    (line.saleQuantity ?? 0) > 0 &&
    (line.quantitySent ?? 0) === 0 &&
    !hasJob &&
    permissions.has(Permissions.Sales.SalesOrders.Create);
  const deliveryNumber = delivery?.number ?? 0;
  const deliveryCount = delivery?.count ?? 0;
  const shippedQuantity = line.quantitySent ?? 0;
  const quantityText = quantityFormatter.format(line.saleQuantity ?? 0);
  const shippedText = quantityFormatter.format(shippedQuantity);
  const unitText = line.unitOfMeasureCode ?? "";
  const jobText = delivery?.records?.jobs.join(", ") ?? "";
  const shipments = delivery?.records?.shipments ?? [];

  const secondaryText =
    line.salesOrderLineType === "Fixed Asset"
      ? (line as any).assetName || line.description
      : distinctItemText(
          getItemReadableId(items, line.itemId),
          line.description
        );

  return (
    <VStack spacing={0} className="border-b">
      <HStack
        className={cn(
          "group w-full p-2 items-center hover:bg-accent/30 cursor-pointer relative",
          isSelected && "bg-accent/60 hover:bg-accent/50"
        )}
      >
        <PrefetchLink
          to={path.to.salesOrderLine(orderId, line.id!)}
          className="flex min-w-0 flex-grow outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          {delivery ? (
            // The item is named on the schedule above: a delivery leads with
            // what tells it from its siblings, its date and quantity.
            <VStack
              spacing={0}
              className="min-h-11 min-w-0 justify-center pr-16 [&>*]:max-w-full"
            >
              <HStack spacing={1} className="min-w-0">
                <span className="font-semibold tabular-nums line-clamp-1">
                  {formatDate(line.promisedDate, undefined, locale)}
                </span>
                <DeliveryDateFlag line={line} />
                {hasJob && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="relative z-10 shrink-0 text-muted-foreground">
                        <LuHammer
                          className="h-3.5 w-3.5"
                          aria-label={t`On a job`}
                        />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {jobText
                        ? t`${jobText} builds this delivery. A reschedule keeps it.`
                        : t`A job builds this delivery. A reschedule keeps it.`}
                    </TooltipContent>
                  </Tooltip>
                )}
                {shipments.length > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="relative z-10 shrink-0 text-muted-foreground">
                        <LuTruck
                          className="h-3.5 w-3.5"
                          aria-label={t`On a shipment`}
                        />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      <VStack spacing={1}>
                        <span>
                          <Trans>On a shipment. A reschedule keeps it.</Trans>
                        </span>
                        {shipments.map((shipment) => (
                          <HStack key={shipment.id} spacing={2}>
                            <span>{shipment.id}</span>
                            <ShipmentStatus status={shipment.status} />
                          </HStack>
                        ))}
                      </VStack>
                    </TooltipContent>
                  </Tooltip>
                )}
              </HStack>
              <span className="text-muted-foreground text-xs tabular-nums line-clamp-1">
                {shippedQuantity > 0 ? (
                  <Trans>
                    Delivery {deliveryNumber} of {deliveryCount} ·{" "}
                    {quantityText} {unitText} · {shippedText} shipped
                  </Trans>
                ) : (
                  <Trans>
                    Delivery {deliveryNumber} of {deliveryCount} ·{" "}
                    {quantityText} {unitText}
                  </Trans>
                )}
              </span>
            </VStack>
          ) : (
            <HStack spacing={2} className="flex-grow min-w-0 pr-10">
              <ItemThumbnail
                thumbnailPath={line.thumbnailPath}
                type="Part" // TODO
              />

              <VStack spacing={0} className="min-w-0 [&>*]:max-w-full">
                <HStack spacing={1} className="min-w-0">
                  <span className="font-semibold line-clamp-1">
                    {line.salesOrderLineType === "Fixed Asset"
                      ? (line as any).assetReadableId || "Fixed Asset"
                      : getSalesOrderLinePartNumber(line)}
                  </span>
                  <DeliveryDateFlag line={line} />
                </HStack>
                {secondaryText && (
                  <span className="text-muted-foreground text-xs truncate line-clamp-1">
                    {secondaryText}
                  </span>
                )}
              </VStack>
            </HStack>
          )}
        </PrefetchLink>
        <div className="absolute right-2 z-10">
          <HStack spacing={1}>
            <IconButton
              aria-label={
                disclosure.isOpen
                  ? t`Hide details for ${lineName}`
                  : t`Show details for ${lineName}`
              }
              aria-expanded={disclosure.isOpen}
              className={cn(
                "animate md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100",
                disclosure.isOpen && "-rotate-180"
              )}
              icon={<LuChevronDown />}
              size="md"
              variant="solid"
              onClick={(e) => {
                e.stopPropagation();
                disclosure.onToggle();
              }}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  aria-label={t`More actions for ${lineName}`}
                  className="md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100"
                  icon={<LuEllipsisVertical />}
                  size="md"
                  variant="solid"
                  onClick={(e) => e.stopPropagation()}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.delete}
                  destructive
                  disabled={
                    isDisabled ||
                    !permissions.has(Permissions.Sales.SalesOrders.Full)
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(line);
                  }}
                >
                  <DropdownMenuIcon icon={<LuTrash />} />
                  <Trans>Delete Line</Trans>
                </DropdownMenuItem>
                {line.deliveryScheduleId ? (
                  <>
                    <DropdownMenuItem
                      disabled={
                        isLocked ||
                        !permissions.has(Permissions.Sales.SalesOrders.Create)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onReschedule(line);
                      }}
                    >
                      <DropdownMenuIcon icon={<LuCalendarClock />} />
                      <Trans>Reschedule Deliveries</Trans>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={
                        isLocked ||
                        !permissions.has(Permissions.Sales.SalesOrders.Edit)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onUnschedule(line);
                      }}
                    >
                      <DropdownMenuIcon icon={<LuCalendarOff />} />
                      <Trans>Unschedule</Trans>
                    </DropdownMenuItem>
                  </>
                ) : (
                  <DropdownMenuItem
                    disabled={!canSchedule}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSchedule(line);
                    }}
                  >
                    <DropdownMenuIcon icon={<LuCalendarRange />} />
                    <Trans>Schedule Deliveries</Trans>
                  </DropdownMenuItem>
                )}
                {/* @ts-expect-error */}
                {itemType.includes(line?.salesOrderLineType ?? "") && (
                  <DropdownMenuItem
                    shortcut={MENU_ITEM_SHORTCUTS.view}
                    asChild
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Link
                      to={getLinkToItemDetails(
                        line.salesOrderLineType as ItemType,
                        line.itemId!
                      )}
                    >
                      <DropdownMenuIcon
                        icon={<MethodItemTypeIcon type={"Part"} />}
                      />
                      <Trans>View Item Master</Trans>
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={searchDisclosure.onOpen}>
                  <DropdownMenuIcon icon={<LuSearch />} />
                  <Trans>Search</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </HStack>
        </div>
      </HStack>
      {disclosure.isOpen && (
        // A delivery's details stay inside its schedule's block: no divider.
        <VStack className={cn("p-1", !delivery && "border-b border-border")}>
          <RelatedItems
            lineId={line.id!}
            isSearchExpanded={searchDisclosure.isOpen}
          />
        </VStack>
      )}
    </VStack>
  );
}

function RelatedItems({
  lineId,
  isSearchExpanded
}: {
  lineId: string;
  isSearchExpanded: boolean;
}) {
  const { orderId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");

  const salesOrderData = useRouteData<{
    relatedItems: Promise<SalesOrderRelatedItems>;
  }>(path.to.salesOrder(orderId));

  return (
    <Suspense
      fallback={
        <div className="p-2 text-sm text-muted-foreground">
          Loading related items...
        </div>
      }
    >
      <Await resolve={salesOrderData?.relatedItems}>
        {(relatedItemsData) => {
          // Process the related items for this specific line
          // @ts-expect-error
          const relatedItems = getRelatedItems(relatedItemsData, lineId);

          return (
            <SalesOrderLineRelatedItems
              relatedItems={relatedItems}
              isSearchExpanded={isSearchExpanded}
            />
          );
        }}
      </Await>
    </Suspense>
  );
}

type SalesOrderLineRelatedItemsProps = {
  relatedItems: RelatedItemNode[];
  isSearchExpanded: boolean;
};

// Component to display related items tree for a sales order line
function SalesOrderLineRelatedItems({
  relatedItems,
  isSearchExpanded
}: SalesOrderLineRelatedItemsProps) {
  const { t } = useLingui();
  const [filterText, setFilterText] = useState("");

  return (
    <VStack className="w-full p-2">
      {isSearchExpanded && (
        <HStack className="w-full pb-2">
          <InputGroup size="sm" className="flex flex-grow">
            <InputLeftElement>
              <LuSearch className="h-4 w-4" />
            </InputLeftElement>
            <Input
              aria-label={t`Search related items`}
              placeholder={t`Search related items...`}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </InputGroup>
        </HStack>
      )}
      <VStack spacing={0} className="w-full">
        {relatedItems.map((node) => (
          <RelatedItemTreeNode
            key={node.key}
            node={node}
            filterText={filterText}
          />
        ))}
      </VStack>
    </VStack>
  );
}

// Component to display a node in the related items tree
function RelatedItemTreeNode({
  node,
  filterText
}: {
  node: RelatedItemNode;
  filterText: string;
}) {
  const [isExpanded, setIsExpanded] = useState(true);

  const filteredChildren = node.children.filter((child) =>
    child.documentReadableId.toLowerCase().includes(filterText.toLowerCase())
  );

  return (
    <>
      <button
        type="button"
        aria-expanded={isExpanded}
        className="flex h-8 cursor-pointer items-center overflow-hidden rounded-sm px-2 gap-2 text-sm hover:bg-accent w-full font-medium"
        onClick={(e) => {
          e.stopPropagation();
          setIsExpanded(!isExpanded);
        }}
      >
        <div className="h-8 w-4 flex items-center justify-center">
          <LuChevronRight className={cn("size-4", isExpanded && "rotate-90")} />
        </div>
        <div className="flex flex-grow items-center justify-between gap-2">
          <span>{node.name}</span>
          {filteredChildren.length > 0 && (
            <Count count={filteredChildren.length} />
          )}
        </div>
      </button>
      {isExpanded && (
        <div className="flex flex-col w-full">
          {filteredChildren.length === 0 ? (
            <div className="flex h-8 items-center overflow-hidden rounded-sm px-2 gap-4">
              <LevelLine isSelected={false} />
              <div className="text-xs text-muted-foreground">
                No {node.name.toLowerCase()} found
              </div>
            </div>
          ) : (
            filteredChildren.map((child) => (
              <RelatedItemLink
                key={child.id}
                item={child}
                nodeType={node.key}
              />
            ))
          )}
        </div>
      )}
    </>
  );
}

// Component to display a link to a related item
function RelatedItemLink({
  item,
  nodeType
}: {
  item: RelatedItem;
  nodeType: "jobs" | "shipments";
}) {
  const getLinkForItem = (): string => {
    switch (nodeType) {
      case "jobs":
        return item.documentId ? path.to.job(item.documentId) : "#";
      case "shipments":
        return item.documentId ? path.to.shipment(item.documentId) : "#";
      default:
        return "#";
    }
  };

  const getIcon = () => {
    switch (nodeType) {
      case "jobs":
        return <MethodIcon type="Make to Order" />;
      case "shipments":
        return <LuTruck className="text-indigo-600" />;
      default:
        return null;
    }
  };

  return (
    <Hyperlink
      to={getLinkForItem()}
      className="flex h-8 cursor-pointer items-center overflow-hidden rounded-sm px-1 gap-3 text-sm hover:bg-accent w-full font-medium whitespace-nowrap"
    >
      <LevelLine isSelected={false} className="mr-1" />
      <div className="mr-1">{getIcon()}</div>
      <span className="truncate">{item.documentReadableId}</span>
    </Hyperlink>
  );
}
