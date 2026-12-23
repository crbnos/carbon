// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  BarProgress,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  cn,
  DatePicker as DatePickerInput,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  EditIcon
} from "@carbon/react";
import { useSortable } from "@dnd-kit/sortable";
import { parseDate } from "@internationalized/date";
import { useLingui } from "@lingui/react/macro";
import { cva } from "class-variance-authority";
import { memo } from "react";
import { AiOutlinePartition } from "react-icons/ai";
import {
  LuCalendarDays,
  LuCircleCheck,
  LuClock,
  LuEllipsisVertical,
  LuFlashlight,
  LuFlashlightOff,
  LuFolderKanban,
  LuGripVertical,
  LuStar,
  LuTriangleAlert,
  LuUsers
} from "react-icons/lu";
import { RiProgress8Line } from "react-icons/ri";
import { Link, useSubmit } from "react-router";
import { Assignee, DateTime, EmployeeAvatarGroup } from "~/components";
import { MoveToSubmenu } from "~/components/MoveToSubmenu";
import { getDeadlineIcon } from "~/modules/production/ui/Jobs/Deadline";
import JobStatus from "~/modules/production/ui/Jobs/JobStatus";
import {
  KANBAN_CARD_SHELL,
  type SortableCardProps,
  sortableCardProps
} from "~/modules/production/ui/Schedule/Kanban/cardShell";
import { useKanban } from "~/modules/production/ui/Schedule/Kanban/context/KanbanContext";
import {
  getDateOnly,
  getInlineDueDateUpdateFields,
  isDateColumnId
} from "~/modules/production/ui/Schedule/Kanban/date-utils";
import type { JobItem } from "~/modules/production/ui/Schedule/Kanban/types";
import { useCustomers } from "~/stores";
import { getPrivateUrl, path } from "~/utils/path";

interface Progress {
  totalDuration: number;
  progress: number;
  active: boolean;
  employees?: Set<string>;
}

const cardVariants = cva(KANBAN_CARD_SHELL, {
  variants: {
    highlighted: {
      true: "ring-2 ring-primary opacity-100",
      false: ""
    },
    dragging: {
      over: "ring-2 ring-primary opacity-30",
      overlay: "ring-2 ring-primary hover:bg-muted"
    },
    status: {
      Draft: "border-border",
      Planned: "border-yellow-500/30",
      Ready: "border-blue-500/30",
      "In Progress": "border-emerald-600/30",
      Paused: "border-orange-500/30",
      Completed: "border-green-500/30",
      Closed: "border-border",
      Cancelled: "border-red-500/30",
      Overdue: "border-red-500/50",
      "Due Today": "border-orange-500/50"
    }
  },
  defaultVariants: {
    status: "Planned"
  }
});

type JobCardProps = {
  item: JobItem;
  locationId: string;
  isOverlay?: boolean;
  progressByItemId: Record<string, Progress>;
};

export function JobCard(props: JobCardProps) {
  const sortable = useSortable({
    id: props.item.id,
    data: {
      type: "item",
      item: props.item
    },
    attributes: {
      roleDescription: "item"
    }
  });
  return <JobCardBody {...props} {...sortableCardProps(sortable)} />;
}

