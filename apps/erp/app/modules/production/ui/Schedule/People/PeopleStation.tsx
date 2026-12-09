// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId, PeopleCard } from "./PeopleCard";
import { formatHours } from "./peopleShared";

/** One station: who's on it, how covered it is, and its Assign control. */
export function PeopleStation({
  id,
  name,
  requiredHours,
  items,
  isDisabled,
  editor,
  cardHandlers,
  cardActions,
  wrapCard,
  assignSlot
}: {
  id: string;
  name: string;
  requiredHours: number;
  items: PeopleCardItem[];
  isDisabled: boolean;
  editor: CardEditorContext;
  cardHandlers: CardHandlers;
  /** the ⋯ menu for an assigned card */
  cardActions: (item: PeopleCardItem) => ReactNode;
  /** anchors the card's Move picker around it */
  wrapCard: (item: PeopleCardItem, card: ReactNode) => ReactNode;
  /** the station's Assign control (a picker trigger), always last */
  assignSlot: ReactNode;
}) {
  const staffedHours = items.reduce(
    (sum, item) => sum + (item.displayHours ?? 0),
    0
  );
  const short = requiredHours > 0 && staffedHours < requiredHours;
  const fill =
    requiredHours > 0 ? Math.min(1, staffedHours / requiredHours) : 0;
  return (
    <section
      aria-label={name}
      className="flex min-h-[132px] flex-col rounded-xl border bg-card"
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
        {requiredHours > 0 ? (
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
      <div className="flex flex-1 flex-col gap-1 px-2 pb-2">
        {items.map((item) => (
          <div key={cardId(item)}>
            {wrapCard(
              item,
              <div>
                <PeopleCard
                  item={item}
                  editor={editor}
                  isDisabled={isDisabled}
                  actions={cardActions(item)}
                  {...cardHandlers}
                />
              </div>
            )}
          </div>
        ))}
        {assignSlot}
      </div>
    </section>
  );
}
