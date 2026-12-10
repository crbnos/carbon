// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { StationTile } from "./PeopleBoardLayout";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId, PeopleCard } from "./PeopleCard";
import { formatHours } from "./peopleShared";

/** A station on the day board: who's on it and how covered it is. */
export function PeopleStation({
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
  return (
    <StationTile
      name={name}
      summary={
        <Coverage
          staffedHours={items.reduce(
            (sum, item) => sum + (item.displayHours ?? 0),
            0
          )}
          requiredHours={requiredHours}
        />
      }
      footer={assignSlot}
      rows={items.map((item) => ({
        key: cardId(item),
        who: { name: item.employee.name, abilities: item.abilities },
        node: wrapCard(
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
        )
      }))}
    />
  );
}

function Coverage({
  staffedHours,
  requiredHours
}: {
  staffedHours: number;
  requiredHours: number;
}) {
  if (requiredHours <= 0) {
    const staffed = formatHours(staffedHours);
    return (
      <p className="text-xs tabular-nums text-muted-foreground">
        {staffedHours > 0 ? (
          <Trans>{staffed}h staffed</Trans>
        ) : (
          <Trans>Nobody staffed</Trans>
        )}
      </p>
    );
  }
  const short = staffedHours < requiredHours;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            short ? "bg-amber-500" : "bg-emerald-500"
          )}
          style={{
            width: `${Math.min(1, staffedHours / requiredHours) * 100}%`
          }}
        />
      </div>
      <span
        className={cn(
          "text-xs tabular-nums",
          short ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
        )}
      >
        {formatHours(staffedHours)} / {formatHours(requiredHours)}h
      </span>
    </div>
  );
}