const JobCardBody = memo(function JobCardBody({
  item,
  locationId,
  isOverlay,
  progressByItemId,
  setNodeRef,
  attributes,
  listeners,
  transform,
  transition,
  isDragging
}: JobCardProps & SortableCardProps) {
  const { t } = useLingui();
  const submit = useSubmit();
  const {
    displaySettings,
    selectedGroup,
    setSelectedGroup,
    columnIds,
    scheduleToday,
    moveTo
  } = useKanban();

  const isHighlighted = selectedGroup === item.jobReadableId;

  const style = { transition, transform };

  const status = progressByItemId[item.id]?.active
    ? "In Progress"
    : item.status;
  const employeeIds = progressByItemId[item.id]?.employees
    ? Array.from(progressByItemId[item.id].employees!)
    : undefined;

  const [customers] = useCustomers();

  const customer = customers.find((s) => s.id === item.customerId);
  const dueDate = getDateOnly(item.dueDate);
  const isDueDateValid = Boolean(dueDate && isDateColumnId(dueDate));
  const dueDateValue = isDueDateValid && dueDate ? dueDate : null;
  const scheduleColumnIds = columnIds ?? [];

  // Forecast slack: calendar days between projected completion and the due date.
  // Positive = late (+2d, red), negative = early (-3d, muted).
  const projectedCompletionOnly = getDateOnly(item.projectedCompletionAt);
  const conflictMessage = t`Scheduling conflict: operations cannot meet due date`;
  const scheduleOutdatedReason = item.scheduleOutdatedReason;
  const outdatedMessage = t`Schedule outdated — ${scheduleOutdatedReason}`;
  const slackDays =
    projectedCompletionOnly && dueDateValue
      ? parseDate(projectedCompletionOnly).compare(parseDate(dueDateValue))
      : 0;
  const slack =
    projectedCompletionOnly && slackDays !== 0
      ? {
          late: slackDays > 0,
          label: `${slackDays > 0 ? "+" : ""}${slackDays}d`
        }
      : null;

  function submitDueDate(nextDueDate: string | null) {
    submit(
      getInlineDueDateUpdateFields(
        item,
        locationId,
        nextDueDate,
        scheduleColumnIds
      ),
      {
        method: "post",
        action: path.to.priorityDatesUpdate,
        navigate: false,
        fetcherKey: `job:${item.id}`
      }
    );
  }

  const isOverdue =
    (item.dueDate && status !== "Completed" && item.dueDate < scheduleToday) ||
    (item.dueDate &&
      item.completedDate &&
      status === "Completed" &&
      item.completedDate.split("T")[0] > item.dueDate);

  return (
    <Card
      ref={setNodeRef}
      style={style}
      className={cn(
        "max-w-[330px]",
        item.hasConflict && "border-red-500 border-2",
        cardVariants({
          dragging: isOverlay ? "overlay" : isDragging ? "over" : undefined,
          status: status,
          highlighted: isHighlighted
        })
      )}
    >
      <CardHeader className="flex flex-col justify-between relative gap-2">
        <div className="flex w-full max-w-full justify-between items-start gap-0">
          <div className="flex flex-col gap-0.5 space-y-0 min-w-0">
            {item.itemReadableId && (
              <span className="text-xs text-muted-foreground line-clamp-1">
                {item?.description || item.itemReadableId}
              </span>
            )}
            <HStack spacing={1} className="items-center">
              <Link
                to={
                  item.link ??
                  path.to.jobMethod(item.jobId, item.jobMakeMethodId)
                }
                className="mr-auto font-semibold line-clamp-2 leading-tight"
              >
                {item.jobReadableId}
              </Link>
              {item.hasConflict && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <LuTriangleAlert
                        aria-hidden
                        className="h-4 w-4 text-red-500 flex-shrink-0"
                      />
                      {/* The tooltip is pointer-only; this reads the warning
                          as part of the card for keyboard and screen readers. */}
                      <span className="sr-only">{conflictMessage}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{conflictMessage}</TooltipContent>
                </Tooltip>
              )}
              {item.scheduleOutdatedReason && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <LuTriangleAlert
                        aria-hidden
                        className="h-4 w-4 text-amber-500 flex-shrink-0"
                      />
                      <span className="sr-only">{outdatedMessage}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{outdatedMessage}</TooltipContent>
                </Tooltip>
              )}
              {slack && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <span
                        className={cn(
                          "text-xs font-medium tabular-nums flex-shrink-0",
                          slack.late ? "text-red-500" : "text-muted-foreground"
                        )}
                      >
                        {slack.label}
                      </span>
                      <span className="sr-only">
                        {" "}
                        {t`Projected`}{" "}
                        <DateTime
                          value={projectedCompletionOnly!}
                          variant="date"
                        />
                      </span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    Projected{" "}
                    <DateTime value={projectedCompletionOnly!} variant="date" />
                  </TooltipContent>
                </Tooltip>
              )}
            </HStack>
            {customer && displaySettings.showCustomer && (
              <span className="text-xs text-muted-foreground line-clamp-1">
                {customer.name}
              </span>
            )}
          </div>
          <HStack spacing={1} className="flex-shrink-0 -mr-2">
            <IconButton
              aria-label={t`Move item`}
              icon={<LuGripVertical />}
              variant={"ghost"}
              {...attributes}
              {...listeners}
              className="cursor-grab touch-none"
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  aria-label={t`More options`}
                  icon={<LuEllipsisVertical />}
                  variant="secondary"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {item.link && (
                  <DropdownMenuItem shortcut={MENU_ITEM_SHORTCUTS.edit} asChild>
                    <Link to={item.link}>
                      <DropdownMenuIcon icon={<EditIcon />} />
                      Edit Job
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() =>
                    setSelectedGroup?.(
                      isHighlighted ? null : item.jobReadableId
                    )
                  }
                  destructive={isHighlighted}
                >
                  <DropdownMenuIcon
                    icon={
                      isHighlighted ? <LuFlashlightOff /> : <LuFlashlight />
                    }
                  />
                  {isHighlighted ? "Remove Highlight" : "Highlight Job"}
                </DropdownMenuItem>
                {moveTo && (
                  <MoveToSubmenu
                    getTargets={() => moveTo.targetsFor(item.id)}
                    onMove={(columnId) => moveTo.onMove(item.id, columnId)}
                  />
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </HStack>
        </div>

        {displaySettings.showProgress &&
          Number.isFinite(item.progress) &&
          Number(item.progress) >= 0 && (
            <HStack>
              <BarProgress
                activeClassName={
                  status === "Completed" ? "bg-emerald-500" : "bg-blue-500"
                }
                progress={Math.min((item.progress ?? 0) * 100, 100)}
              />
              <LuClock className="text-muted-foreground w-4 h-4" />
            </HStack>
          )}
      </CardHeader>
      <CardContent className="gap-2 text-left whitespace-pre-wrap text-sm">
        {displaySettings.showThumbnail && item.thumbnailPath && (
          <div className="flex justify-center">
            <img
              src={getPrivateUrl(item.thumbnailPath)}
              alt={item.itemDescription}
              className="w-full h-auto rounded-lg"
            />
          </div>
        )}
        {displaySettings.showStatus && status && (
          <HStack className="justify-start space-x-2">
            <LuStar className="text-muted-foreground" />
            <JobStatus status={status} className="flex-shrink-0" />
            {isOverdue && (
              <JobStatus status="Overdue" className="flex-shrink-0" />
            )}
          </HStack>
        )}
        <HStack className="justify-start space-x-2">
          <AiOutlinePartition className="text-muted-foreground" />
          <span className="text-sm line-clamp-1">{item.itemReadableId}</span>
        </HStack>

        {displaySettings.showDueDate && item.deadlineType && (
          <HStack className="justify-start space-x-2">
            {getDeadlineIcon(item.deadlineType)}
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <span className="text-sm">{item.deadlineType}</span>
                </span>
              </TooltipTrigger>
              <TooltipContent side="right">{item.deadlineType}</TooltipContent>
            </Tooltip>
          </HStack>
        )}
        {displaySettings.showDueDate && (
          <HStack className="justify-start space-x-2">
            <LuCalendarDays />
            <DatePickerInput
              value={dueDateValue ? parseDate(dueDateValue) : null}
              isPreviewInline
              inline={
                dueDateValue ? (
                  <span className="text-sm">
                    <DateTime value={dueDateValue} variant="date" />
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {t`Set due date`}
                  </span>
                )
              }
              onChange={(value) => {
                submitDueDate(value?.toString() ?? null);
              }}
            />
          </HStack>
        )}
        {displaySettings.showDueDate && item.completedDate && (
          <HStack className="justify-start space-x-2">
            <LuCircleCheck className="text-emerald-500" />
            <span className="text-sm">
              Completed <DateTime value={item.completedDate} variant="date" />
            </span>
          </HStack>
        )}

        {displaySettings.showQuantity &&
          Number.isFinite(item.quantity) &&
          Number(item.quantity) > 0 && (
            <HStack className="justify-start space-x-2">
              <LuCircleCheck className="text-muted-foreground" />
              <span className="text-sm">
                {item.quantityCompleted ?? 0}/{item.quantity} completed
              </span>
            </HStack>
          )}

        {displaySettings.showSalesOrder &&
          item.salesOrderReadableId &&
          item.salesOrderId &&
          item.salesOrderLineId && (
            <HStack className="justify-start space-x-2">
              <RiProgress8Line className="text-muted-foreground" />
              <Link
                to={path.to.salesOrderLine(
                  item.salesOrderId,
                  item.salesOrderLineId
                )}
                className="text-sm"
              >
                {item.salesOrderReadableId}
              </Link>
            </HStack>
          )}

        {displaySettings.showProject &&
          item.projectId &&
          item.projectReadableId && (
            <HStack className="justify-start space-x-2 min-w-0">
              <LuFolderKanban className="text-muted-foreground shrink-0" />
              <Link
                to={
                  item.projectElementId
                    ? path.to.projectElement(
                        item.projectId,
                        item.projectElementId
                      )
                    : path.to.project(item.projectId)
                }
                className="text-sm truncate"
              >
                {item.projectReadableId}
                {item.projectName && (
                  <span className="text-muted-foreground">
                    {" "}
                    {item.projectName}
                  </span>
                )}
              </Link>
            </HStack>
          )}

        {displaySettings.showEmployee &&
          Array.isArray(employeeIds) &&
          employeeIds.length > 0 && (
            <HStack className="justify-start space-x-2">
              <LuUsers className="text-muted-foreground" />
              <EmployeeAvatarGroup employeeIds={employeeIds} />
            </HStack>
          )}
      </CardContent>
      <CardFooter className="items-center justify-between text-xs flex-wrap">
        <HStack className="justify-start gap-2 w-full">
          <Assignee
            table="job"
            id={item.jobId}
            size="sm"
            value={item.assignee ?? undefined}
          />
        </HStack>
      </CardFooter>
    </Card>
  );
});
