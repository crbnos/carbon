// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@carbon/react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuStickyNote, LuTriangleAlert } from "react-icons/lu";
import { EmployeeAvatar } from "~/components";
import { PeoplePill } from "./PeopleChip";
import type { PeopleAssignment, PeopleEmployee } from "./peopleShared";

/** page context the Working-hours editor needs on every card */
export type CardEditorContext = {
  date: string;
  shiftId: string | null;
  locationId: string;
  workCenters: { id: string; name: string }[];
};

export type PeopleCardItem = {
  employee: PeopleEmployee;
  assignment: PeopleAssignment | null;
  isAbsent: boolean;
  absenceId: string | null;
  missingAbilities: string[];
  /** the person's qualified (non-expired) abilities — badged on the card */
  abilities: string[];
  /** remaining unallocated hours (pool card of a partially-assigned person) */
  freeHours: number | null;
  /** hours this card occupies at its station (explicit or shift-derived) */
  displayHours: number | null;
  /** the person's whole day (all stations) — the Working-hours editor input */
  dayRows: {
    workCenterId: string;
    hours: number | null;
  }[];
  /** day-scoped overtime (max across the day's rows — never their sum) */
  overtimeHours: number;
  /** shift-ladder hours for this person/day */
  baseHours: number;
  /** "HH:MM" start of the person's day, for the editor's time echo */
  dayStartTime: string | null;
  /** "HH:MM" end of the person's shift, for the card's shift window */
  dayEndTime: string | null;
  /** day-scoped note (first non-empty across the day's rows) */
  note: string | null;
  /**
   * Booked for the whole shift at stations the department filter hides. Shown
   * in Unassigned so the filter never hides a person; no drag, since a drop
   * would replace that day.
   */
  bookedElsewhere?: boolean;
};

export type CardHandlers = {
  onOpen: (item: PeopleCardItem) => void;
};

/** stable sortable/React id — assignment cards are keyed by the ROW, so one
 * person can appear in several columns (split days) */
export function cardId(item: PeopleCardItem) {
  if (item.assignment && !item.isAbsent) return item.assignment.id;
  return `${item.isAbsent ? "absent" : item.bookedElsewhere ? "elsewhere" : "free"}:${item.employee.id}`;
}

export function PeopleCard({
  item,
  editor,
  isOverlay,
  isDisabled,
  variant = "station",
  onOpen
}: {
  item: PeopleCardItem;
  editor: CardEditorContext;
  isOverlay?: boolean;
  isDisabled?: boolean;
  /** pool cards show shift + abilities to help choose; station cards don't */
  variant?: "pool" | "station";
  onOpen: (item: PeopleCardItem) => void;
}) {
  const { t } = useLingui();
  const { setNodeRef, listeners, transform, transition, isDragging } =
    useSortable({
      id: cardId(item),
      data: { type: "item", item },
      // the overlay clone must not register as a sortable — it would inherit the
      // active card's drag transform/state and render as a ghost
      disabled: isOverlay || isDisabled || item.isAbsent
    });

  const style = isOverlay
    ? undefined
    : {
        transition,
        transform: CSS.Translate.toString(transform)
      };

  const stationName = (id: string) =>
    editor.workCenters.find((wc) => wc.id === id)?.name ?? id;

  // split day: this card's station is one of several
  const isSplit = item.assignment != null && item.dayRows.length > 1;
  const otherStations = isSplit
    ? item.dayRows.filter(
        (row) => row.workCenterId !== item.assignment!.workCenterId
      )
    : [];

  // the shift window is the card's anchor fact — it always shows; a split day
  // and a note are additions to it, never replacements
  const otherStationNames = otherStations
    .map((row) => stationName(row.workCenterId))
    .join(", ");
  const elsewhereStationNames = item.bookedElsewhere
    ? item.dayRows.map((row) => stationName(row.workCenterId)).join(", ")
    : "";

  const canOpen = !isOverlay && !isDisabled;
  const isDraggable = !isDisabled && !item.isAbsent && !item.bookedElsewhere;
  const isPool = variant === "pool";
  // one muted line of context under the name — pool cards help you choose
  // (shift + skills), station cards explain the placement (split, note)
  const detail = [
    // the pool's group header carries the shift window; only skills here
    isPool ? item.abilities.join(" · ") : null,
    otherStationNames ? t`also at ${otherStationNames}` : null,
    elsewhereStationNames ? t`at ${elsewhereStationNames}` : null
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer-only shortcut so a tap anywhere on the card opens it; the name button is the keyboard/AT control
    <div
      ref={isOverlay ? undefined : setNodeRef}
      style={style}
      // drag is a quiet shortcut on the whole card — the travel threshold
      // keeps a tap as "open", and every move is also in the pickers
      {...(isOverlay || !isDraggable ? {} : listeners)}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a, button")) return;
        if (canOpen) onOpen(item);
      }}
      className={cn(
        "group flex min-h-11 items-center gap-2 rounded-lg border bg-card px-2 py-1 transition-colors",
        !isDisabled && !isOverlay && "cursor-pointer hover:bg-accent/50",
        isDraggable &&
          !isOverlay &&
          "touch-manipulation select-none active:cursor-grabbing",
        isDragging && !isOverlay && "border-dashed bg-muted opacity-50",
        isOverlay &&
          "w-[260px] ring-2 ring-primary !bg-card shadow-lg cursor-grabbing",
        (item.isAbsent || item.bookedElsewhere) && "opacity-60"
      )}
    >
      <div className="flex-shrink-0">
        <EmployeeAvatar
          employeeId={item.employee.id}
          withName={false}
          size="xs"
        />
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        {canOpen ? (
          <button
            type="button"
            className="block max-w-full truncate rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onOpen(item)}
          >
            {item.employee.name}
          </button>
        ) : (
          <p className="truncate text-sm font-medium">{item.employee.name}</p>
        )}
        {(detail || item.note) && (
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            {item.note && (
              <LuStickyNote
                className="h-3 w-3 flex-shrink-0"
                aria-label={item.note}
              />
            )}
            <span className="truncate tabular-nums">{detail || item.note}</span>
          </p>
        )}
      </div>
      <div className="flex flex-shrink-0 items-center gap-1">
        {item.missingAbilities.length > 0 && !item.isAbsent && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-amber-500">
                <LuTriangleAlert />
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {t`Missing:`} {item.missingAbilities.join(", ")}
            </TooltipContent>
          </Tooltip>
        )}
        {item.freeHours != null && !item.isAbsent && (
          <PeoplePill tone="emerald" tooltip={t`Hours not yet assigned`}>
            <Trans>{item.freeHours}h free</Trans>
          </PeoplePill>
        )}
        {/* a full shift is the norm — only a partial station is worth a pill */}
        {item.assignment &&
          item.displayHours != null &&
          !item.isAbsent &&
          (isSplit || item.displayHours !== item.baseHours) && (
            <PeoplePill tone="blue" tooltip={t`Hours at this station`}>
              {item.displayHours}h
            </PeoplePill>
          )}
        {item.overtimeHours > 0 && !item.isAbsent && (
          <PeoplePill
            tone="amber"
            tooltip={t`Authorized overtime on top of the shift`}
          >
            +{item.overtimeHours}h
          </PeoplePill>
        )}
      </div>
    </div>
  );
}
