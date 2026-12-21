// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  toast
} from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import {
  LuArrowRightLeft,
  LuEllipsis,
  LuPlus,
  LuUserMinus
} from "react-icons/lu";
import { useFetchers, useSubmit } from "react-router";
import { EmployeeAvatar } from "~/components";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";
import {
  BoardSplit,
  PersonRow,
  RosterGroup,
  RosterPanel,
  StationTile
} from "./PeopleBoardLayout";
import { PeoplePill } from "./PeopleChip";
import { PeoplePicker } from "./PeoplePicker";
import type { PickerGroup } from "./peopleShared";
import {
  assignmentMatchesShift,
  groupByFit,
  matchesRoster,
  placedPeople,
  useAbilityFit,
  useFitLabels
} from "./peopleShared";

type WeekEmployee = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
};

type WeekAssignment = {
  id: string;
  employeeId: string;
  workCenterId: string;
  date: string;
  shiftId: string | null;
};

type WeekCardItem = {
  employee: WeekEmployee;
  /** station this card sits at (null = still to place) */
  workCenterId: string | null;
  /** distinct days assigned at this station this week */
  days: number;
  /** distinct absence days this week */
  daysOff: number;
  /** distinct days at stations the department filter hides */
  daysElsewhere: number;
  /** the person's qualified (non-expired) abilities */
  abilities: string[];
};

type PeopleWeekBoardProps = {
  weekDates: string[];
  shiftId: string | null;
  locationId: string;
  employees: WeekEmployee[];
  workCenters: { id: string; name: string }[];
  assignments: WeekAssignment[];
  /**
   * The week's rows at stations the department filter hides: the person is
   * committed on those days, and assigning the week skips them.
   */
  assignmentsElsewhere?: WeekAssignment[];
  absences: { employeeId: string; date: string }[];
  /** each person's own shift — what new assignments get stamped with */
  employeeShiftId: Record<string, string>;
  /** employeeId → their qualified ability names */
  employeeAbilityNames: Record<string, string[]>;
  requiredAbilities: {
    workCenterId: string;
    abilityId: string;
    abilityName: string;
  }[];
  employeeAbilities: {
    employeeId: string;
    abilityId: string;
    expiresAt: string | null;
  }[];
};

function cardId(item: WeekCardItem) {
  return item.workCenterId
    ? `${item.employee.id}:${item.workCenterId}`
    : `pool:${item.employee.id}`;
}

/** People with a week assignment posted and not yet on the reloaded board. */
function usePendingWeekAssigns() {
  const fetchers = useFetchers();
  const employeeIds = new Set<string>();
  for (const fetcher of fetchers) {
    if (
      fetcher.formAction === path.to.priorityPeopleUpdate &&
      fetcher.formData?.get("intent") === "assign-week"
    ) {
      employeeIds.add(String(fetcher.formData.get("employeeId")));
    }
  }
  return employeeIds;
}

/** Each station's people this week, and the pool (null) of those with none. */
function useWeekColumns({
  employees,
  workCenters,
  assignments,
  assignmentsElsewhere = [],
  absences,
  shiftId,
  employeeShiftId,
  employeeAbilityNames
}: Pick<
  PeopleWeekBoardProps,
  | "employees"
  | "workCenters"
  | "assignments"
  | "assignmentsElsewhere"
  | "absences"
  | "shiftId"
  | "employeeShiftId"
  | "employeeAbilityNames"
>) {
  return useMemo(() => {
    const daysByEmployee = (rows: { employeeId: string; date: string }[]) => {
      const map = new Map<string, Set<string>>();
      for (const row of rows) {
        const set = map.get(row.employeeId) ?? new Set<string>();
        set.add(row.date);
        map.set(row.employeeId, set);
      }
      return map;
    };
    // shift-less rows resolve through the person's own shift, like the hours
    const inShift = (row: WeekAssignment) =>
      !shiftId || assignmentMatchesShift(row, shiftId, employeeShiftId);
    const daysOff = daysByEmployee(absences);
    const daysElsewhere = daysByEmployee(assignmentsElsewhere.filter(inShift));

    // employee → station → distinct assigned days
    const byEmployeeStation = new Map<string, Map<string, Set<string>>>();
    for (const row of assignments) {
      if (!inShift(row)) continue;
      const stations =
        byEmployeeStation.get(row.employeeId) ?? new Map<string, Set<string>>();
      const days = stations.get(row.workCenterId) ?? new Set<string>();
      days.add(row.date);
      stations.set(row.workCenterId, days);
      byEmployeeStation.set(row.employeeId, stations);
    }

    const map = new Map<string | null, WeekCardItem[]>([[null, []]]);
    for (const workCenter of workCenters) map.set(workCenter.id, []);
    for (const employee of employees) {
      const base = {
        employee,
        daysOff: daysOff.get(employee.id)?.size ?? 0,
        daysElsewhere: daysElsewhere.get(employee.id)?.size ?? 0,
        abilities: employeeAbilityNames[employee.id] ?? []
      };
      const stations = byEmployeeStation.get(employee.id);
      if (!stations || stations.size === 0) {
        map.get(null)!.push({ ...base, workCenterId: null, days: 0 });
        continue;
      }
      for (const [workCenterId, days] of stations) {
        map.get(workCenterId)?.push({ ...base, workCenterId, days: days.size });
      }
    }
    return map;
  }, [
    employees,
    workCenters,
    assignments,
    assignmentsElsewhere,
    absences,
    shiftId,
    employeeShiftId,
    employeeAbilityNames
  ]);
}

