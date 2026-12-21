// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Logic and styling shared by the people views (Board, Matrix, Capacity, the
 * Working-hours editor). The shift ladders here are BUSINESS rules — every
 * view must resolve a person-day the same way or the boards disagree about
 * the same person.
 */

import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useMemo } from "react";

/** How a person fits a station's gated abilities. */
export type AbilityFit =
  | { kind: "open" }
  | { kind: "qualified" }
  | { kind: "missing"; missing: string[] };

/** The pickers' group headings for how a person fits a station. */
export function useFitLabels() {
  const { t } = useLingui();
  return {
    qualified: t`Qualified`,
    open: t`Available`,
    missing: t`Not qualified`,
    needs: (missing: string[]) => {
      const abilities = missing.join(", ");
      return t`Needs ${abilities}`;
    }
  };
}

/**
 * Qualification for the pickers' ranking — advisory, the server decides what
 * an assignment allows. Qualified = an ability row not expiring by `onDate`
 * (expiring that day = not qualified, as in the scheduler and MES). Only
 * gated stations get a verdict; an open station is `open`.
 */
export function useAbilityFit({
  requiredAbilities,
  employeeAbilities,
  onDate
}: {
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
  onDate: string;
}) {
  return useMemo(() => {
    const qualified = new Map<string, Set<string>>();
    for (const row of employeeAbilities) {
      if (row.expiresAt && row.expiresAt.slice(0, 10) <= onDate) continue;
      const set = qualified.get(row.employeeId) ?? new Set<string>();
      set.add(row.abilityId);
      qualified.set(row.employeeId, set);
    }
    const required = new Map<string, Map<string, string>>();
    for (const row of requiredAbilities) {
      const byId = required.get(row.workCenterId) ?? new Map<string, string>();
      byId.set(row.abilityId, row.abilityName);
      required.set(row.workCenterId, byId);
    }
    const missingAbilitiesFor = (employeeId: string, workCenterId: string) => {
      const gates = required.get(workCenterId);
      if (!gates) return [];
      const has = qualified.get(employeeId);
      return [...gates]
        .filter(([abilityId]) => !has?.has(abilityId))
        .map(([, name]) => name);
    };
    const fitFor = (employeeId: string, workCenterId: string): AbilityFit => {
      if (!required.has(workCenterId)) return { kind: "open" };
      const missing = missingAbilitiesFor(employeeId, workCenterId);
      return missing.length > 0
        ? { kind: "missing", missing }
        : { kind: "qualified" };
    };
    return { missingAbilitiesFor, fitFor };
  }, [requiredAbilities, employeeAbilities, onDate]);
}

/** Inputs of the shift-hours ladder, as the people loader ships them. */
export type ShiftHoursLadder = {
  shiftHoursById: Record<string, number>;
  employeeShiftHours: Record<string, number>;
  defaultShiftHours: number;
};

/**
 * The shift-hours ladder: the given shift → the person's own shift
 * (employeeShift) → the most-common shift length at the location.
 */
export function ladderShiftHours(
  shiftId: string | null | undefined,
  employeeId: string,
  ladder: ShiftHoursLadder
): number {
  return (
    (shiftId ? ladder.shiftHoursById[shiftId] : undefined) ??
    ladder.employeeShiftHours[employeeId] ??
    ladder.defaultShiftHours
  );
}

/** Explicit split-day hours win; otherwise the shift-hours ladder. */
export function assignmentHours(
  assignment: {
    hours?: number | null;
    shiftId: string | null;
    employeeId: string;
  },
  ladder: ShiftHoursLadder
): number {
  return (
    assignment.hours ??
    ladderShiftHours(assignment.shiftId, assignment.employeeId, ladder)
  );
}

/** One side (start OR end) of the shift-time ladder. */
export type ShiftTimeLadder = {
  byShift: Record<string, string>;
  byEmployee: Record<string, string>;
  fallback: string | null;
};

/** Same ladder as hours, for a "HH:MM" wall-clock time. */
export function ladderShiftTime(
  shiftId: string | null | undefined,
  employeeId: string,
  ladder: ShiftTimeLadder
): string | null {
  return (
    (shiftId ? ladder.byShift[shiftId] : undefined) ??
    ladder.byEmployee[employeeId] ??
    ladder.fallback
  );
}

/**
 * Does this assignment belong to the shift being filtered by? The assignment's
 * own stamped shift wins; a shift-less row (created under "All shifts", or
 * before the person had an `employeeShift`) falls back to the person's own
 * shift — the same ladder the hours resolve through, so the filter can never
 * hide a row whose hours it would attribute to that shift.
 */
export function assignmentMatchesShift(
  assignment: { shiftId: string | null; employeeId: string },
  shiftId: string | null,
  employeeShiftId: Record<string, string>
): boolean {
  if (!shiftId) return true;
  return (
    (assignment.shiftId ?? employeeShiftId[assignment.employeeId]) === shiftId
  );
}

