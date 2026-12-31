// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { getSalesOrderLinePartNumber } from "@carbon/documents/utils";
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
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
import { formatDate } from "@carbon/utils/date";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import {
  LuCalendarClock,
  LuCalendarOff,
  LuCalendarRange,
  LuCalendarX,
  LuChevronDown,
  LuEllipsisVertical,
  LuHammer,
  LuSearch,
  LuTrash,
  LuTruck
} from "react-icons/lu";
import { Link, useParams } from "react-router";
import { ItemThumbnail, MethodItemTypeIcon } from "~/components";
import { useOptimisticLocation, usePermissions } from "~/hooks";
import ShipmentStatus from "~/modules/inventory/ui/Shipments/ShipmentStatus";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { schedulableLineTypes } from "~/modules/sales/sales.utils";
import type { SalesOrderLine } from "~/modules/sales/types";
import { itemType } from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import { useItems } from "~/stores/items";
import { usePeople } from "~/stores/people";
import { path } from "~/utils/path";
import type { SalesOrderLineRecords } from "./SalesOrderLineRelatedItems";
import { RelatedItems } from "./SalesOrderLineRelatedItems";

/** A delivery's place in its schedule. */
type DeliveryPosition = { number: number; count: number };

/** What every line of the order shares: its lock and the line actions. */
export type SalesOrderLineItemSharedProps = {
  isDisabled: boolean;
  isLocked: boolean;
  /** The order's related items are still loading. */
  isLoadingRecords: boolean;
  onDelete: (line: SalesOrderLine) => void;
  onSchedule: (line: SalesOrderLine) => void;
  onReschedule: (line: SalesOrderLine) => void;
  onUnschedule: (line: SalesOrderLine) => void;
};

type SalesOrderLineItemProps = SalesOrderLineItemSharedProps & {
  line: SalesOrderLine;
  /** The jobs and shipments naming the line. */
  records: SalesOrderLineRecords | undefined;
  /** Set on a delivery of a schedule: its place in the schedule. */
  delivery?: DeliveryPosition;
};

export default function SalesOrderLineItem({
  line,
  records,
  delivery,
  isLoadingRecords,
  ...actionProps
}: SalesOrderLineItemProps) {
  const { orderId, lineId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");

  const [items] = useItems();
  const disclosure = useDisclosure();
  const location = useOptimisticLocation();
  const searchDisclosure = useDisclosure();
  const { t } = useLingui();
  const { locale } = useLocale();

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
  const hasJob = records?.jobs.some((job) => job.jobId) ?? false;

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
            <DeliveryRowContent
              line={line}
              delivery={delivery}
              records={records}
              hasJob={hasJob}
            />
          ) : (
            <LineRowContent line={line} />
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
            <SalesOrderLineActions
              line={line}
              lineName={lineName}
              hasJob={hasJob}
              onSearch={searchDisclosure.onOpen}
              {...actionProps}
            />
          </HStack>
        </div>
      </HStack>
      {disclosure.isOpen && (
        // A delivery's details stay inside its schedule's block: no divider.
        <VStack className={cn("p-1", !delivery && "border-b border-border")}>
          <RelatedItems
            records={records}
            isLoading={isLoadingRecords}
            isSearchExpanded={searchDisclosure.isOpen}
          />
        </VStack>
      )}
    </VStack>
  );
}

/** A line outside any schedule: its thumbnail, part number and text. */
function LineRowContent({ line }: { line: SalesOrderLine }) {
  const [items] = useItems();
  const secondaryText =
    line.salesOrderLineType === "Fixed Asset"
      ? (line as any).assetName || line.description
      : distinctItemText(
          getItemReadableId(items, line.itemId),
          line.description
        );

  return (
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
  );
}

/**
 * The item is named on the schedule above: a delivery leads with what tells
 * it from its siblings, its date and quantity, and marks the records that
 * name it.
 */
