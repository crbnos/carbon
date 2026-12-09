// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatTimeOfDay } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { RosterGroup, RosterPanel } from "./PeopleBoardLayout";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId, PeopleCard } from "./PeopleCard";
import { matchesRoster } from "./peopleShared";

type PoolGroup = { key: string; label: string; items: PeopleCardItem[] };

const byName = (a: PeopleCardItem, b: PeopleCardItem) =>
  (a.employee.name ?? "").localeCompare(b.employee.name ?? "");

/** The day's roster still to place, pinned beside the stations. */
export function PeoplePool({
  items,
  isDisabled,
  editor,
  cardHandlers,
  wrapCard
}: {
  items: PeopleCardItem[];
  isDisabled: boolean;
  editor: CardEditorContext;
  cardHandlers: CardHandlers;
  /** anchors the person's "Assign to…" picker around their card */
  wrapCard: (item: PeopleCardItem, card: ReactNode) => ReactNode;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const toPlace = items.filter(
    (item) => !item.isAbsent && !item.bookedElsewhere
  ).length;

  return (
    <RosterPanel title={t`To assign`} count={toPlace}>
      {(query) => {
        const groups = groupPool(items, query, locale, {
          available: t`Available`,
          partial: t`Partly assigned`,
          elsewhere: t`Booked in other departments`,
          absent: t`Absent`
        });
        if (groups.length === 0) {
          return (
            <p className="py-8 text-center text-xs text-muted-foreground">
              {query ? (
                <Trans>No one to assign matches</Trans>
              ) : (
                <Trans>Everyone is assigned</Trans>
              )}
            </p>
          );
        }
        return groups.map((group) => (
          <RosterGroup
            key={group.key}
            label={group.label}
            count={group.items.length}
          >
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
          </RosterGroup>
        ));
      }}
    </RosterPanel>
  );
}

/**
 * Grouped by what you do with it: finish part-assigned days first, then
 * who's free per shift window; booked-elsewhere and absent people sit last.
 */
function groupPool(
  items: PeopleCardItem[],
  query: string,
  locale: string,
  labels: {
    available: string;
    partial: string;
    elsewhere: string;
    absent: string;
  }
): PoolGroup[] {
  const partial: PeopleCardItem[] = [];
  const elsewhere: PeopleCardItem[] = [];
  const absent: PeopleCardItem[] = [];
  const byWindow = new Map<string, PeopleCardItem[]>();
  for (const item of items) {
    if (!matchesRoster(query, item.employee.name, item.abilities)) continue;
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
      : labels.available;

  const result: PoolGroup[] = [];
  if (partial.length)
    result.push({
      key: "partial",
      label: labels.partial,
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
      label: labels.elsewhere,
      items: elsewhere.sort(byName)
    });
  if (absent.length)
    result.push({
      key: "absent",
      label: labels.absent,
      items: absent.sort(byName)
    });
  return result;
}