/**
 * The rows the day editor opens with: every row of the person's day whose
 * effective shift is the one its save is scoped to (null = every row), at any
 * station. `setPeopleDay` deletes the rows of that scope it is not sent, so
 * the editor must see each of them, whatever the page's shift or department
 * filter hides.
 */
export function editorDayRows<
  T extends { employeeId: string; date: string; shiftId: string | null }
>(
  rows: T[],
  employeeId: string,
  date: string,
  shiftId: string | null,
  employeeShiftId: Record<string, string>
): T[] {
  return rows.filter(
    (row) =>
      row.employeeId === employeeId &&
      row.date === date &&
      assignmentMatchesShift(row, shiftId, employeeShiftId)
  );
}

/**
 * Overtime is one value for the DAY, stamped on each of the day's rows —
 * take the max, never the sum, or a split person's overtime multiplies.
 */
export function dayOvertime(rows: { overtimeHours?: number | null }[]): number {
  return rows.reduce((max, row) => Math.max(max, row.overtimeHours ?? 0), 0);
}

/** `${employeeId}:${date}` membership set for absence checks. */
export function buildAbsentSet(
  absences: { employeeId: string; date: string }[]
): Set<string> {
  return new Set(
    absences.map((absence) => `${absence.employeeId}:${absence.date}`)
  );
}

/** "8" / "7.5" — whole hours without a trailing ".0". */
export function formatHours(hours: number): string {
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

export const STICKY_HEADER =
  "sticky top-0 z-10 bg-card shadow-[0_1px_0_0_hsl(var(--border))]";
export const STICKY_FIRST_COL = "sticky left-0 z-[1] bg-card";

/** Sortable column id of the Unassigned pool on the people board. */
export const UNASSIGNED = "unassigned";

export type PeopleEmployee = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
};

export type PeopleAssignment = {
  id: string;
  workCenterId: string;
  employeeId: string;
  shiftId: string | null;
  note: string | null;
  date: string;
  overtimeHours: number;
  /** partial-day hours at this station; null = the whole shift */
  hours: number | null;
};

export type PeopleAbsence = {
  id: string;
  employeeId: string;
  shiftId: string | null;
  note: string | null;
  date: string;
};

/** Who a station row is, for the roster search to find. */
export type Searchable = { name: string | null; abilities: string[] };

/** Everyone at a station, once each, for the board search to count. */
export function placedPeople<K>(
  columns: Map<
    K,
    { employee: { id: string; name: string | null }; abilities: string[] }[]
  >,
  poolKey: K
): Searchable[] {
  const byEmployee = new Map<string, Searchable>();
  for (const [key, items] of columns) {
    if (key === poolKey) continue;
    for (const item of items)
      byEmployee.set(item.employee.id, {
        name: item.employee.name,
        abilities: item.abilities
      });
  }
  return [...byEmployee.values()];
}

/** Name or skill contains the (lower-cased) query. */
export function matchesRoster(
  query: string,
  name: string | null,
  abilities: string[]
) {
  return (
    !query ||
    (name ?? "").toLowerCase().includes(query) ||
    abilities.some((ability) => ability.toLowerCase().includes(query))
  );
}

export type PickerOption = {
  id: string;
  label: string;
  /** extra text cmdk matches on (skills, station names) */
  keywords?: string[];
  detail?: string;
  /** right-aligned fact: "4.5h free", "3 / 12h" */
  aside?: string;
  leading?: ReactNode;
  /** good = qualified for a gated station, warn = not qualified */
  tone?: "good" | "warn";
};

export type PickerGroup = { heading: string; options: PickerOption[] };

/**
 * Ranked groups for a picker: qualified first, then open (no gate), then not
 * qualified with what's missing. `compare` orders within a group.
 */
export function groupByFit<T extends PickerOption>(
  entries: { option: T; fit: AbilityFit }[],
  labels: {
    qualified: string;
    open: string;
    missing: string;
    needs: (missing: string[]) => string;
  },
  compare: (a: T, b: T) => number
): PickerGroup[] {
  const qualified: T[] = [];
  const open: T[] = [];
  const missing: T[] = [];
  for (const { option, fit } of entries) {
    if (fit.kind === "qualified") qualified.push({ ...option, tone: "good" });
    else if (fit.kind === "open") open.push(option);
    else
      missing.push({
        ...option,
        tone: "warn",
        detail: labels.needs(fit.missing)
      });
  }
  return [
    { heading: labels.qualified, options: qualified.sort(compare) },
    { heading: labels.open, options: open.sort(compare) },
    { heading: labels.missing, options: missing.sort(compare) }
  ];
}