function DeliveryRowContent({
  line,
  delivery,
  records,
  hasJob
}: {
  line: SalesOrderLine;
  delivery: DeliveryPosition;
  records: SalesOrderLineRecords | undefined;
  hasJob: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);

  const deliveryNumber = delivery.number;
  const deliveryCount = delivery.count;
  const shippedQuantity = line.quantitySent ?? 0;
  const quantityText = quantityFormatter.format(line.saleQuantity ?? 0);
  const shippedText = quantityFormatter.format(shippedQuantity);
  const unitText = line.unitOfMeasureCode ?? "";
  const jobText = (records?.jobs ?? [])
    .map((job) => job.jobId)
    .filter(Boolean)
    .join(", ");
  // Any shipment line naming the delivery marks it, shipped or not yet.
  const shipments = records?.shipments ?? [];

  return (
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
                <LuHammer className="h-3.5 w-3.5" aria-label={t`On a job`} />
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
                  <HStack key={shipment.shipmentId} spacing={2}>
                    <span>{shipment.shipmentId}</span>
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
            Delivery {deliveryNumber} of {deliveryCount} · {quantityText}{" "}
            {unitText} · {shippedText} shipped
          </Trans>
        ) : (
          <Trans>
            Delivery {deliveryNumber} of {deliveryCount} · {quantityText}{" "}
            {unitText}
          </Trans>
        )}
      </span>
    </VStack>
  );
}

/** A line's actions menu: delete, schedule, view the item and search. */
function SalesOrderLineActions({
  line,
  lineName,
  hasJob,
  isDisabled,
  isLocked,
  onDelete,
  onSchedule,
  onReschedule,
  onUnschedule,
  onSearch
}: Omit<SalesOrderLineItemSharedProps, "isLoadingRecords"> & {
  line: SalesOrderLine;
  lineName: string;
  hasJob: boolean;
  onSearch: () => void;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();

  return (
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
            isDisabled || !permissions.has(Permissions.Sales.SalesOrders.Full)
          }
          onClick={(e) => {
            e.stopPropagation();
            onDelete(line);
          }}
        >
          <DropdownMenuIcon icon={<LuTrash />} />
          <Trans>Delete Line</Trans>
        </DropdownMenuItem>
        <DeliveryScheduleMenuItems
          line={line}
          hasJob={hasJob}
          isLocked={isLocked}
          onSchedule={onSchedule}
          onReschedule={onReschedule}
          onUnschedule={onUnschedule}
        />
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
              <DropdownMenuIcon icon={<MethodItemTypeIcon type={"Part"} />} />
              <Trans>View Item Master</Trans>
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={onSearch}>
          <DropdownMenuIcon icon={<LuSearch />} />
          <Trans>Search</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Whether the menu offers to schedule a line's deliveries. A hint only: the
 * server decides (`writeDeliverySchedule`).
 */
function canScheduleLine(
  line: SalesOrderLine,
  { hasJob, isLocked }: { hasJob: boolean; isLocked: boolean }
): boolean {
  return (
    !isLocked &&
    !hasJob &&
    !!line.itemId &&
    (schedulableLineTypes as readonly string[]).includes(
      line.salesOrderLineType ?? ""
    ) &&
    (line.saleQuantity ?? 0) > 0 &&
    (line.quantitySent ?? 0) === 0
  );
}

/**
 * Schedule a line's deliveries, or, for a delivery in a schedule, reschedule
 * or unschedule them.
 */
function DeliveryScheduleMenuItems({
  line,
  hasJob,
  isLocked,
  onSchedule,
  onReschedule,
  onUnschedule
}: Pick<
  SalesOrderLineItemSharedProps,
  "isLocked" | "onSchedule" | "onReschedule" | "onUnschedule"
> & {
  line: SalesOrderLine;
  hasJob: boolean;
}) {
  const permissions = usePermissions();
  if (!line.deliveryScheduleId) {
    return (
      <DropdownMenuItem
        disabled={
          !canScheduleLine(line, { hasJob, isLocked }) ||
          !permissions.has(Permissions.Sales.SalesOrders.Create)
        }
        onClick={(e) => {
          e.stopPropagation();
          onSchedule(line);
        }}
      >
        <DropdownMenuIcon icon={<LuCalendarRange />} />
        <Trans>Schedule Deliveries</Trans>
      </DropdownMenuItem>
    );
  }
  return (
    <>
      <DropdownMenuItem
        disabled={
          isLocked || !permissions.has(Permissions.Sales.SalesOrders.Create)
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
          isLocked || !permissions.has(Permissions.Sales.SalesOrders.Edit)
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
  );
}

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
