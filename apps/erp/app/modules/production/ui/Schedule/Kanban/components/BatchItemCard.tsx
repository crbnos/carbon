// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Badge,
  BarProgress,
  Card,
  CardContent,
  CardHeader,
  cn,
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
  TooltipTrigger
} from "@carbon/react";
import { useSortable } from "@dnd-kit/sortable";
import { useLingui } from "@lingui/react/macro";
import { memo } from "react";
import {
  LuCircleCheck,
  LuEllipsisVertical,
  LuGripVertical,
  LuLayers,
  LuPlay,
  LuPrinter,
  LuSquareUser,
  LuTrash,
  LuTriangleAlert,
  LuUsers,
  LuX
} from "react-icons/lu";
import { CustomerAvatar, OperationStatusIcon } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import { MoveToSubmenu } from "~/components/MoveToSubmenu";
import { useDateFormatter } from "~/hooks";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import {
  KANBAN_CARD_SHELL,
  type SortableCardProps,
  sortableCardProps
} from "~/modules/production/ui/Schedule/Kanban/cardShell";
import { useKanban } from "~/modules/production/ui/Schedule/Kanban/context/KanbanContext";
import {
  DUE_URGENCY_BORDER,
  getBatchDueUrgency
} from "~/modules/production/ui/Schedule/Kanban/dueUrgency";
import type {
  BatchItem,
  OperationItem
} from "~/modules/production/ui/Schedule/Kanban/types";
import { path } from "~/utils/path";
import { CardMaterialChips, CardSummaryRows } from "./CardSummaryRows";

// The order a batch summary reports its members' statuses in: the most "live"
// status wins, so a planner sees the batch is running the moment any member is.
const STATUS_RANK: Record<string, number> = {
  "In Progress": 6,
  Paused: 5,
  Ready: 4,
  Todo: 3,
  Waiting: 2,
  Done: 1,
  Canceled: 0
};

function rollupStatus(members: OperationItem[]): OperationItem["status"] {
  let best: OperationItem["status"] | undefined;
  let bestRank = -1;
  for (const m of members) {
    const s = m.status ?? "Todo";
    const rank = STATUS_RANK[s] ?? 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = s;
    }
  }
  return best ?? "Todo";
}

// The collapsed schedule-board card for an operation batch. An explicit variant
// of the operation card, not ItemCard with flags: a batch has its own anatomy
// (member rows, dissolve, MES link) and its own drag semantics (dragging it to
// another column reassigns the batch work center). It builds ON the operation
// card's information design — the same display-setting rows (status, progress,
// due date, customer, duration, materials) rolled up across members — rather
// than dropping them; the member list sits beneath that summary.
type BatchItemCardProps = {
  item: BatchItem;
  isOverlay?: boolean;
};

export function BatchItemCard(props: BatchItemCardProps) {
  const sortable = useSortable({
    id: props.item.id,
    data: { type: "item", item: props.item },
    attributes: { roleDescription: "item" },
    disabled: props.item.batchStatus === "Completing"
  });
  return <BatchItemCardBody {...props} {...sortableCardProps(sortable)} />;
}

