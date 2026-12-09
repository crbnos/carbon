// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
import { formatTimeOfDay } from "@carbon/utils/date";
import { useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import {
  LuArrowRightLeft,
  LuClock,
  LuEllipsis,
  LuPlus,
  LuUserMinus
} from "react-icons/lu";
import { useFetchers, useSubmit } from "react-router";
import { EmployeeAvatar } from "~/components";
import { usePermissions } from "~/hooks";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import { path } from "~/utils/path";
import { BoardSplit, placedPeople } from "./PeopleBoardLayout";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId } from "./PeopleCard";
import { PeopleHoursModal } from "./PeopleHoursModal";
import type { PickerGroup } from "./PeoplePicker";
import { groupByFit, PeoplePicker } from "./PeoplePicker";
import { PeoplePool } from "./PeoplePool";
import type {
  PeopleAbsence,
  PeopleAssignment,
  PeopleEmployee
} from "./peopleShared";
import {
  assignmentHours,
  assignmentMatchesShift,
  dayOvertime,
  editorDayRows,
  ladderShiftHours,
  formatHours,
  ladderShiftTime,
  UNASSIGNED,
  useAbilityFit
} from "./peopleShared";
import { PeopleStation } from "./PeopleStation";

export type {
  PeopleAbsence,
  PeopleAssignment,
  PeopleEmployee
} from "./peopleShared";

type PeopleBoardProps = {
  date: string;
  shiftId: string | null;
  locationId: string;
  locationTimeZone?: string;
  employees: PeopleEmployee[];
  workCenters: { id: string; name: string }[];
  assignments: PeopleAssignment[];
  /**
   * Every row at the location on the date, whatever the shift and department
   * filters hide. Not drawn: the free-hours pool counts the hidden stations,
   * and the day editor opens with the whole day its save reconciles.
   */
  dayAssignments: PeopleAssignment[];
  /** Every station at the location, for the day editor's rows. */
  allWorkCenters?: { id: string; name: string }[];
  absences: PeopleAbsence[];
  requiredAbilities: {
    workCenterId: string;
    abilityId: string;
    abilityName: string;
  }[];
  /** operation-hours each work center needs on the board's date (demand) */
  requiredHoursByWorkCenter: Record<string, number>;
  employeeAbilities: {
    employeeId: string;
    abilityId: string;
    expiresAt: string | null;
  }[];
  /** employeeId → their qualified ability names, for the card badges */
  employeeAbilityNames: Record<string, string[]>;
  shiftHoursById: Record<string, number>;
  employeeShiftHours: Record<string, number>;
  defaultShiftHours: number;
  shiftStartById: Record<string, string>;
  shiftEndById: Record<string, string>;
  employeeShiftStart: Record<string, string>;
  employeeShiftEnd: Record<string, string>;
  /** each person's own shift — what new assignments get stamped with */
  employeeShiftId: Record<string, string>;
  defaultShiftStart: string;
  defaultShiftEnd: string | null;
};

// Optimistic board state from in-flight assign/unassign fetchers
function usePendingMoves() {
  type PendingFetcher = ReturnType<typeof useFetchers>[number] & {
    formData: FormData;
  };
  return useFetchers()
    .filter((fetcher): fetcher is PendingFetcher => {
      return (
        fetcher.formAction === path.to.priorityPeopleUpdate &&
        fetcher.formData != null &&
        ["assign", "unassign", "move"].includes(
          String(fetcher.formData.get("intent"))
        )
      );
    })
    .map((fetcher) => ({
      intent: String(fetcher.formData.get("intent")),
      id: String(fetcher.formData.get("id") ?? ""),
      employeeId: String(fetcher.formData.get("employeeId")),
      workCenterId: String(fetcher.formData.get("workCenterId") ?? ""),
      hours: fetcher.formData.get("hours")
    }));
}

