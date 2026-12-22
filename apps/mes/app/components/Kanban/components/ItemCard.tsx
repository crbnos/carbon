// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  BarProgress,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  cn,
  HStack,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useRouteData
} from "@carbon/react";
import { convertDateStringToIsoString } from "@carbon/utils/date";
import { getLocalTimeZone, today } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { cva } from "class-variance-authority";
import { memo } from "react";
import {
  LuCalendarDays,
  LuCircleCheck,
  LuCirclePlay,
  LuClipboardCheck,
  LuFolderKanban,
  LuSquareUser,
  LuTimer,
  LuTrash,
  LuTriangleAlert
} from "react-icons/lu";
import { RiProgress8Line } from "react-icons/ri";
import { Link, useLocation } from "react-router";
import { DateTime, OperationStatusIcon } from "#/components";
import Avatar from "#/components/Avatar";
import { DeadlineIcon } from "#/components/Icons";
import {
  DUE_URGENCY_BORDER,
  getDueUrgency
} from "#/components/Kanban/dueUrgency";
import type { DisplaySettings, Item } from "#/components/Kanban/types";
import {
  AssigneeTags,
  OperationDuration,
  PhoneThumbnail,
  QuantityStat
} from "#/components/OperationCardParts";
import { useDateFormatter } from "#/hooks";
import { withOrigin } from "#/utils/origin";
import { getPrivateUrl, path } from "#/utils/path";

type ItemCardProps = {
  item: Item;
  /** Time worked so far, from the live production events. */
  progress?: number;
  /** Someone is working the operation now. */
  active?: boolean;
  /** How many people are working it now. */
  activeCount?: number;
} & DisplaySettings;

const cardVariants = cva(
  "bg-card hover:bg-muted/30 dark:border-none dark:shadow-[inset_0_0.5px_0_rgb(255_255_255_/_0.08),_inset_0_0_1px_rgb(255_255_255_/_0.24),_0_0_0_0.5px_rgb(0,0,0,1),0px_0px_4px_rgba(0,_0,_0,_0.08)]",
  {
    variants: {
      status: {
        "In Progress": "border-emerald-600/30",
        Ready: "",
        Done: "",
        Paused: "",
        Canceled: "opacity-50 border-red-500",
        Waiting: "opacity-50",
        Todo: "border-border"
      }
    },
    defaultVariants: {
      status: "Todo"
    }
  }
);

/**
 * A schedule card for one operation, or for a whole batch when the batch's
 * operations are collapsed into one card. Its props are primitives, so the
 * progress tick renders again only the cards whose progress changed.
 */
export const ItemCard = memo(ItemCardContent);