const BatchItemCardBody = memo(function BatchItemCardBody({
  item,
  isOverlay,
  setNodeRef,
  attributes,
  listeners,
  transform,
  transition,
  isDragging
}: BatchItemCardProps & SortableCardProps) {
  const { t } = useLingui();
  const { formatRelativeTime } = useDateFormatter();
  const { displaySettings, scheduleToday, moveTo } = useKanban();
  const fetcher = useAction();
  const isCompleting = item.batchStatus === "Completing";
  // Planned = composed but not yet on the floor. Visually distinct (dashed
  // border, outline badge) but still draggable — work-center reassignment is
  // legal pre-release.
  const isPlanned = item.batchStatus === "Planned";

  const style = { transition, transform };

  const members = item.members;
  const totalQty = members.reduce((sum, m) => sum + (m.quantity ?? 0), 0);

  // Aggregations across the members — what the batch, as one run, amounts to.
  const status = rollupStatus(members);
  const totalTarget = members.reduce(
    (sum, m) => sum + (m.targetQuantity ?? m.quantity ?? 0),
    0
  );
  const totalCompleted = members.reduce(
    (sum, m) => sum + (m.quantityCompleted ?? 0),
    0
  );
  const totalReworked = members.reduce(
    (sum, m) => sum + (m.quantityReworked ?? 0),
    0
  );
  const totalScrapped = members.reduce(
    (sum, m) => sum + (m.quantityScrapped ?? 0),
    0
  );
  const totalDuration = members.reduce((sum, m) => sum + (m.duration ?? 0), 0);
  // The earliest dated member deadline is the batch's binding constraint. Only
  // Hard and Soft Deadline carry a due date; an ASAP or No Deadline member can
  // still hold a stale one. With no dated member, show the first member's type.
  const earliest = members.reduce<OperationItem | undefined>((acc, m) => {
    if (
      !m.dueDate ||
      m.deadlineType === "ASAP" ||
      m.deadlineType === "No Deadline"
    )
      return acc;
    if (!acc?.dueDate || m.dueDate < acc.dueDate) return m;
    return acc;
  }, undefined);
  const deadline = earliest ?? members[0];
  const isOverdue = earliest?.dueDate
    ? earliest.dueDate < scheduleToday
    : false;
  // The batch runs as one, so any member the scheduler projects late makes the
  // whole run late — flag it the way the operation card does.
  const conflictedMembers = members.filter((m) => m.hasConflict);
  const hasConflict = conflictedMembers.length > 0;
  const urgency = getBatchDueUrgency(members, scheduleToday);
  const distinctCustomers = [
    ...new Set(members.map((m) => m.customerId).filter(Boolean))
  ] as string[];
  const materialChips = [
    ...new Set(members.flatMap((m) => m.materialChips ?? []))
  ];

  const submitBatch = (fd: FormData) => {
    fetcher.submit(fd, {
      method: "post",
      action: path.to.priorityBatchingUpdate
    });
  };

  // Removing a member sends its operation back to the schedule to run on its
  // own — easy to trigger by accident on a dense board, so it's confirmed.
  const removing = useDrawerItem<OperationItem>();

  return (
    <>
      <Card
        ref={setNodeRef}
        style={style}
        className={cn(
          "max-w-[330px]",
          KANBAN_CARD_SHELL,
          urgency && DUE_URGENCY_BORDER[urgency],
          isPlanned && "border-dashed",
          isOverlay && "ring-2 ring-primary",
          isDragging && "ring-2 ring-primary opacity-30"
        )}
      >
        <CardHeader className="flex flex-col justify-between relative gap-2">
          <div className="flex w-full max-w-full justify-between items-start gap-0">
            <HStack spacing={2} className="min-w-0">
              <LuLayers className="text-muted-foreground size-4 flex-shrink-0" />
              <Badge>{item.batchReadableId}</Badge>
              {isPlanned && <Badge variant="outline">{t`Planned`}</Badge>}
              {isCompleting && <Badge variant="yellow">{t`Completing`}</Badge>}
              <span className="text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                {members.length} · {totalQty}
              </span>
            </HStack>
            <HStack spacing={1} className="flex-shrink-0 -mr-2">
              {hasConflict && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <LuTriangleAlert
                        aria-hidden
                        className="h-4 w-4 text-red-500 flex-shrink-0"
                      />
                      {/* The tooltip is pointer-only; this reads the warning
                          as part of the card for keyboard and screen readers. */}
                      <span className="sr-only">
                        {conflictedMembers
                          .map(
                            (m) =>
                              `${m.jobReadableId}: ${m.conflictReason ?? t`Scheduling conflict`}`
                          )
                          .join("; ")}
                      </span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {conflictedMembers.map((m) => (
                      <div key={m.id}>
                        {m.jobReadableId}:{" "}
                        {m.conflictReason ?? t`Scheduling conflict`}
                      </div>
                    ))}
                  </TooltipContent>
                </Tooltip>
              )}
              {!isCompleting && (
                <IconButton
                  aria-label={t`Move batch`}
                  icon={<LuGripVertical />}
                  variant="ghost"
                  {...attributes}
                  {...listeners}
                  className="cursor-grab"
                />
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    aria-label={t`More options`}
                    icon={<LuEllipsisVertical />}
                    variant="secondary"
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem shortcut={MENU_ITEM_SHORTCUTS.open} asChild>
                    <a href={path.to.external.mesBatch(item.batchId)}>
                      <DropdownMenuIcon icon={<LuPlay />} />
                      {t`Open in MES`}
                    </a>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <a
                      href={path.to.file.batchList(item.batchId)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <DropdownMenuIcon icon={<LuPrinter />} />
                      {t`Print batch list`}
                    </a>
                  </DropdownMenuItem>
                  {!isCompleting && (
                    <DropdownMenuItem
                      destructive
                      onClick={() => {
                        const fd = new FormData();
                        fd.set("intent", "dissolve");
                        fd.set("batchId", item.batchId);
                        submitBatch(fd);
                      }}
                    >
                      <DropdownMenuIcon icon={<LuTrash />} />
                      {t`Dissolve batch`}
                    </DropdownMenuItem>
                  )}
                  {moveTo && !isCompleting && (
                    <MoveToSubmenu
                      getTargets={() => moveTo.targetsFor(item.id)}
                      onMove={(columnId) => moveTo.onMove(item.id, columnId)}
                    />
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </HStack>
          </div>
          {isCompleting && (
            <a
              href={path.to.external.mesBatch(item.batchId)}
              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              {t`Completion in progress — retry in Shop Floor`}
            </a>
          )}
          {displaySettings.showProgress && totalTarget > 0 && (
            <HStack>
              <BarProgress
                segments={[
                  { value: totalCompleted, className: "bg-emerald-500" },
                  { value: totalReworked, className: "bg-yellow-500" },
                  { value: totalScrapped, className: "bg-red-500" }
                ]}
                max={totalTarget || 1}
                progress={
                  totalCompleted ? (totalCompleted / totalTarget) * 100 : 0
                }
              />
              <LuCircleCheck className="text-muted-foreground w-4 h-4" />
            </HStack>
          )}
        </CardHeader>
        <CardContent className="gap-2 text-left text-sm">
          {/* Aggregated summary rows — the operation card's information design,
            carried onto the batch rather than dropped. */}
          {displaySettings.showStatus && (
            <HStack className="justify-start space-x-2">
              {/* Read-only: a batch has N members, so the status is a rolled-up
                summary, not an editable per-operation control. */}
              <OperationStatusIcon
                status={status ?? "Todo"}
                className="size-4"
              />
              <span className="text-sm">{status}</span>
            </HStack>
          )}
          <CardSummaryRows
            showDuration={displaySettings.showDuration && totalDuration > 0}
            duration={totalDuration}
            showDueDate={displaySettings.showDueDate}
            deadlineType={deadline?.deadlineType}
            dueDate={deadline?.dueDate}
            isOverdue={isOverdue}
            formatRelativeTime={formatRelativeTime}
          />
          {displaySettings.showCustomer && distinctCustomers.length > 0 && (
            <HStack className="justify-start space-x-2">
              <LuSquareUser className="text-muted-foreground" />
              {distinctCustomers.length === 1 ? (
                <CustomerAvatar customerId={distinctCustomers[0]} />
              ) : (
                <span className="text-sm text-muted-foreground">
                  {t`${distinctCustomers.length} customers`}
                </span>
              )}
            </HStack>
          )}
          {displaySettings.showMaterial && materialChips.length > 0 && (
            <CardMaterialChips chips={materialChips} />
          )}

          {/* The member jobs in the batch — each still individually removable. */}
          <div className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
            <LuUsers className="size-3.5" />
            <span>{t`Jobs`}</span>
          </div>
          {members.map((m) => (
            <div
              key={m.id}
              className="group flex items-center justify-between gap-2 rounded-md border border-border/60 px-2 py-1.5"
            >
              <div className="min-w-0">
                <span className="block truncate text-xs font-medium">
                  {m.jobReadableId}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {m.itemReadableId}
                </span>
              </div>
              <HStack spacing={1} className="flex-shrink-0">
                <span className="text-xs tabular-nums text-muted-foreground">
                  {m.quantity ?? 0}
                </span>
                {!isCompleting && (
                  <IconButton
                    aria-label={t`Remove from batch`}
                    icon={<LuX />}
                    variant="ghost"
                    size="sm"
                    className="md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-muted-foreground hover:text-destructive"
                    onClick={() => removing.open(m)}
                  />
                )}
              </HStack>
            </div>
          ))}
        </CardContent>
      </Card>
      {removing.item && (
        <ConfirmDelete
          action={path.to.priorityBatchingUpdate}
          isOpen={removing.isOpen}
          title={t`Remove from batch`}
          name={removing.item.jobReadableId ?? t`operation`}
          text={t`Remove ${
            removing.item.jobReadableId ?? "this operation"
          } from this batch? Its operation goes back to the schedule to run on its own.`}
          deleteText={t`Remove`}
          fields={{
            intent: "remove",
            batchId: item.batchId,
            jobOperationIds: removing.item.id
          }}
          onCancel={removing.close}
          onSubmit={removing.close}
        />
      )}
    </>
  );
});