/** The week board's writes; their toasts come from the answers. */
function useWeekActions({
  locationId,
  weekStart,
  employeeShiftId,
  stationName
}: {
  locationId: string;
  weekStart: string;
  employeeShiftId: Record<string, string>;
  stationName: (workCenterId: string) => string;
}) {
  const { t } = useLingui();
  const submit = useSubmit();
  const submitIntent = (
    payload: Record<string, string>,
    fetcherKey = `people-week:${payload.employeeId ?? "board"}`
  ) => {
    submit(payload, {
      method: "post",
      action: path.to.priorityPeopleUpdate,
      navigate: false,
      fetcherKey
    });
  };

  // Stamp new rows with the PERSON's own shift only — never the active filter
  // shift, which is a view scope, not a fact about the person.
  const weekShiftFor = (employeeId: string): Record<string, string> => {
    const own = employeeShiftId[employeeId];
    return own ? { shiftId: own } : {};
  };

  // the toast comes from the answer (usePeopleBoardFeedback): only the
  // server knows which days it left as they were
  const assignWeek = (item: WeekCardItem, workCenterId: string) =>
    submitIntent({
      intent: "assign-week",
      employeeId: item.employee.id,
      workCenterId,
      locationId,
      weekStart,
      ...weekShiftFor(item.employee.id)
    });

  const moveWeek = (item: WeekCardItem, workCenterId: string) => {
    if (!item.workCenterId) return;
    submitIntent({
      intent: "move-week",
      employeeId: item.employee.id,
      fromWorkCenterId: item.workCenterId,
      workCenterId,
      weekStart,
      ...weekShiftFor(item.employee.id)
    });
    const employee = item.employee.name ?? "";
    const station = stationName(workCenterId);
    toast.success(t`Moved ${employee}'s week to ${station}`);
  };

  // the confirmation, with Undo, comes from the answer
  const removeWeek = (item: WeekCardItem) => {
    if (!item.workCenterId) return;
    // keyed by the station: removing the same person elsewhere must not
    // interrupt this one, whose answer carries its Undo
    submitIntent(
      {
        intent: "unassign-week",
        employeeId: item.employee.id,
        employeeName: item.employee.name ?? "",
        workCenterId: item.workCenterId,
        weekStart,
        ...weekShiftFor(item.employee.id)
      },
      `people-week-remove:${item.employee.id}:${item.workCenterId}`
    );
  };

  return { assignWeek, moveWeek, removeWeek };
}