function ItemCardContent({
  item,
  progress: liveProgress,
  active,
  activeCount,
  showCustomer,
  showDescription,
  showDueDate,
  showDuration,
  showProgress,
  showStatus,
  showSalesOrder,
  showProject,
  showThumbnail
}: ItemCardProps) {
  const { t } = useLingui();
  const { formatRelativeTime } = useDateFormatter();
  const routeData = useRouteData<{
    customers: { id: string; name: string }[];
    today: string | null;
  }>("/x/operations");
  // The factory's calendar day from the loader (location time zone); the
  // device's own day only when there is no location.
  const scheduleToday =
    routeData?.today ?? today(getLocalTimeZone()).toString();

  const customer = showCustomer
    ? routeData?.customers.find((c) => c.id === item.customerId)
    : undefined;

  const isOverdue =
    item.deadlineType !== "ASAP" &&
    item.deadlineType !== "No Deadline" &&
    !!item.dueDate &&
    item.dueDate < scheduleToday;

  const progress = liveProgress ?? item.progress ?? 0;
  const status = active ? "In Progress" : item.status;

  const location = useLocation();
  const isBatch = (item.batchSize ?? 0) > 1 && !!item.batchId;
  const urgency = getDueUrgency({ ...item, status }, scheduleToday);

  return (
    <Link
      to={withOrigin(
        isBatch ? path.to.batch(item.batchId!) : path.to.operation(item.id),
        location
      )}
    >
      <Card
        className={cn(
          "max-w-[330px] max-md:max-w-none",
          cardVariants({
            status: status
          }),
          item.locked && "opacity-50",
          urgency && DUE_URGENCY_BORDER[urgency]
        )}
      >
        {item.locked && (
          <span className="sr-only">
            <Trans>Not the next job. Start is blocked.</Trans>
          </span>
        )}
        <CardHeader className="flex flex-col justify-between relative gap-2 max-md:pb-1">
          <div className="flex w-full max-w-full justify-between items-start gap-2">
            {showThumbnail && item.thumbnailPath && (
              <PhoneThumbnail path={item.thumbnailPath} alt="" />
            )}
            <div className="flex flex-col space-y-0 min-w-0 max-md:flex-1">
              {item.itemReadableId && (
                <span className="text-xs text-muted-foreground line-clamp-1">
                  {isBatch ? item.batchReadableId : item.itemReadableId}
                </span>
              )}
              <span className="mr-auto font-semibold line-clamp-2 leading-tight text-foreground">
                {isBatch
                  ? `${item.batchSize} jobs batched`
                  : item.itemDescription || item.itemReadableId}
              </span>
            </div>
            <HStack spacing={2} className="flex-shrink-0">
              {item.hasConflict && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <LuTriangleAlert
                        aria-hidden
                        className="h-4 w-4 text-red-500 flex-shrink-0"
                      />
                      <span className="sr-only">
                        {item.conflictReason ?? t`Scheduling conflict`}
                      </span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="whitespace-pre-line">
                    {item.conflictReason ?? t`Scheduling conflict`}
                  </TooltipContent>
                </Tooltip>
              )}
              {item.isNextUp && (
                <Badge variant="green">
                  <Trans>Next up</Trans>
                </Badge>
              )}
              <QuantityStat className="text-foreground">
                {isBatch
                  ? `×${item.batchSize} · ${item.targetQuantity}`
                  : item.targetQuantity}
              </QuantityStat>
            </HStack>
          </div>

          <div className="contents max-md:grid max-md:grid-cols-2 max-md:gap-3 max-md:[&>*:only-child]:col-span-2">
            {showProgress &&
              Number.isFinite(progress) &&
              Number.isFinite(item?.duration) &&
              Number(progress) >= 0 &&
              Number(item?.duration) > 0 && (
                // Inside the card link a progressbar adds its raw value to the
                // link's name; the time left is spelled out below.
                <HStack className="mt-2" aria-hidden="true">
                  <BarProgress
                    activeClassName={
                      progress > (item.duration ?? 0)
                        ? "bg-red-500"
                        : status === "Paused"
                          ? "bg-yellow-500"
                          : "bg-emerald-500"
                    }
                    progress={Math.min(
                      progress && item.duration
                        ? (progress / item.duration) * 100
                        : 0,
                      100
                    )}
                  />
                  <LuTimer
                    className="text-muted-foreground w-4 h-4"
                    aria-hidden
                  />
                </HStack>
              )}
            {showProgress &&
              Number.isFinite(item.quantity) &&
              Number(item.quantity) > 0 && (
                // Hidden from the link's name like the time bar; the count
                // completed is spoken instead.
                <>
                  {Number(item.quantityCompleted) > 0 && (
                    <span className="sr-only">
                      {t`${item.quantityCompleted} of ${item.targetQuantity} complete`}
                    </span>
                  )}
                  <HStack className="mt-2" aria-hidden="true">
                    <BarProgress
                      segments={[
                        {
                          value: item.quantityCompleted ?? 0,
                          className: "bg-emerald-500"
                        },
                        {
                          value: item.quantityReworked ?? 0,
                          className: "bg-yellow-500"
                        },
                        {
                          value: item.quantityScrapped ?? 0,
                          className: "bg-red-500"
                        }
                      ]}
                      max={item.targetQuantity || 1}
                      progress={
                        item.quantityCompleted && item.targetQuantity
                          ? (item.quantityCompleted / item.targetQuantity) * 100
                          : 0
                      }
                    />
                    <LuCircleCheck
                      className="text-muted-foreground w-4 h-4"
                      aria-hidden
                    />
                  </HStack>
                </>
              )}
          </div>
        </CardHeader>

        <CardContent className="gap-2 text-left whitespace-pre-wrap text-sm max-md:border-t-0 max-md:pt-1 max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:gap-y-1.5 max-md:[&>*]:min-w-0">
          {showThumbnail && item.thumbnailPath && (
            <div className="flex justify-center max-md:hidden">
              <img
                src={getPrivateUrl(item.thumbnailPath)}
                loading="lazy"
                decoding="async"
                width={300}
                height={300}
                alt=""
                className="w-full h-auto rounded-lg"
              />
            </div>
          )}
          <HStack className="justify-start space-x-2 max-md:col-span-2">
            <LuCirclePlay className="text-muted-foreground" aria-hidden />
            <span className="text-sm line-clamp-1">
              {isBatch && item.batchJobReadableIds?.length
                ? item.batchJobReadableIds.join(", ")
                : item.title}
            </span>
            {item.reworkId && <Badge variant="red">Rework</Badge>}
          </HStack>

          {showDescription && item.description && (
            <HStack className="justify-start space-x-2 max-md:col-span-2">
              <LuClipboardCheck className="text-muted-foreground" aria-hidden />
              <span className="text-sm line-clamp-1">{item.description}</span>
            </HStack>
          )}
          {showStatus && status && (
            <HStack className="justify-start space-x-2">
              {/* The status is spelled out next to the icon. */}
              <span className="inline-flex" aria-hidden="true">
                <OperationStatusIcon status={status} />
              </span>
              <span className="text-sm">{status}</span>
            </HStack>
          )}
          {showDuration && typeof item.duration === "number" && (
            <OperationDuration value={item.duration} />
          )}
          {showDueDate && item.deadlineType && (
            <HStack className="justify-start space-x-2">
              <DeadlineIcon
                deadlineType={item.deadlineType}
                overdue={isOverdue}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <span
                      className={cn("text-sm", isOverdue ? "text-red-500" : "")}
                    >
                      {["ASAP", "No Deadline"].includes(item.deadlineType)
                        ? item.deadlineType
                        : item.dueDate
                          ? t`Due ${formatRelativeTime(
                              convertDateStringToIsoString(item.dueDate)
                            )}`
                          : "–"}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {item.deadlineType}
                </TooltipContent>
              </Tooltip>
            </HStack>
          )}
          {showDueDate && item.dueDate && (
            <HStack className="justify-start space-x-2">
              <LuCalendarDays aria-hidden />
              <span className="text-sm">
                <span className="sr-only">
                  {item.dueDateScope === "operation"
                    ? t`Operation due`
                    : t`Job due`}{" "}
                </span>
                <DateTime value={item.dueDate} variant="date" />
              </span>
            </HStack>
          )}

          {showSalesOrder &&
            item.salesOrderReadableId &&
            item.salesOrderId &&
            item.salesOrderLineId && (
              <HStack className="justify-start space-x-2">
                <RiProgress8Line className="text-muted-foreground" />
                <span className="text-sm">{item.salesOrderReadableId}</span>
              </HStack>
            )}

          {showProject && item.projectReadableId && (
            <HStack className="justify-start space-x-2 min-w-0">
              <LuFolderKanban className="text-muted-foreground shrink-0" />
              <span className="text-sm truncate">
                {item.projectReadableId}
                {item.projectName && (
                  <span className="text-muted-foreground">
                    {" "}
                    {item.projectName}
                  </span>
                )}
              </span>
            </HStack>
          )}

          {activeCount !== undefined && activeCount > 0 && (
            <HStack className="justify-start space-x-2 max-md:order-1">
              {/* Decorative: the count beside it says who is active. */}
              <span className="inline-flex" aria-hidden="true">
                <Avatar size="xs" name="Active Employee" />
              </span>
              <span className="text-sm">
                <Trans>{activeCount} Active</Trans>
              </span>
            </HStack>
          )}

          {showCustomer && item.customerId && (
            <HStack className="justify-start space-x-2 min-w-0">
              <LuSquareUser
                aria-hidden
                className="text-muted-foreground shrink-0"
              />
              <HStack className="min-w-0 truncate no-underline hover:no-underline">
                {/* The name follows; the avatar's initials would repeat it. */}
                <span className="inline-flex" aria-hidden="true">
                  <Avatar size="xs" name={customer?.name ?? ""} />
                </span>
                <span className="truncate">{customer?.name}</span>
              </HStack>
            </HStack>
          )}

          {Number(item.quantityScrapped) > 0 && (
            <HStack className="justify-start space-x-2 text-red-500 max-md:order-1">
              <LuTrash className="w-4 h-4" />
              <span className="text-sm">
                <Trans>{item.quantityScrapped} Scrapped</Trans>
              </span>
            </HStack>
          )}
          {(item.assignee || (item.tags && item.tags.length > 0)) && (
            <div className="hidden flex-wrap items-center gap-1 text-xs max-md:order-2 max-md:col-span-2 max-md:flex">
              <AssigneeTags assignee={item.assignee} tags={item.tags} />
            </div>
          )}
        </CardContent>
        {(item.assignee || (item.tags && item.tags.length > 0)) && (
          <CardFooter className="items-center justify-start space-2 text-xs flex-wrap max-md:hidden">
            <AssigneeTags assignee={item.assignee} tags={item.tags} />
          </CardFooter>
        )}
      </Card>
    </Link>
  );
}
