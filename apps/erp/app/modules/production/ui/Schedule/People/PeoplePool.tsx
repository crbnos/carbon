// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Badge, cn, Input, ScrollArea } from "@carbon/react";
import { formatTimeOfDay } from "@carbon/utils/date";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { LuSearch } from "react-icons/lu";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId, PeopleCard } from "./PeopleCard";
import { UNASSIGNED } from "./peopleShared";

type PoolGroup = { key: string; label: string; items: PeopleCardItem[] };

const byName = (a: PeopleCardItem, b: PeopleCardItem) =>
  (a.employee.name ?? "").localeCompare(b.employee.name ?? "");

/**
 * The roster still to place, pinned beside the stations. Grouped by what you
 * do with it: finish part-assigned days first, then who's free per shift
 * window; booked-elsewhere and absent people sit last for reference.
 */
export function PeoplePool({
  items,
  isDisabled,
  editor,
  cardHandlers,
  isOver,
  wrapCard
}: {
  items: PeopleCardItem[];
  isDisabled: boolean;
  editor: CardEditorContext;
  cardHandlers: CardHandlers;
  isOver: boolean;
  /** anchors the person's "Assign to…" picker around their card */
  wrapCard: (item: PeopleCardItem, card: ReactNode) => ReactNode;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [query, setQuery] = useState("");
  const { setNodeRef } = useSortable({
    id: UNASSIGNED,
    data: { type: "column", column: { id: UNASSIGNED } },
    // droppable only — `true` would disable the drop target as well
    disabled: { draggable: true, droppable: false }
  });

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (item: PeopleCardItem) =>
      !needle ||
      (item.employee.name ?? "").toLowerCase().includes(needle) ||
      item.abilities.some((a) => a.toLowerCase().includes(needle));

    const partial: PeopleCardItem[] = [];
    const elsewhere: PeopleCardItem[] = [];
    const absent: PeopleCardItem[] = [];
    const byWindow = new Map<string, PeopleCardItem[]>();
    for (const item of items) {
      if (!matches(item)) continue;
      if (item.isAbsent) absent.push(item);
      else if (item.bookedElsewhere) elsewhere.push(item);
      else if (item.freeHours != null) partial.push(item);
      else {
        const key = `${item.dayStartTime ?? ""}-${item.dayEndTime ?? ""}`;
        const list = byWindow.get(key);
        if (list) list.push(item);
        else byWindow.set(key, [item]);
      }
    }

    const windowLabel = (sample: PeopleCardItem) =>
      sample.dayStartTime && sample.dayEndTime
        ? `${formatTimeOfDay(sample.dayStartTime, locale)} – ${formatTimeOfDay(
            sample.dayEndTime,
            locale
          )}`
        : t`Available`;

    const result: PoolGroup[] = [];
    if (partial.length)
      result.push({
        key: "partial",
        label: t`Partly assigned`,
        items: partial.sort(byName)
      });
    for (const [key, list] of [...byWindow].sort(([a], [b]) =>
      a.localeCompare(b)
    )) {
      result.push({
        key,
        label: windowLabel(list[0]),
        items: list.sort(byName)
      });
    }
    if (elsewhere.length)
      result.push({
        key: "elsewhere",
        label: t`Booked in other departments`,
        items: elsewhere.sort(byName)
      });
    if (absent.length)
      result.push({
        key: "absent",
        label: t`Absent`,
        items: absent.sort(byName)
      });
    return result;
  }, [items, query, locale, t]);

  const itemIds = useMemo(() => items.map(cardId), [items]);
  const toPlace = items.filter(
    (item) => !item.isAbsent && !item.bookedElsewhere
  ).length;

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex w-[300px] flex-shrink-0 flex-col border-r bg-card transition-colors max-md:h-[45dvh] max-md:w-full max-md:border-b max-md:border-r-0",
        isOver && "bg-accent/40"
      )}
    >
      <div className="flex flex-col gap-2 border-b p-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold">
            <Trans>To assign</Trans>
          </span>
          <Badge variant="secondary">{toPlace}</Badge>
        </div>
        <div className="relative">
          <LuSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            size="sm"
            className="pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t`Search people or skills`}
            aria-label={t`Search people or skills`}
          />
        </div>
      </div>
      <ScrollArea className="flex-1">
        <SortableContext items={itemIds}>
          <div className="flex flex-col gap-4 p-2">
            {groups.map((group) => (
              <section key={group.key} className="flex flex-col gap-1">
                <h3 className="flex items-center justify-between px-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
                  <span>{group.label}</span>
                  <span className="tabular-nums">{group.items.length}</span>
                </h3>
                {group.items.map((item) => (
                  <div key={cardId(item)}>
                    {wrapCard(
                      item,
                      <div>
                        <PeopleCard
                          item={item}
                          editor={editor}
                          isDisabled={isDisabled}
                          variant="pool"
                          {...cardHandlers}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </section>
            ))}
            {groups.length === 0 && (
              <p className="py-8 text-center text-xs text-muted-foreground">
                {query ? (
                  <Trans>No one matches</Trans>
                ) : (
                  <Trans>Everyone is assigned</Trans>
                )}
              </p>
            )}
          </div>
        </SortableContext>
      </ScrollArea>
    </div>
  );
}
