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
  useViewport
} from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { useDndContext } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Trans, useLingui } from "@lingui/react/macro";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cva } from "class-variance-authority";
import { useMemo, useRef } from "react";
import { LuGripVertical } from "react-icons/lu";
import { Link } from "react-router";
import type {
  Column,
  ColumnDragData,
  DisplaySettings,
  Item,
  Progress
} from "#/components/Kanban/types";
import { useUrlParams } from "#/hooks";
import { path } from "#/utils/path";
import { ItemCard } from "./ItemCard";

// First guesses with the gap below; the virtualizer measures each card it
// renders. A guess far off makes the scrollbar jump as the column scrolls.
const ESTIMATED_CARD_HEIGHT = 400;
const ESTIMATED_THUMBNAIL_CARD_HEIGHT = 700;
// Phones show a small thumbnail beside the title, not the large image.
const ESTIMATED_PHONE_CARD_HEIGHT = 270;

type ColumnCardProps = {
  column: Column;
  items: Item[];
  isOverlay?: boolean;
  progressByItemId?: Record<string, Progress>;
} & DisplaySettings;

export function ColumnCard({
  column,
  items,
  isOverlay,
  progressByItemId,
  ...displaySettings
}: ColumnCardProps) {
  const { t } = useLingui();
  const [params] = useUrlParams();
  const currentFilters = params.getAll("filter").filter(Boolean);
  const itemsIds = useMemo(() => {
    return items.map((item) => item.id);
  }, [items]);

  // A schedule holds hundreds of cards and shows a few: building every card
  // at once blocks the page for seconds.
  const viewportRef = useRef<HTMLDivElement>(null);
  const { isPhone } = useViewport();
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => viewportRef.current,
    getItemKey: (index) => items[index]!.id,
    estimateSize: (index) =>
      isPhone
        ? ESTIMATED_PHONE_CARD_HEIGHT
        : displaySettings.showThumbnail && items[index]!.thumbnailPath
          ? ESTIMATED_THUMBNAIL_CARD_HEIGHT
          : ESTIMATED_CARD_HEIGHT,
    overscan: 2
  });

  const totalDuration = items.reduce((acc, item) => {
    return acc + Math.max((item.duration ?? 0) - (item.progress ?? 0), 0);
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
    } satisfies ColumnDragData,
    attributes: {
      roleDescription: t`Column: ${column.title}`
    }
  });

  const style = {
    transition,
    transform: CSS.Translate.toString(transform)
  };

  const variants = cva(
    "group/column w-[350px] max-md:w-[300px] max-md:only:w-full max-w-full flex flex-col flex-shrink-0 snap-center rounded-none bg-card/30 border-0 border-r",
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
        currentFilters.length > 0
          ? `h-[calc(100dvh-var(--header-height)*2-var(--filters-height)-var(--announcement-height,0px))]`
          : `h-[calc(100dvh-var(--header-height)*2-var(--announcement-height,0px))]`,
        // Phones: the column fills the board, so its header stays put while
        // its cards scroll under it, as on desktop.
        "max-md:h-full"
      )}
    >
      <div
        className={cn(
          "p-4 max-md:py-2 w-full font-semibold text-left flex flex-row space-between items-center sticky top-0 z-1 border-b",
          column.isBlocked && column.blockingDispatchId
            ? "bg-destructive text-destructive-foreground"
            : "bg-card"
        )}
      >
        <div className="flex flex-grow items-start space-x-2">
          {!column.isBlocked && (
            <PulsingDot
              inactive={!column.occupant}
              label={column.occupant ? t`Busy` : t`Free`}
              className="mt-2"
            />
          )}
          <div className="flex flex-col flex-grow">
            <span className="mr-auto truncate"> {column.title}</span>

            {column.isBlocked && column.blockingDispatchId ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to={path.to.maintenanceDetail(column.blockingDispatchId)}
                    className="inline-flex items-center gap-1 text-xs font-normal"
                  >
                    <span>
                      <Trans>
                        Blocked by {column.blockingDispatchReadableId}
                      </Trans>
                    </span>
                  </Link>
                </TooltipTrigger>
                <TooltipContent>
                  <p>
                    <Trans>View maintenance dispatch</Trans>
                  </p>
                </TooltipContent>
              </Tooltip>
            ) : column.occupant ? (
              <span className="text-xs font-normal truncate">
                <Trans>Busy</Trans> ·{" "}
                {column.occupant.jobReadableId ?? t`another job`} ·{" "}
                {column.occupant.isSensor
                  ? t`Machine sensor`
                  : (column.occupant.employeeName ?? t`another operator`)}
              </span>
            ) : totalDuration > 0 ? (
              <span className="text-muted-foreground text-xs">
                <Trans>Free</Trans> ·{" "}
                {formatDurationMilliseconds(totalDuration)}
              </span>
            ) : (
              <span className="text-muted-foreground text-xs">
                <Trans>Free</Trans> · <Trans>No scheduled time</Trans>
              </span>
            )}
          </div>
        </div>
        <IconButton
          aria-label={t`Move column: ${column.title}`}
          icon={<LuGripVertical />}
          variant={"ghost"}
          {...attributes}
          {...listeners}
          className="cursor-grab relative max-md:hidden"
        />
      </div>
      <ScrollArea className="flex-grow" viewportRef={viewportRef}>
        <div className="px-2 pt-2 max-md:group-only/column:px-4">
          <SortableContext items={itemsIds}>
            <div
              className="relative w-full"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((row) => {
                const item = items[row.index]!;
                const live = progressByItemId?.[item.id];
                return (
                  <div
                    key={row.key}
                    data-index={row.index}
                    ref={virtualizer.measureElement}
                    // The bottom padding is the gap between cards: it is
                    // part of the measured height.
                    className="absolute left-0 top-0 w-full pb-2 max-md:group-only/column:pb-3"
                    style={{ transform: `translateY(${row.start}px)` }}
                  >
                    <ItemCard
                      item={item}
                      progress={live?.progress}
                      active={live?.active}
                      activeCount={live?.employees?.size}
                      {...displaySettings}
                    />
                  </div>
                );
              })}
            </div>
          </SortableContext>
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
    </div>
  );
}

export function BoardContainer({ children }: { children: React.ReactNode }) {
  const dndContext = useDndContext();
  const { isPhone } = useViewport();

  const variations = cva("relative px-0 flex lg:justify-center", {
    variants: {
      dragging: {
        default: "snap-x snap-mandatory",
        active: "snap-none"
      }
    }
  });

  // Radix's ScrollArea viewport sizes its content to fit, so a lone column
  // can't stretch to the screen; phones get a plain snap scroller instead.
  if (isPhone) {
    return (
      <div
        className={cn(
          "flex h-full w-full overflow-x-auto scroll-px-4 scrollbar-hide",
          dndContext.active ? "snap-none" : "snap-x snap-mandatory"
        )}
      >
        {/* More than 1 column: keep the board off the screen edges. */}
        <div className="flex h-full w-full gap-0 items-start flex-row justify-start p-0 [&:has(>:nth-child(2))]:px-4">
          {children}
        </div>
      </div>
    );
  }

  return (
    <ScrollArea
      className={variations({
        dragging: dndContext.active ? "active" : "default"
      })}
    >
      <div className="flex gap-0 items-start flex-row justify-start p-0">
        {children}
      </div>
      <ScrollBar
        orientation="horizontal"
        forceMount
        className="h-5 max-md:hidden"
      />
    </ScrollArea>
  );
}
