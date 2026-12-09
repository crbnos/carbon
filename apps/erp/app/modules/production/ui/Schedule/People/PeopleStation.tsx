// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useMemo } from "react";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId, PeopleCard } from "./PeopleCard";
import { formatHours } from "./peopleShared";

/** How the person being dragged fits a station; null when nothing is dragged. */
export type DragFit =
  | { kind: "open" }
  | { kind: "qualified" }
  | { kind: "missing"; missing: string[] };

/**
 * One station as a drop tile. While a person is dragged, every gated tile
 * previews whether they're qualified, so you see where they fit before the
 * drop. Advisory only — the server decides what an assignment allows.
 */
export function PeopleStation({
  id,
  name,
  requiredHours,
  items,
  isDisabled,
  editor,
  cardHandlers,
  isOver,
  dragFit,
  assignSlot
}: {
  id: string;
  name: string;
  requiredHours: number;
  items: PeopleCardItem[];
  isDisabled: boolean;
  editor: CardEditorContext;
  cardHandlers: CardHandlers;
  isOver: boolean;
  dragFit: DragFit | null;
  /** the station's Assign control (a picker trigger), always last */
  assignSlot: ReactNode;
}) {
  const { setNodeRef } = useSortable({
    id,
    data: { type: "column", column: { id, title: name } },
    disabled: { draggable: true, droppable: false }
  });
  const itemIds = useMemo(() => items.map(cardId), [items]);
  const staffedHours = items.reduce(
    (sum, item) => sum + (item.displayHours ?? 0),
    0
  );
  const short = requiredHours > 0 && staffedHours < requiredHours;
  const fill =
    requiredHours > 0 ? Math.min(1, staffedHours / requiredHours) : 0;
  const qualified = dragFit?.kind === "qualified";
  const missing = dragFit?.kind === "missing" ? dragFit.missing : null;

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-h-[132px] flex-col rounded-xl border bg-card transition-[box-shadow,background-color]",
        qualified && "ring-1 ring-emerald-500/50",
        missing && "ring-1 ring-amber-500/50",
        isOver && "ring-2 ring-primary",
        isOver && qualified && "bg-emerald-500/5 ring-emerald-500",
        isOver && missing && "bg-amber-500/5 ring-amber-500"
      )}
    >
      <div className="flex flex-col gap-1.5 px-3 pt-2.5 pb-2">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            {name}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {items.length}
          </span>
        </div>
        {missing ? (
          <p className="truncate text-xs font-medium text-amber-600 dark:text-amber-400">
            <Trans>Not qualified: needs {missing.join(", ")}</Trans>
          </p>
        ) : qualified ? (
          <p className="truncate text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <Trans>Qualified</Trans>
          </p>
        ) : requiredHours > 0 ? (
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full",
                  short ? "bg-amber-500" : "bg-emerald-500"
                )}
                style={{ width: `${fill * 100}%` }}
              />
            </div>
            <span
              className={cn(
                "text-xs tabular-nums",
                short
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-muted-foreground"
              )}
            >
              {formatHours(staffedHours)} / {formatHours(requiredHours)}h
            </span>
          </div>
        ) : (
          <p className="text-xs tabular-nums text-muted-foreground">
            {staffedHours > 0 ? (
              <Trans>{formatHours(staffedHours)}h staffed</Trans>
            ) : (
              <Trans>Nobody staffed</Trans>
            )}
          </p>
        )}
      </div>
      <SortableContext items={itemIds}>
        <div className="flex flex-1 flex-col gap-1 px-2 pb-2">
          {items.map((item) => (
            <PeopleCard
              key={cardId(item)}
              item={item}
              editor={editor}
              isDisabled={isDisabled}
              {...cardHandlers}
            />
          ))}
          {assignSlot}
        </div>
      </SortableContext>
    </div>
  );
}
