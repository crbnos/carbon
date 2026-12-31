// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { getSalesOrderLinePartNumber } from "@carbon/documents/utils";
import {
  Button,
  HStack,
  IconButton,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuCirclePlus, LuSettings2 } from "react-icons/lu";
import { useParams } from "react-router";
import { Empty, ItemThumbnail } from "~/components";
import type { DragHandleBindings } from "~/components/LineReorder";
import {
  ReorderableLineList,
  ReorderableRow,
  ReorderEditBar,
  useLineOrderEditMode
} from "~/components/LineReorder";
import { Confirm } from "~/components/Modals";
import { usePermissions, useRealtime, useRouteData, useUser } from "~/hooks";
import { useResolved } from "~/hooks/useResolved";
import { isSalesOrderLocked } from "~/modules/sales/sales.models";
import type { ScheduledLineEntry } from "~/modules/sales/sales.utils";
import { groupLinesBySchedule } from "~/modules/sales/sales.utils";
import type {
  Customer,
  SalesOrder,
  SalesOrderLine,
  SalesOrderRelatedItems
} from "~/modules/sales/types";
import { EXPLORER_SHORTCUTS } from "~/shortcuts";
import { useItems } from "~/stores/items";
import { path } from "~/utils/path";
import DeleteSalesOrderLine from "./DeleteSalesOrderLine";
import type { SalesOrderDeliverySchedule } from "./DeliveryScheduleModal";
import DeliveryScheduleModal from "./DeliveryScheduleModal";
import {
  DeliveryBranch,
  DeliveryScheduleHeader
} from "./SalesOrderDeliveryTree";
import SalesOrderLineForm from "./SalesOrderLineForm";
import type { SalesOrderLineItemSharedProps } from "./SalesOrderLineItem";
import SalesOrderLineItem from "./SalesOrderLineItem";
import type { SalesOrderLineRecords } from "./SalesOrderLineRelatedItems";

type SalesOrderRouteData = {
  salesOrder: SalesOrder;
  lines: SalesOrderLine[];
  deliverySchedules: SalesOrderDeliverySchedule[];
  relatedItems: Promise<SalesOrderRelatedItems>;
  customer: Customer;
  resolvedTax: { taxCodeId: string | null; taxPercent: number } | null;
};

/** The line the delivery dialog is for, and the schedule it reschedules. */
type ScheduleTarget = { lineId: string; scheduleId: string | null };

/**
 * The order's lines as the explorer lists them, and the jobs and shipments
 * naming each line.
 */
function useSalesOrderExplorerData(orderId: string) {
  const salesOrderData = useRouteData<SalesOrderRouteData>(
    path.to.salesOrder(orderId)
  );
  const relatedItems = useResolved<SalesOrderRelatedItems | null>(
    salesOrderData?.relatedItems,
    null,
    orderId
  );
  // The one index of what names a line, by line id: a delivery row's marks
  // and a line's related items both read it.
  const recordsByLineId = useMemo(() => {
    const records = new Map<string, SalesOrderLineRecords>();
    const recordsOf = (lineId: string) => {
      const found = records.get(lineId) ?? { jobs: [], shipments: [] };
      records.set(lineId, found);
      return found;
    };
    for (const job of relatedItems?.jobs ?? []) {
      if (!job.salesOrderLineId) continue;
      recordsOf(job.salesOrderLineId).jobs.push({
        id: job.id,
        jobId: job.jobId
      });
    }
    for (const shipment of relatedItems?.shipments ?? []) {
      for (const shipmentLine of shipment.shipmentLine ?? []) {
        if (!shipmentLine.lineId) continue;
        recordsOf(shipmentLine.lineId).shipments.push({
          id: shipment.id,
          shipmentId: shipment.shipmentId,
          status: shipment.status,
          shippedQuantity: shipmentLine.shippedQuantity
        });
      }
    }
    return records;
  }, [relatedItems]);

  const lines = salesOrderData?.lines ?? [];
  const modelPaths = lines.map((d) => d.modelPath).filter(Boolean);
  useRealtime(
    "modelUpload",
    modelPaths.length ? `modelPath=in.(${modelPaths.join(",")})` : undefined
  );

  return {
    salesOrderData,
    lines,
    entries: groupLinesBySchedule(lines),
    schedulesById: new Map(
      (salesOrderData?.deliverySchedules ?? []).map((schedule) => [
        schedule.id,
        schedule
      ])
    ),
    recordsByLineId,
    isLoadingRecords: relatedItems === null
  };
}

/** Schedules folded away by the user; every schedule starts open. */
function useCollapsedSchedules() {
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
  return { collapsedSchedules, toggleSchedule };
}

