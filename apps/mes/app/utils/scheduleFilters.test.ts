// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { matchesDates, parseDates, scheduleDates } from "./scheduleFilters";

// Wednesday; the week ends on Sunday.
const bounds = { today: "2026-12-09", weekEnd: "2026-12-13" };

describe("parseDates", () => {
  it.each(scheduleDates)("reads %s", (date) => {
    expect(parseDates(date)).toEqual([date]);
  });

  it("reads several buckets and drops unknown ones", () => {
    expect(parseDates("today,overdue")).toEqual(["today", "overdue"]);
    expect(parseDates("tomorrow,week")).toEqual(["week"]);
  });

  it("reads nothing from a missing or empty value", () => {
    expect(parseDates(null)).toEqual([]);
    expect(parseDates(undefined)).toEqual([]);
    expect(parseDates("")).toEqual([]);
  });
});

describe("matchesDates", () => {
  it("shows under Today an unscheduled card and one that started earlier, and hides one that starts tomorrow", () => {
    expect(matchesDates({}, ["today"], bounds)).toBe(true);
    expect(matchesDates({ startDate: null }, ["today"], bounds)).toBe(true);
    expect(matchesDates({ startDate: "2026-12-07" }, ["today"], bounds)).toBe(
      true
    );
    expect(matchesDates({ startDate: "2026-12-09" }, ["today"], bounds)).toBe(
      true
    );
    expect(matchesDates({ startDate: "2026-12-10" }, ["today"], bounds)).toBe(
      false
    );
  });

  it("shows under This week every card up to Sunday, and hides next week's", () => {
    expect(matchesDates({}, ["week"], bounds)).toBe(true);
    expect(matchesDates({ startDate: "2026-12-01" }, ["week"], bounds)).toBe(
      true
    );
    expect(matchesDates({ startDate: "2026-12-13" }, ["week"], bounds)).toBe(
      true
    );
    expect(matchesDates({ startDate: "2026-12-14" }, ["week"], bounds)).toBe(
      false
    );
  });

  it("shows under Overdue exactly the cards the board draws as late", () => {
    expect(
      matchesDates(
        { dueDate: "2026-12-08", deadlineType: "Hard Deadline" },
        ["overdue"],
        bounds
      )
    ).toBe(true);
    expect(
      matchesDates(
        { dueDate: "2026-12-09", deadlineType: "Soft Deadline" },
        ["overdue"],
        bounds
      )
    ).toBe(false);
    expect(
      matchesDates(
        { dueDate: "2026-11-01", deadlineType: "ASAP" },
        ["overdue"],
        bounds
      )
    ).toBe(false);
    expect(matchesDates({ hasConflict: true }, ["overdue"], bounds)).toBe(true);
    expect(
      matchesDates(
        {
          dueDate: "2026-12-08",
          deadlineType: "Hard Deadline",
          status: "Done"
        },
        ["overdue"],
        bounds
      )
    ).toBe(false);
  });

  it("shows a card in any of several chosen buckets", () => {
    const lateNextWeek = {
      startDate: "2026-12-14",
      dueDate: "2026-12-08",
      deadlineType: "Hard Deadline"
    };
    expect(matchesDates(lateNextWeek, ["today"], bounds)).toBe(false);
    expect(matchesDates(lateNextWeek, ["today", "overdue"], bounds)).toBe(true);
    expect(
      matchesDates({ startDate: "2026-12-14" }, ["today", "overdue"], bounds)
    ).toBe(false);
  });

  it("shows every card with no bucket chosen, and under any bucket when the location's day is unknown", () => {
    const future = { startDate: "2027-01-04" };
    expect(matchesDates(future, [], bounds)).toBe(true);
    for (const date of scheduleDates) {
      expect(matchesDates(future, [date], null)).toBe(true);
    }
  });
});
