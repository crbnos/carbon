// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  IconButton,
  PulsingDot,
  ScrollArea,
  ScrollBar,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useUrlParams
} from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { useDndContext } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Trans, useLingui } from "@lingui/react/macro";
import { cva } from "class-variance-authority";
import type { ComponentType } from "react";
import { useMemo, useRef } from "react";
import { LuGripVertical } from "react-icons/lu";
import { Link } from "react-router";
import type {
  Column,
  Item,
  Progress
} from "~/modules/production/ui/Schedule/Kanban/types";
import { path } from "~/utils/path";
import { ItemCard } from "./ItemCard";
import { VirtualOperationList } from "./VirtualOperationList";

type CardComponentProps<T extends Item> = {
  item: T;
  isOverlay?: boolean;
  progressByItemId: Record<string, Progress>;
};

type ColumnCardProps<T extends Item> = {
  column: Column;
  items: T[];
  isOverlay?: boolean;
  progressByItemId: Record<string, Progress>;
  isDateView?: boolean;
  disableColumnDrag?: boolean;
  CardComponent?: ComponentType<CardComponentProps<T>>;
};

export function ColumnCard<T extends Item = Item>({
  column,
  items,
  isOverlay,
  progressByItemId,
  isDateView = false,
  disableColumnDrag = false,
  CardComponent = ItemCard
}: ColumnCardProps<T>) {
  const { t } = useLingui();
  const viewportRef = useRef<HTMLDivElement>(null);
  const { active } = useDndContext();
  const [params] = useUrlParams();
  const currentFilters = params.getAll("filter").filter(Boolean);
  const itemsIds = useMemo(() => {
    return items.map((item) => item.id);
  }, [items]);

  const totalDuration = items.reduce((acc, item) => {
    // @ts-expect-error TS2339 - TODO: fix type
    return acc + Math.max((item?.duration ?? 0) - (item?.progress ?? 0), 0);
  }, 0);

  const {
    setNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging
  } = useSortable({
    id: column.id,
    data: {
      type: "column",
      column
    },
    attributes: {
      roleDescription: t`Column: ${column.title}`
    }
  });

  const style = {
    transition,
    transform: CSS.Translate.toString(transform)
  };

  const variants = cva(
    "w-[350px] max-w-full flex flex-col flex-shrink-0 snap-center rounded-none bg-card/30 border-0 border-r",
    {
      variants: {
        dragging: {
          default: "",
          over: "ring-2 opacity-30",
          overlay: "ring-2 ring-primary"
        }
      }
    }
  );

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        `${variants({
          dragging: isOverlay ? "overlay" : isDragging ? "over" : undefined
        })} flex flex-col p-[1px] pt-0`,
        // Phones: one column with a peek of the next.
        "max-md:w-[300px]",
        currentFilters.length > 0
          ? `h-[calc(100dvh-var(--header-height)*2-var(--filters-height))]`
          : `h-[calc(100dvh-var(--header-height)*2)]`
      )}
    >
      <div
        className={cn(
          "p-4 w-full font-semibold text-left flex flex-row space-between items-center sticky top-0 z-1 border-b",
          column.isBlocked && column.blockingDispatchId
            ? "bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-400"
            : "bg-card"
        )}
      >
        <div className="flex flex-grow items-start space-x-2">
          {!column.isBlocked && (column.active || !isDateView) ? (
            <PulsingDot
              inactive={!column.active}
              label={column.active ? t`Active` : t`Inactive`}
              className="mt-2"
            />
          ) : null}
          <div className="flex flex-col flex-grow">
            <span className="mr-auto truncate"> {column.title}</span>
            {column.isBlocked && column.blockingDispatchId ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to={path.to.maintenanceDispatch(column.blockingDispatchId)}
                    className="inline-flex items-center gap-1 text-xs font-normal"
                  >
                    <span>Blocked by {column.blockingDispatchReadableId}</span>
                  </Link>
                </TooltipTrigger>
                <TooltipContent>
                  <p>
                    <Trans>View maintenance dispatch</Trans>
                  </p>
                </TooltipContent>
              </Tooltip>
            ) : !isDateView && totalDuration > 0 ? (
              <span className="text-muted-foreground text-xs">
                {formatDurationMilliseconds(totalDuration)}
              </span>
            ) : (
              <span className="text-muted-foreground text-xs">
                No scheduled time
              </span>
            )}
          </div>
        </div>
        {!disableColumnDrag && (
          <IconButton
            aria-label={t`Move column: ${column.title}`}
            icon={<LuGripVertical />}
            variant={"ghost"}
            {...attributes}
            {...listeners}
            className="cursor-grab relative"
          />
        )}
      </div>
      <ScrollArea className="flex-grow" viewportRef={viewportRef}>
        <div className={isDateView ? "flex flex-col gap-2 p-2" : "px-2 pt-2"}>
          <SortableContext items={itemsIds}>
            {isDateView ? (
              items.map((item) => (
                <CardComponent
                  key={item.id}
                  item={item}
                  progressByItemId={progressByItemId}
                />
              ))
            ) : (
              <VirtualOperationList
                ids={itemsIds}
                activeId={active?.id.toString()}
                viewportRef={viewportRef}
              >
                {(index) => (
                  <CardComponent
                    item={items[index]}
                    progressByItemId={progressByItemId}
                  />
                )}
              </VirtualOperationList>
            )}
          </SortableContext>
          {items.length === 0 && (
            <div className="flex items-center justify-center rounded-md border border-dashed border-border py-8 text-xs text-muted-foreground">
              <Trans>No items</Trans>
            </div>
          )}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
    </div>
  );
}

export function BoardContainer({ children }: { children: React.ReactNode }) {
  const dndContext = useDndContext();

  // w-full/min-w-0/max-w-full: the scroll area must never exceed its parent —
  // the min-w-max row inside it scrolls, the page does not
  const variations = cva(
    "relative w-full min-w-0 max-w-full px-0 flex lg:justify-center",
    {
      variants: {
        dragging: {
          default: "snap-x snap-mandatory",
          active: "snap-none"
        }
      }
    }
  );

  return (
    <ScrollArea
      className={variations({
        dragging: dndContext.active ? "active" : "default"
      })}
    >
      {/* min-w-max: the row must span the full scroll width so a sticky
          column keeps sticking past the first viewport-width of scrolling */}
      <div className="flex min-w-max gap-0 items-start flex-row justify-start p-0 max-md:px-4">
        {children}
      </div>
      <ScrollBar orientation="horizontal" forceMount className="h-5" />
    </ScrollArea>
  );
}