const PeopleBoard = ({
  date,
  shiftId,
  locationId,
  locationTimeZone,
  employees,
  workCenters,
  assignments,
  dayAssignments,
  allWorkCenters,
  absences,
  requiredAbilities,
  requiredHoursByWorkCenter,
  employeeAbilities,
  employeeAbilityNames,
  shiftHoursById,
  employeeShiftHours,
  defaultShiftHours,
  shiftStartById,
  shiftEndById,
  employeeShiftStart,
  employeeShiftEnd,
  employeeShiftId,
  defaultShiftStart,
  defaultShiftEnd
}: PeopleBoardProps) => {
  const { t } = useLingui();
  const { locale } = useLocale();
  const permissions = usePermissions();
  const submit = useSubmit();
  const isDisabled = !permissions.has({
    "production.resourcePlanning": "Edit"
  });

  // one picker open at a time: a station's people, a person's stations, or
  // where to move an assigned card
  const [picker, setPicker] = useState<
    | { kind: "station"; id: string }
    | { kind: "person"; key: string }
    | { kind: "move"; key: string }
    | null
  >(null);
  const hoursEditor = useDrawerItem<PeopleCardItem>();
  const editorItem = hoursEditor.item;
  const pendingMoves = usePendingMoves();

  const hoursLadder = { shiftHoursById, employeeShiftHours, defaultShiftHours };
  const effectiveHours = (assignment: PeopleAssignment) =>
    assignmentHours(assignment, hoursLadder);
  const baseShiftHoursFor = (employeeId: string) =>
    ladderShiftHours(shiftId, employeeId, hoursLadder);

  // employeeId -> ALL their rows for the day (split days = several rows)
  const assignmentsByEmployee = useMemo(() => {
    const map = new Map<string, PeopleAssignment[]>();
    for (const assignment of assignments) {
      const list = map.get(assignment.employeeId);
      if (list) list.push(assignment);
      else map.set(assignment.employeeId, [assignment]);
    }
    // optimistic: a plain full-shift assign replaces the person's rows
    for (const move of pendingMoves) {
      if (move.intent === "assign" && !move.hours) {
        map.set(move.employeeId, [
          {
            id: `pending:${move.employeeId}`,
            workCenterId: move.workCenterId,
            employeeId: move.employeeId,
            shiftId: employeeShiftId[move.employeeId] ?? null,
            note: null,
            date,
            overtimeHours: 0,
            hours: null
          }
        ]);
      } else if (move.intent === "assign") {
        // a remainder adds its hours where the server will: onto the
        // person's row at that station, else a new row
        const added = Number(move.hours);
        const rows = map.get(move.employeeId) ?? [];
        const same = rows.find((row) => row.workCenterId === move.workCenterId);
        map.set(
          move.employeeId,
          same
            ? rows.map((row) =>
                row === same && row.hours !== null
                  ? { ...row, hours: Number(row.hours) + added }
                  : row
              )
            : [
                ...rows,
                {
                  id: `pending:${move.employeeId}:${move.workCenterId}`,
                  workCenterId: move.workCenterId,
                  employeeId: move.employeeId,
                  shiftId: employeeShiftId[move.employeeId] ?? null,
                  note: null,
                  date,
                  overtimeHours: 0,
                  hours: added
                }
              ]
        );
      } else if (move.intent === "move") {
        const rows = map.get(move.employeeId);
        if (rows) {
          map.set(
            move.employeeId,
            rows.map((row) =>
              row.id === move.id
                ? { ...row, workCenterId: move.workCenterId }
                : row
            )
          );
        }
      } else if (move.intent === "unassign") {
        // only the row being removed — a split person keeps their others
        const kept = (map.get(move.employeeId) ?? []).filter(
          (row) => row.id !== move.id
        );
        if (kept.length > 0) map.set(move.employeeId, kept);
        else map.delete(move.employeeId);
      }
    }
    return map;
  }, [assignments, pendingMoves, employeeShiftId, date]);

  // employeeId -> the page shift's rows at stations the department filter hides
  const elsewhereByEmployee = useMemo(() => {
    const shown = new Set(workCenters.map((workCenter) => workCenter.id));
    const map = new Map<string, PeopleAssignment[]>();
    for (const row of dayAssignments) {
      if (shown.has(row.workCenterId)) continue;
      if (!assignmentMatchesShift(row, shiftId, employeeShiftId)) continue;
      const list = map.get(row.employeeId);
      if (list) list.push(row);
      else map.set(row.employeeId, [row]);
    }
    return map;
  }, [dayAssignments, workCenters, shiftId, employeeShiftId]);

  const absenceByEmployee = useMemo(() => {
    const map = new Map<string, PeopleAbsence>();
    for (const absence of absences) {
      map.set(absence.employeeId, absence);
    }
    return map;
  }, [absences]);

  const { missingAbilitiesFor, fitFor } = useAbilityFit({
    requiredAbilities,
    employeeAbilities,
    onDate: date
  });

  const itemsByColumn = useMemo(() => {
    const map = new Map<string, PeopleCardItem[]>();
    map.set(UNASSIGNED, []);
    for (const workCenter of workCenters) {
      map.set(workCenter.id, []);
    }
    const dayRowsFor = (rows: PeopleAssignment[]) =>
      rows.map((row) => ({
        workCenterId: row.workCenterId,
        hours: row.hours
      }));
    const dayStartFor = (employeeId: string, rows: PeopleAssignment[]) =>
      ladderShiftTime(rows[0]?.shiftId, employeeId, {
        byShift: shiftStartById,
        byEmployee: employeeShiftStart,
        fallback: defaultShiftStart
      });
    const dayEndFor = (employeeId: string, rows: PeopleAssignment[]) =>
      ladderShiftTime(rows[0]?.shiftId, employeeId, {
        byShift: shiftEndById,
        byEmployee: employeeShiftEnd,
        fallback: defaultShiftEnd
      });
    const presentAbsentees: PeopleCardItem[] = [];
    for (const employee of employees) {
      const absence = absenceByEmployee.get(employee.id) ?? null;
      const rows = assignmentsByEmployee.get(employee.id) ?? [];
      // the page shift's whole day, the stations the department hides included
      const wholeDay = [
        ...rows,
        ...(elsewhereByEmployee.get(employee.id) ?? [])
      ];
      const dayRows = dayRowsFor(wholeDay);
      const overtimeForDay = dayOvertime(wholeDay);
      const baseHours = baseShiftHoursFor(employee.id);
      const dayStartTime = dayStartFor(employee.id, wholeDay);
      const dayEndTime = dayEndFor(employee.id, wholeDay);
      // day-scoped note (setPeopleDay writes it to every row)
      const note = wholeDay.find((row) => row.note)?.note ?? null;
      const abilities = employeeAbilityNames[employee.id] ?? [];

      // Absent people always sit (grayed) at the bottom of Unassigned — their
      // assignment rows survive so clearing the absence restores the station.
      if (absence !== null) {
        presentAbsentees.push({
          employee,
          assignment: rows[0] ?? null,
          isAbsent: true,
          absenceId: absence.id,
          missingAbilities: [],
          abilities,
          freeHours: null,
          displayHours: null,
          dayRows,
          overtimeHours: overtimeForDay,
          baseHours,
          dayStartTime,
          dayEndTime,
          note
        });
        continue;
      }

      // one card PER ASSIGNMENT — a split person appears in several columns
      for (const row of rows) {
        if (!map.has(row.workCenterId)) continue;
        map.get(row.workCenterId)!.push({
          employee,
          assignment: row,
          isAbsent: false,
          absenceId: null,
          missingAbilities: missingAbilitiesFor(employee.id, row.workCenterId),
          abilities,
          freeHours: null,
          displayHours: Math.round(effectiveHours(row) * 100) / 100,
          dayRows,
          overtimeHours: overtimeForDay,
          baseHours,
          dayStartTime,
          dayEndTime,
          note
        });
      }

      // the Unassigned pool = people with free hours: nobody scheduled yet
      // (plain card) or a partially-allocated remainder ("Xh free"). Hours at
      // stations a department filter hides count too: dropping a plain card
      // replaces the person's whole day, those rows included.
      const poolCard: PeopleCardItem = {
        employee,
        assignment: null,
        isAbsent: false,
        absenceId: null,
        missingAbilities: [],
        abilities,
        freeHours: null,
        displayHours: null,
        dayRows,
        overtimeHours: overtimeForDay,
        baseHours,
        dayStartTime,
        dayEndTime,
        note
      };
      if (wholeDay.length === 0) {
        map.get(UNASSIGNED)!.push(poolCard);
      } else {
        // a whole-shift row leaves nothing free
        const free = wholeDay.every((row) => row.hours != null)
          ? baseShiftHoursFor(employee.id) -
            wholeDay.reduce((sum, row) => sum + effectiveHours(row), 0)
          : 0;
        if (free > 0.01) {
          map.get(UNASSIGNED)!.push({
            ...poolCard,
            freeHours: Math.round(free * 100) / 100,
            bookedElsewhere: false
          });
        } else if (rows.length === 0) {
          // booked in full at stations the department filter hides: still on
          // the board, so the filter never hides a person
          map.get(UNASSIGNED)!.push({ ...poolCard, bookedElsewhere: true });
        }
      }
    }
    map.get(UNASSIGNED)!.push(...presentAbsentees);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    employees,
    workCenters,
    assignmentsByEmployee,
    elsewhereByEmployee,
    absenceByEmployee,
    missingAbilitiesFor,
    shiftHoursById,
    employeeShiftHours,
    defaultShiftHours,
    shiftStartById,
    shiftEndById,
    employeeShiftStart,
    employeeShiftEnd,
    defaultShiftStart,
    defaultShiftEnd,
    shiftId,
    employeeAbilityNames
  ]);

  const submitIntent = (
    payload: Record<string, string>,
    fetcherKey = `people:${payload.employeeId ?? payload.id ?? "board"}`
  ) => {
    submit(payload, {
      method: "post",
      action: path.to.priorityPeopleUpdate,
      navigate: false,
      fetcherKey
    });
  };

  // Stamp new rows with the PERSON's own shift only — never the active filter
  // shift, which is a view scope, not a fact about the person. A shift-less
  // person's rows stay unstamped and resolve through the ladder.
  const shiftForEmployee = (employeeId: string) =>
    employeeShiftId[employeeId] ?? null;

  // pool card: fresh person = whole shift; remainder card = its free hours
  function assignFromPool(item: PeopleCardItem, workCenterId: string) {
    const assignShiftId = shiftForEmployee(item.employee.id);
    submitIntent({
      intent: "assign",
      employeeId: item.employee.id,
      workCenterId,
      locationId,
      date,
      ...(assignShiftId ? { shiftId: assignShiftId } : {}),
      ...(item.freeHours != null ? { hours: String(item.freeHours) } : {})
    });
  }

  const stationNameOf = (workCenterId: string) =>
    workCenters.find((wc) => wc.id === workCenterId)?.name ?? "";

  function moveAssignment(item: PeopleCardItem, workCenterId: string) {
    if (!item.assignment) return;
    submitIntent({
      intent: "move",
      id: item.assignment.id,
      employeeId: item.employee.id,
      workCenterId
    });
    const employee = item.employee.name ?? "";
    const station = stationNameOf(workCenterId);
    toast.success(t`Moved ${employee} to ${station}`);
  }

  // only this row — a split day keeps its other stations
  function unassign(item: PeopleCardItem) {
    if (!item.assignment) return;
    // the confirmation, with Undo, comes from the answer
    // (usePeopleBoardFeedback): it restores what the server removed
    // keyed by the row: a second removal of the same person must not
    // interrupt this one, whose answer carries its Undo
    submitIntent(
      {
        intent: "unassign",
        id: item.assignment.id,
        employeeId: item.employee.id,
        employeeName: item.employee.name ?? ""
      },
      `people-unassign:${item.assignment.id}`
    );
  }

  // a person still to place opens "Assign to…"; anyone already placed (or
  // absent) opens their day in the hours editor
  const isPlaceable = (item: PeopleCardItem) =>
    !item.assignment && !item.isAbsent && !item.bookedElsewhere;
  const cardHandlers: CardHandlers = {
    onOpen: (item: PeopleCardItem) => {
      if (isPlaceable(item) && !isDisabled) {
        setPicker({ kind: "person", key: cardId(item) });
      } else {
        hoursEditor.open(item);
      }
    }
  };

  const poolItems = itemsByColumn.get(UNASSIGNED) ?? [];
  const placed = useMemo(
    () => placedPeople(itemsByColumn, UNASSIGNED),
    [itemsByColumn]
  );
  const staffedHoursAt = (workCenterId: string) =>
    (itemsByColumn.get(workCenterId) ?? []).reduce(
      (sum, item) => sum + (item.displayHours ?? 0),
      0
    );

  const fitLabels = {
    qualified: t`Qualified`,
    open: t`Available`,
    missing: t`Not qualified`,
    needs: (missing: string[]) => {
      const abilities = missing.join(", ");
      return t`Needs ${abilities}`;
    }
  };

  // station -> people still free today, by shift start then name, so the
  // shift you're staffing reads as a block
  const peopleGroupsFor = (workCenterId: string): PickerGroup[] =>
    groupByFit(
      poolItems
        .filter((item) => !item.isAbsent && !item.bookedElsewhere)
        .map((item) => {
          const freeHours =
            item.freeHours != null ? formatHours(item.freeHours) : null;
          return {
            fit: fitFor(item.employee.id, workCenterId),
            option: {
              id: cardId(item),
              label: item.employee.name ?? "",
              keywords: item.abilities,
              sortKey: `${item.dayStartTime ?? "99"} ${item.employee.name ?? ""}`,
              leading: (
                <EmployeeAvatar
                  employeeId={item.employee.id}
                  withName={false}
                  size="xs"
                />
              ),
              detail: item.abilities.join(" · ") || undefined,
              aside:
                freeHours != null
                  ? t`${freeHours}h free`
                  : item.dayStartTime
                    ? formatTimeOfDay(item.dayStartTime, locale)
                    : undefined
            }
          };
        }),
      fitLabels,
      (a, b) => a.sortKey.localeCompare(b.sortKey)
    );

  // person -> stations, the biggest shortfall against required hours first
  const stationGroupsFor = (
    item: PeopleCardItem,
    exclude: Set<string> = new Set()
  ): PickerGroup[] =>
    groupByFit(
      workCenters
        .filter((workCenter) => !exclude.has(workCenter.id))
        .map((workCenter) => {
          const required = requiredHoursByWorkCenter[workCenter.id] ?? 0;
          const staffed = staffedHoursAt(workCenter.id);
          const shortBy = formatHours(required - staffed);
          const staffedHours = formatHours(staffed);
          return {
            fit: fitFor(item.employee.id, workCenter.id),
            option: {
              id: workCenter.id,
              label: workCenter.name,
              gap: required - staffed,
              aside:
                required > 0
                  ? `${formatHours(staffed)} / ${formatHours(required)}h`
                  : undefined,
              detail:
                required > staffed
                  ? t`Short ${shortBy}h`
                  : staffed > 0
                    ? t`${staffedHours}h staffed`
                    : t`Nobody yet`
            }
          };
        }),
      { ...fitLabels, open: t`Stations` },
      (a, b) => b.gap - a.gap || a.label.localeCompare(b.label)
    );

  const closePicker = (open: boolean) => {
    if (!open) setPicker(null);
  };

  const wrapPoolCard = (item: PeopleCardItem, card: ReactNode) => {
    const key = cardId(item);
    if (picker?.kind !== "person" || picker.key !== key) return card;
    const employee = item.employee.name ?? "";
    return (
      <PeoplePicker
        open
        onOpenChange={closePicker}
        anchor={card}
        side="right"
        placeholder={t`Assign ${employee} to…`}
        groups={stationGroupsFor(item)}
        onSelect={(workCenterId) => assignFromPool(item, workCenterId)}
        footer={{
          label: t`Edit hours or split the day…`,
          onSelect: () => hoursEditor.open(item)
        }}
      />
    );
  };

  // assigned card: ⋯ → Move to… (the station picker), Edit hours, Unassign
  const cardActionsFor = (item: PeopleCardItem) => {
    if (isDisabled || !item.assignment) return null;
    const key = cardId(item);
    const name = item.employee.name ?? "";
    const trigger = (
      <IconButton
        aria-label={t`Actions for ${name}`}
        variant="ghost"
        size="sm"
        icon={<LuEllipsis />}
        // hover-revealed for mouse; always shown where there is no hover
        className="text-muted-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 data-[state=open]:opacity-100"
      />
    );
    const menu = (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          // the Move picker anchors here; keep focus from bouncing back
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DropdownMenuItem onSelect={() => setPicker({ kind: "move", key })}>
            <DropdownMenuIcon icon={<LuArrowRightLeft />} />
            {t`Move to…`}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => hoursEditor.open(item)}>
            <DropdownMenuIcon icon={<LuClock />} />
            {t`Edit hours…`}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onSelect={() => unassign(item)}>
            <DropdownMenuIcon icon={<LuUserMinus />} />
            {t`Unassign`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    return menu;
  };

  const wrapStationCard = (item: PeopleCardItem, card: ReactNode) => {
    if (picker?.kind !== "move" || picker.key !== cardId(item)) return card;
    const employee = item.employee.name ?? "";
    return (
      <PeoplePicker
        open
        onOpenChange={closePicker}
        anchor={card}
        placeholder={t`Move ${employee} to…`}
        // their own stations aren't a move
        groups={stationGroupsFor(
          item,
          new Set(item.dayRows.map((row) => row.workCenterId))
        )}
        onSelect={(workCenterId) => moveAssignment(item, workCenterId)}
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
        {t`Assign`}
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
          if (item) assignFromPool(item, workCenterId);
        }}
      />
    );
  };

  const editor: CardEditorContext = {
    date,
    shiftId,
    locationId,
    workCenters: allWorkCenters ?? workCenters
  };

  // The editor saves the person's day in their own shift, so it opens with
  // every row of that shift, not only the ones the filters show.
  const editorShiftId = editorItem
    ? shiftForEmployee(editorItem.employee.id)
    : null;
  const editorRows = editorItem
    ? editorDayRows(
        dayAssignments,
        editorItem.employee.id,
        date,
        editorShiftId,
        employeeShiftId
      )
    : [];

  return (
    <>
      <BoardSplit
        placed={placed}
        roster={
          <PeoplePool
            items={itemsByColumn.get(UNASSIGNED) ?? []}
            isDisabled={isDisabled}
            editor={editor}
            cardHandlers={cardHandlers}
            wrapCard={wrapPoolCard}
          />
        }
      >
        {workCenters.map((workCenter) => (
          <PeopleStation
            key={workCenter.id}
            name={workCenter.name}
            requiredHours={requiredHoursByWorkCenter[workCenter.id] ?? 0}
            items={itemsByColumn.get(workCenter.id) ?? []}
            isDisabled={isDisabled}
            editor={editor}
            cardHandlers={cardHandlers}
            cardActions={cardActionsFor}
            wrapCard={wrapStationCard}
            assignSlot={assignSlotFor(
              workCenter.id,
              (itemsByColumn.get(workCenter.id) ?? []).length === 0
            )}
          />
        ))}
      </BoardSplit>

      {editorItem && (
        <PeopleHoursModal
          open={hoursEditor.isOpen}
          onOpenChange={(open) => {
            if (!open) hoursEditor.close();
          }}
          employeeId={editorItem.employee.id}
          employeeName={editorItem.employee.name}
          date={date}
          shiftId={editorShiftId}
          locationId={locationId}
          locationTimeZone={locationTimeZone}
          workCenters={allWorkCenters ?? workCenters}
          rows={editorRows.map((row) => ({
            workCenterId: row.workCenterId,
            hours: row.hours
          }))}
          note={editorRows.find((row) => row.note)?.note ?? null}
          overtimeHours={dayOvertime(editorRows)}
          baseHours={ladderShiftHours(
            editorShiftId,
            editorItem.employee.id,
            hoursLadder
          )}
          dayStartTime={ladderShiftTime(
            editorRows[0]?.shiftId,
            editorItem.employee.id,
            {
              byShift: shiftStartById,
              byEmployee: employeeShiftStart,
              fallback: defaultShiftStart
            }
          )}
          dayEndTime={ladderShiftTime(
            editorRows[0]?.shiftId,
            editorItem.employee.id,
            {
              byShift: shiftEndById,
              byEmployee: employeeShiftEnd,
              fallback: defaultShiftEnd
            }
          )}
          isAbsent={editorItem.isAbsent}
          absenceId={editorItem.absenceId}
        />
      )}
    </>
  );
};

export { PeopleBoard };