/** The delivery dialog: which line it opens for, and which schedule. */
function useScheduleTarget(
  lines: SalesOrderLine[],
  schedulesById: Map<string, SalesOrderDeliverySchedule>
) {
  const disclosure = useDisclosure();
  const [scheduleTarget, setScheduleTarget] = useState<ScheduleTarget | null>(
    null
  );

  const onSchedule = (line: SalesOrderLine) => {
    setScheduleTarget({ lineId: line.id!, scheduleId: null });
    disclosure.onOpen();
  };

  const onReschedule = (line: SalesOrderLine) => {
    if (!line.deliveryScheduleId) return;
    setScheduleTarget({
      lineId: line.id!,
      scheduleId: line.deliveryScheduleId
    });
    disclosure.onOpen();
  };

  const schedule = scheduleTarget?.scheduleId
    ? schedulesById.get(scheduleTarget.scheduleId)
    : undefined;
  const scheduleLines = schedule
    ? lines.filter((line) => line.deliveryScheduleId === schedule.id)
    : undefined;
  // A reschedule can replace the line the dialog was opened from; the
  // schedule's other lines still name it.
  const line = scheduleTarget
    ? (lines.find((l) => l.id === scheduleTarget.lineId) ?? scheduleLines?.[0])
    : undefined;

  return {
    disclosure,
    onSchedule,
    onReschedule,
    schedule,
    scheduleLines,
    line
  };
}

export default function SalesOrderExplorer() {
  const { t } = useLingui();
  const { defaults } = useUser();
  const { orderId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");
  const permissions = usePermissions();
  const {
    salesOrderData,
    lines,
    entries,
    schedulesById,
    recordsByLineId,
    isLoadingRecords
  } = useSalesOrderExplorerData(orderId);
  const { collapsedSchedules, toggleSchedule } = useCollapsedSchedules();
  const scheduleTarget = useScheduleTarget(lines, schedulesById);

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
  const unscheduleDisclosure = useDisclosure();
  const [unscheduleId, setUnscheduleId] = useState<string | null>(null);
  const isLocked = isSalesOrderLocked(salesOrderData?.salesOrder?.status);
  const isDisabled = isLocked
    ? true
    : salesOrderData?.salesOrder?.status !== "Draft";

  const lineItemProps: SalesOrderLineItemSharedProps = {
    isDisabled,
    isLocked,
    isLoadingRecords,
    onDelete: (line) => {
      setDeleteLine(line);
      deleteLineDisclosure.onOpen();
    },
    onSchedule: scheduleTarget.onSchedule,
    onReschedule: scheduleTarget.onReschedule,
    onUnschedule: (line) => {
      if (!line.deliveryScheduleId) return;
      setUnscheduleId(line.deliveryScheduleId);
      unscheduleDisclosure.onOpen();
    }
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
              <SalesOrderExplorerLines
                entries={entries}
                schedulesById={schedulesById}
                recordsByLineId={recordsByLineId}
                collapsedSchedules={collapsedSchedules}
                onToggleSchedule={toggleSchedule}
                lineItemProps={lineItemProps}
              />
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
          onCancel={deleteLineDisclosure.onClose}
        />
      )}
      {scheduleTarget.line && (
        <DeliveryScheduleModal
          key={scheduleTarget.schedule?.id ?? scheduleTarget.line.id}
          open={scheduleTarget.disclosure.isOpen}
          line={scheduleTarget.line}
          schedule={scheduleTarget.schedule}
          scheduleLines={scheduleTarget.scheduleLines}
          onClose={scheduleTarget.disclosure.onClose}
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
 * The order's lines in list order: a line on its own, or a schedule's header
 * with its deliveries hung below it while it is open.
 */
function SalesOrderExplorerLines({
  entries,
  schedulesById,
  recordsByLineId,
  collapsedSchedules,
  onToggleSchedule,
  lineItemProps
}: {
  entries: ScheduledLineEntry<SalesOrderLine>[];
  schedulesById: Map<string, SalesOrderDeliverySchedule>;
  recordsByLineId: Map<string, SalesOrderLineRecords>;
  collapsedSchedules: ReadonlySet<string>;
  onToggleSchedule: (scheduleId: string) => void;
  lineItemProps: SalesOrderLineItemSharedProps;
}) {
  return (
    <>
      {entries.map((entry) =>
        entry.type === "line" ? (
          <SalesOrderLineItem
            key={entry.line.id}
            line={entry.line}
            records={recordsByLineId.get(entry.line.id!)}
            {...lineItemProps}
          />
        ) : (
          <VStack key={entry.scheduleId} spacing={0}>
            <DeliveryScheduleHeader
              schedule={schedulesById.get(entry.scheduleId)}
              lines={entry.lines}
              isExpanded={!collapsedSchedules.has(entry.scheduleId)}
              onToggle={() => onToggleSchedule(entry.scheduleId)}
            />
            {!collapsedSchedules.has(entry.scheduleId) &&
              entry.lines.map((line, index) => (
                <DeliveryBranch
                  key={line.id}
                  isLast={index === entry.lines.length - 1}
                >
                  <SalesOrderLineItem
                    line={line}
                    records={recordsByLineId.get(line.id!)}
                    delivery={{
                      number: index + 1,
                      count: entry.lines.length
                    }}
                    {...lineItemProps}
                  />
                </DeliveryBranch>
              ))}
          </VStack>
        )
      )}
    </>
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
