// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, ClientOnly, toast } from "@carbon/react";
import { formatTimeOfDay } from "@carbon/utils/date";
import type {
  DragEndEvent,
  DragOverEvent,
  DragStartEvent
} from "@dnd-kit/core";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import { useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LuPlus } from "react-icons/lu";
import { useFetchers, useSubmit } from "react-router";
import { EmployeeAvatar } from "~/components";
import { usePermissions } from "~/hooks";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import {
  ALWAYS_MEASURE_DROPPABLES,
  MOUSE_SENSOR_OPTIONS,
  SORTABLE_KEYBOARD_SENSOR_OPTIONS,
  TOUCH_SENSOR_OPTIONS
} from "~/utils/drag-sensors";
import { path } from "~/utils/path";
import { hasDraggableData } from "../Kanban/utils";
import type {
  CardEditorContext,
  CardHandlers,
  PeopleCardItem
} from "./PeopleCard";
import { cardId, PeopleCard } from "./PeopleCard";
import { PeopleHoursModal } from "./PeopleHoursModal";
import type { PickerGroup } from "./PeoplePicker";
import { PeoplePicker } from "./PeoplePicker";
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
  UNASSIGNED
} from "./peopleShared";
import type { DragFit } from "./PeopleStation";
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
        ["assign", "unassign"].includes(String(fetcher.formData.get("intent")))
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

  const [activeItem, setActiveItem] = useState<PeopleCardItem | null>(null);
  // the column under the pointer, so tiles can preview the drop
  const [overColumnId, setOverColumnId] = useState<string | null>(null);
  // one picker open at a time: a station's people list, or a person's stations
  const [picker, setPicker] = useState<
    { kind: "station"; id: string } | { kind: "person"; key: string } | null
  >(null);
  const hoursEditor = useDrawerItem<PeopleCardItem>();
  const editorItem = hoursEditor.item;
  // a completed drag still fires a click on the source card — swallow it
  const recentDragRef = useRef(false);

  const sensors = useSensors(
    // mouse: a few px of travel starts a drag, less is a click (opens the
    // editor). touch: press-and-hold drags, so a swipe still scrolls the lists
    useSensor(MouseSensor, MOUSE_SENSOR_OPTIONS),
    useSensor(TouchSensor, TOUCH_SENSOR_OPTIONS),
    useSensor(KeyboardSensor, SORTABLE_KEYBOARD_SENSOR_OPTIONS)
  );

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

  // qualification = has an ability row ∧ not expired
  const qualifiedAbilitiesByEmployee = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const today = date;
    for (const row of employeeAbilities) {
      // Expiring today = not qualified today, as in the scheduler and MES.
      if (row.expiresAt && row.expiresAt.slice(0, 10) <= today) continue;
      const set = map.get(row.employeeId) ?? new Set<string>();
      set.add(row.abilityId);
      map.set(row.employeeId, set);
    }
    return map;
  }, [employeeAbilities, date]);

  const requiredByWorkCenter = useMemo(() => {
    const map = new Map<string, { abilityId: string; abilityName: string }[]>();
    for (const row of requiredAbilities) {
      const list = map.get(row.workCenterId) ?? [];
      if (!list.some((a) => a.abilityId === row.abilityId)) {
        list.push({ abilityId: row.abilityId, abilityName: row.abilityName });
      }
      map.set(row.workCenterId, list);
    }
    return map;
  }, [requiredAbilities]);

  const missingAbilitiesFor = (employeeId: string, workCenterId: string) => {
    const required = requiredByWorkCenter.get(workCenterId) ?? [];
    if (required.length === 0) return [];
    const qualified = qualifiedAbilitiesByEmployee.get(employeeId);
    return required
      .filter((a) => !qualified?.has(a.abilityId))
      .map((a) => a.abilityName);
  };

  // drag preview: only gated stations get a verdict — tinting every open
  // station "ok" would drown the stations where it matters
  const fitFor = (employeeId: string, workCenterId: string): DragFit => {
    if ((requiredByWorkCenter.get(workCenterId) ?? []).length === 0) {
      return { kind: "open" };
    }
    const missing = missingAbilitiesFor(employeeId, workCenterId);
    return missing.length > 0
      ? { kind: "missing", missing }
      : { kind: "qualified" };
  };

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
    requiredByWorkCenter,
    qualifiedAbilitiesByEmployee,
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

  const submitIntent = (payload: Record<string, string>) => {
    submit(payload, {
      method: "post",
      action: path.to.priorityPeopleUpdate,
      navigate: false,
      fetcherKey: `people:${payload.employeeId ?? payload.id ?? "board"}`
    });
  };

  // Stamp new rows with the PERSON's own shift only — never the active filter
  // shift, which is a view scope, not a fact about the person. A shift-less
  // person's rows stay unstamped and resolve through the ladder.
  const shiftForEmployee = (employeeId: string) =>
    employeeShiftId[employeeId] ?? null;

  // a column id directly, or the column of the card under the pointer
  function columnOf(over: DragEndEvent["over"]): string | null {
    if (!over || !hasDraggableData(over)) return null;
    const overData = over.data.current;
    if (overData?.type === "column") return String(over.id);
    if (overData?.type === "item") {
      const overItem = overData.item as unknown as PeopleCardItem;
      return overItem.assignment?.workCenterId ?? UNASSIGNED;
    }
    return null;
  }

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

  function onDragOver(event: DragOverEvent) {
    setOverColumnId(columnOf(event.over));
  }

  function onDragStart(event: DragStartEvent) {
    if (!hasDraggableData(event.active)) return;
    const data = event.active.data.current;
    if (data?.type === "item") {
      recentDragRef.current = true;
      setActiveItem(data.item as unknown as PeopleCardItem);
    }
  }

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    setActiveItem(null);
    setOverColumnId(null);
    // let this drag's trailing click pass before re-enabling tap-to-open
    setTimeout(() => {
      recentDragRef.current = false;
    }, 0);
    if (!over || isDisabled) return;
    if (!hasDraggableData(active)) return;

    const activeData = active.data.current;
    if (activeData?.type !== "item") return;
    const item = activeData.item as unknown as PeopleCardItem;

    const targetColumnId = columnOf(over);
    if (!targetColumnId) return;

    const currentColumnId = item.assignment?.workCenterId ?? UNASSIGNED;
    if (targetColumnId === currentColumnId) return;

    if (targetColumnId === UNASSIGNED) {
      if (item.assignment) {
        submitIntent({
          intent: "unassign",
          id: item.assignment.id,
          employeeId: item.employee.id
        });
      }
      return;
    }

    if (item.assignment) {
      // dropping an assigned card on another station always MOVES it —
      // splitting is done on the card (hours chip) + the free-hours pool
      submitIntent({
        intent: "move",
        id: item.assignment.id,
        employeeId: item.employee.id,
        workCenterId: targetColumnId
      });
      const employeeName = item.employee.name ?? "";
      const targetName =
        workCenters.find((wc) => wc.id === targetColumnId)?.name ?? "";
      toast.success(t`Moved ${employeeName} to ${targetName}`);
      return;
    }

    assignFromPool(item, targetColumnId);
  }

  // a person still to place opens "Assign to…"; anyone already placed (or
  // absent) opens their day in the hours editor
  const isPlaceable = (item: PeopleCardItem) =>
    !item.assignment && !item.isAbsent && !item.bookedElsewhere;
  const cardHandlers: CardHandlers = {
    onOpen: (item: PeopleCardItem) => {
      if (recentDragRef.current) return;
      if (isPlaceable(item) && !isDisabled) {
        setPicker({ kind: "person", key: cardId(item) });
      } else {
        hoursEditor.open(item);
      }
    }
  };

  const poolItems = itemsByColumn.get(UNASSIGNED) ?? [];
  const staffedHoursAt = (workCenterId: string) =>
    (itemsByColumn.get(workCenterId) ?? []).reduce(
      (sum, item) => sum + (item.displayHours ?? 0),
      0
    );

  // station -> people, best fit first. Built only for the open picker.
  const peopleGroupsFor = (workCenterId: string): PickerGroup[] => {
    type Option = PickerGroup["options"][number] & { sortKey: string };
    const good: Option[] = [];
    const warn: Option[] = [];
    const gated = (requiredByWorkCenter.get(workCenterId) ?? []).length > 0;
    for (const item of poolItems) {
      if (!isPlaceable(item) && item.freeHours == null) continue;
      if (item.isAbsent || item.bookedElsewhere) continue;
      const missing = missingAbilitiesFor(item.employee.id, workCenterId);
      const option = {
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
        detail:
          missing.length > 0
            ? t`Needs ${missing.join(", ")}`
            : item.abilities.join(" · ") || undefined,
        sortKey: `${item.dayStartTime ?? "99"} ${item.employee.name ?? ""}`,
        aside:
          item.freeHours != null
            ? t`${formatHours(item.freeHours)}h free`
            : item.dayStartTime
              ? formatTimeOfDay(item.dayStartTime, locale)
              : undefined,
        tone:
          missing.length > 0
            ? ("warn" as const)
            : gated
              ? ("good" as const)
              : undefined
      };
      (missing.length > 0 ? warn : good).push(option);
    }
    // by shift start, then name — the shift you're staffing reads as a block
    const byShift = (a: Option, b: Option) =>
      a.sortKey.localeCompare(b.sortKey);
    return [
      {
        heading: gated ? t`Qualified` : t`Available`,
        options: good.sort(byShift)
      },
      { heading: t`Not qualified`, options: warn.sort(byShift) }
    ];
  };

  // person -> stations: qualified gated first, then open, then not qualified;
  // within each, the biggest shortfall against required hours first
  const stationGroupsFor = (item: PeopleCardItem): PickerGroup[] => {
    const qualified: (PickerGroup["options"][number] & { gap: number })[] = [];
    const open: typeof qualified = [];
    const warn: typeof qualified = [];
    for (const workCenter of workCenters) {
      const fit = fitFor(item.employee.id, workCenter.id);
      const required = requiredHoursByWorkCenter[workCenter.id] ?? 0;
      const staffed = staffedHoursAt(workCenter.id);
      const option = {
        id: workCenter.id,
        label: workCenter.name,
        gap: required - staffed,
        aside:
          required > 0
            ? `${formatHours(staffed)} / ${formatHours(required)}h`
            : undefined,
        detail:
          fit.kind === "missing"
            ? t`Needs ${fit.missing.join(", ")}`
            : required > staffed
              ? t`Short ${formatHours(required - staffed)}h`
              : staffed > 0
                ? t`${formatHours(staffed)}h staffed`
                : t`Nobody yet`,
        tone:
          fit.kind === "missing"
            ? ("warn" as const)
            : fit.kind === "qualified"
              ? ("good" as const)
              : undefined
      };
      (fit.kind === "missing"
        ? warn
        : fit.kind === "qualified"
          ? qualified
          : open
      ).push(option);
    }
    const byNeed = (a: { gap: number; label: string }, b: typeof a) =>
      b.gap - a.gap || a.label.localeCompare(b.label);
    return [
      { heading: t`Qualified`, options: qualified.sort(byNeed) },
      { heading: t`Stations`, options: open.sort(byNeed) },
      { heading: t`Not qualified`, options: warn.sort(byNeed) }
    ];
  };

  const closePicker = (open: boolean) => {
    if (!open) setPicker(null);
  };

  const wrapPoolCard = (item: PeopleCardItem, card: ReactNode) => {
    const key = cardId(item);
    if (picker?.kind !== "person" || picker.key !== key) return card;
    return (
      <PeoplePicker
        open
        onOpenChange={closePicker}
        anchor={card}
        side="right"
        placeholder={t`Assign ${item.employee.name ?? ""} to…`}
        groups={stationGroupsFor(item)}
        onSelect={(workCenterId) => {
          assignFromPool(item, workCenterId);
          const target =
            workCenters.find((wc) => wc.id === workCenterId)?.name ?? "";
          toast.success(t`Assigned ${item.employee.name ?? ""} to ${target}`);
        }}
        footer={{
          label: t`Edit hours or split the day…`,
          onSelect: () => hoursEditor.open(item)
        }}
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
    <DndContext
      sensors={sensors}
      // both panes scroll independently, so droppable rects must be
      // re-measured while dragging (cached rects drift as they scroll)
      measuring={ALWAYS_MEASURE_DROPPABLES}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setActiveItem(null);
        setOverColumnId(null);
        setTimeout(() => {
          recentDragRef.current = false;
        }, 0);
      }}
    >
      <div className="flex h-full w-full overflow-hidden max-md:flex-col">
        <PeoplePool
          items={itemsByColumn.get(UNASSIGNED) ?? []}
          isDisabled={isDisabled}
          editor={editor}
          cardHandlers={cardHandlers}
          isOver={activeItem !== null && overColumnId === UNASSIGNED}
          wrapCard={wrapPoolCard}
        />
        <div className="min-h-0 flex-1 overflow-y-auto bg-muted/30">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] content-start gap-3 p-3">
            {workCenters.map((workCenter) => (
              <PeopleStation
                key={workCenter.id}
                id={workCenter.id}
                name={workCenter.name}
                requiredHours={requiredHoursByWorkCenter[workCenter.id] ?? 0}
                items={itemsByColumn.get(workCenter.id) ?? []}
                isDisabled={isDisabled}
                editor={editor}
                cardHandlers={cardHandlers}
                isOver={overColumnId === workCenter.id}
                assignSlot={assignSlotFor(
                  workCenter.id,
                  (itemsByColumn.get(workCenter.id) ?? []).length === 0
                )}
                dragFit={
                  activeItem
                    ? fitFor(activeItem.employee.id, workCenter.id)
                    : null
                }
              />
            ))}
          </div>
        </div>
      </div>

      <ClientOnly fallback={null}>
        {() =>
          createPortal(
            <DragOverlay>
              {activeItem && (
                <PeopleCard
                  item={activeItem}
                  editor={editor}
                  isOverlay
                  isDisabled
                  {...cardHandlers}
                />
              )}
            </DragOverlay>,
            document.body
          )
        }
      </ClientOnly>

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
    </DndContext>
  );
};

export { PeopleBoard };