/** A placed person's ⋯ menu: move the week, or remove it. */
function WeekCardMenu({
  name,
  onMove,
  onRemove
}: {
  name: string;
  onMove: () => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t`Actions for ${name}`}
          variant="ghost"
          size="sm"
          icon={<LuEllipsis />}
          // hover-revealed for mouse; always shown where there is no hover
          className="text-muted-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 data-[state=open]:opacity-100"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <DropdownMenuItem onSelect={onMove}>
          <DropdownMenuIcon icon={<LuArrowRightLeft />} />
          {t`Move week to…`}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={onRemove}>
          <DropdownMenuIcon icon={<LuUserMinus />} />
          {t`Remove for the week`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Days at the station, and days off, this week. */
function WeekPills({ item }: { item: WeekCardItem }) {
  const { t } = useLingui();
  const { workCenterId, days, daysOff } = item;
  return (
    <>
      {workCenterId && (
        <PeoplePill tone="blue" tooltip={t`Days at this station this week`}>
          {t`${days}d`}
        </PeoplePill>
      )}
      {daysOff > 0 && (
        <PeoplePill tone="red" tooltip={t`Days off this week`}>
          {t`${daysOff}d off`}
        </PeoplePill>
      )}
    </>
  );
}

/** People with nothing this week, grouped by how free they are. */
function WeekRoster({
  items,
  renderRow
}: {
  items: WeekCardItem[];
  renderRow: (item: WeekCardItem) => ReactNode;
}) {
  const { t } = useLingui();
  return (
    <RosterPanel title={t`To assign`} count={items.length}>
      {(query) => {
        const matching = items
          .filter((item) =>
            matchesRoster(query, item.employee.name, item.abilities)
          )
          .sort((a, b) =>
            (a.employee.name ?? "").localeCompare(b.employee.name ?? "")
          );
        const groups = [
          {
            label: t`Available all week`,
            items: matching.filter(
              (item) => item.daysOff === 0 && item.daysElsewhere === 0
            )
          },
          {
            label: t`Some days off`,
            items: matching.filter((item) => item.daysOff > 0)
          },
          {
            label: t`Partly booked in other departments`,
            items: matching.filter(
              (item) => item.daysOff === 0 && item.daysElsewhere > 0
            )
          }
        ].filter((group) => group.items.length > 0);
        if (groups.length === 0) {
          return (
            <p className="py-8 text-center text-xs text-muted-foreground">
              {query ? t`No one to assign matches` : t`Everyone is assigned`}
            </p>
          );
        }
        return groups.map((group) => (
          <RosterGroup
            key={group.label}
            label={group.label}
            count={group.items.length}
          >
            {group.items.map((item) => (
              <div key={cardId(item)}>{renderRow(item)}</div>
            ))}
          </RosterGroup>
        ));
      }}
    </RosterPanel>
  );
}

/**
 * Week-basis manning: assign a person to a station once and they're there for
 * the whole week (the shift's working days; absences and booked days are
 * skipped by the server). Day-level detail (splits, notes, overtime) lives on
 * the Day board.
 */
const PeopleWeekBoard = ({
  weekDates,
  shiftId,
  locationId,
  employees,
  workCenters,
  assignments,
  assignmentsElsewhere = [],
  absences,
  employeeShiftId,
  employeeAbilityNames,
  requiredAbilities,
  employeeAbilities
}: PeopleWeekBoardProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const isDisabled = !permissions.has(
    Permissions.Production.ResourcePlanning.Edit
  );
  const weekStart = weekDates[0];
  // qualified for the whole week = not expiring by its last day
  const { fitFor } = useAbilityFit({
    requiredAbilities,
    employeeAbilities,
    onDate: weekDates[weekDates.length - 1]
  });
  const pendingWeekAssigns = usePendingWeekAssigns();
  // one picker at a time: a station's people, a person's stations, or where
  // to move a placed person's week
  const [picker, setPicker] = useState<
    | { kind: "station"; id: string }
    | { kind: "person"; key: string }
    | { kind: "move"; key: string }
    | null
  >(null);

  const itemsByColumn = useWeekColumns({
    employees,
    workCenters,
    assignments,
    assignmentsElsewhere,
    absences,
    shiftId,
    employeeShiftId,
    employeeAbilityNames
  });
  // someone being assigned is out of the pool until the board reloads, so a
  // second pick can't send their week twice
  const poolItems = (itemsByColumn.get(null) ?? []).filter(
    (item) => !pendingWeekAssigns.has(item.employee.id)
  );
  const placed = useMemo(
    () => placedPeople(itemsByColumn, null),
    [itemsByColumn]
  );

  const stationName = (workCenterId: string) =>
    workCenters.find((wc) => wc.id === workCenterId)?.name ?? "";

  const { assignWeek, moveWeek, removeWeek } = useWeekActions({
    locationId,
    weekStart,
    employeeShiftId,
    stationName
  });

  const fitLabels = useFitLabels();

  const elsewhereLabel = ({ daysElsewhere }: WeekCardItem) =>
    daysElsewhere > 0 ? t`${daysElsewhere}d in other departments` : undefined;

  const daysOffLabel = ({ daysOff }: WeekCardItem) =>
    daysOff > 0 ? t`${daysOff}d off` : undefined;

  // station → people with nothing this week
  const peopleGroupsFor = (workCenterId: string): PickerGroup[] =>
    groupByFit(
      poolItems.map((item) => ({
        fit: fitFor(item.employee.id, workCenterId),
        option: {
          id: cardId(item),
          label: item.employee.name ?? "",
          keywords: item.abilities,
          leading: (
            <EmployeeAvatar
              employeeId={item.employee.id}
              withName={false}
              size="xs"
            />
          ),
          detail: item.abilities.join(" · ") || undefined,
          aside: daysOffLabel(item)
        }
      })),
      fitLabels,
      (a, b) => a.label.localeCompare(b.label)
    );

  // person → stations, the fewest people first (the week has no hours
  // demand, so headcount is the honest signal of need)
  const stationGroupsFor = (
    employeeId: string,
    exclude: Set<string> = new Set()
  ): PickerGroup[] =>
    groupByFit(
      workCenters
        .filter((workCenter) => !exclude.has(workCenter.id))
        .map((workCenter) => {
          const headcount = itemsByColumn.get(workCenter.id)?.length ?? 0;
          return {
            fit: fitFor(employeeId, workCenter.id),
            option: {
              id: workCenter.id,
              label: workCenter.name,
              headcount,
              detail:
                headcount === 0
                  ? t`Nobody yet`
                  : t`${plural(headcount, { one: "# person", other: "# people" })}`
            }
          };
        }),
      { ...fitLabels, open: t`Stations` },
      (a, b) => a.headcount - b.headcount || a.label.localeCompare(b.label)
    );

  const closePicker = (open: boolean) => {
    if (!open) setPicker(null);
  };

  const anchorPicker = (
    item: WeekCardItem,
    row: ReactNode,
    kind: "person" | "move"
  ) => {
    const key = cardId(item);
    if (picker?.kind !== kind || picker.key !== key) return row;
    const name = item.employee.name ?? "";
    if (kind === "person") {
      return (
        <PeoplePicker
          open
          onOpenChange={closePicker}
          anchor={row}
          side="right"
          placeholder={t`Assign ${name}'s week to…`}
          groups={stationGroupsFor(item.employee.id)}
          onSelect={(workCenterId) => assignWeek(item, workCenterId)}
        />
      );
    }
    // their own stations this week aren't a move
    const own = new Set<string>();
    for (const [workCenterId, items] of itemsByColumn) {
      if (workCenterId && items.some((i) => i.employee.id === item.employee.id))
        own.add(workCenterId);
    }
    return (
      <PeoplePicker
        open
        onOpenChange={closePicker}
        anchor={row}
        placeholder={t`Move ${name}'s week to…`}
        groups={stationGroupsFor(item.employee.id, own)}
        onSelect={(workCenterId) => moveWeek(item, workCenterId)}
      />
    );
  };

  const assignSlotFor = (workCenterId: string, isEmpty: boolean) => {
    if (isDisabled) return null;
    const isOpen = picker?.kind === "station" && picker.id === workCenterId;
    const trigger = (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={<LuPlus />}
        className={
          isEmpty
            ? "h-auto min-h-11 w-full flex-1 justify-center border border-dashed text-muted-foreground"
            : "w-full justify-start text-muted-foreground"
        }
        onClick={() =>
          setPicker(isOpen ? null : { kind: "station", id: workCenterId })
        }
      >
        {t`Assign for the week`}
      </Button>
    );
    if (!isOpen) return trigger;
    return (
      <PeoplePicker
        open
        onOpenChange={closePicker}
        anchor={trigger}
        placeholder={t`Search people or skills`}
        groups={peopleGroupsFor(workCenterId)}
        closeOnSelect={false}
        onSelect={(key) => {
          const item = poolItems.find((candidate) => cardId(candidate) === key);
          if (item) assignWeek(item, workCenterId);
        }}
      />
    );
  };

  const roster = (
    <WeekRoster
      items={poolItems}
      renderRow={(item) =>
        anchorPicker(
          item,
          <div>
            <PersonRow
              employeeId={item.employee.id}
              name={item.employee.name}
              detail={item.abilities.join(" · ") || undefined}
              trailing={<WeekPills item={item} />}
              onOpen={
                isDisabled
                  ? undefined
                  : () => setPicker({ kind: "person", key: cardId(item) })
              }
            />
          </div>,
          "person"
        )
      }
    />
  );

  return (
    <BoardSplit roster={roster} placed={placed}>
      {workCenters.map((workCenter) => {
        const items = itemsByColumn.get(workCenter.id) ?? [];
        const personDays = items.reduce((sum, item) => sum + item.days, 0);
        return (
          <StationTile
            key={workCenter.id}
            name={workCenter.name}
            summary={
              <p className="text-xs tabular-nums text-muted-foreground">
                {items.length === 0
                  ? t`Nobody this week`
                  : t`${plural(personDays, {
                      one: "# person-day",
                      other: "# person-days"
                    })}`}
              </p>
            }
            footer={assignSlotFor(workCenter.id, items.length === 0)}
            rows={items.map((item) => ({
              key: cardId(item),
              who: { name: item.employee.name, abilities: item.abilities },
              node: anchorPicker(
                item,
                <div>
                  <PersonRow
                    employeeId={item.employee.id}
                    name={item.employee.name}
                    detail={elsewhereLabel(item)}
                    trailing={
                      <>
                        <WeekPills item={item} />
                        {!isDisabled && (
                          <WeekCardMenu
                            name={item.employee.name ?? ""}
                            onMove={() =>
                              setPicker({ kind: "move", key: cardId(item) })
                            }
                            onRemove={() => removeWeek(item)}
                          />
                        )}
                      </>
                    }
                    onOpen={
                      isDisabled
                        ? undefined
                        : () => setPicker({ kind: "move", key: cardId(item) })
                    }
                  />
                </div>,
                "move"
              )
            }))}
          />
        );
      })}
    </BoardSplit>
  );
};

export { PeopleWeekBoard };
