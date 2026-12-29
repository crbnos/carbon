// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  ATTRIBUTE_CATEGORIES_PAGING,
  getAttributeCategories,
  getHolidays,
  getPeople,
  getShifts,
  getTimecardEntries,
  HOLIDAYS_PAGING,
  SHIFTS_PAGING,
  TIMECARD_ENTRIES_PAGING
} from "~/modules/people/people.service";
import { timecardDuration } from "~/modules/people/ui/Timecards/timecard-duration";
import { EMPLOYEES_PAGING } from "~/modules/users/users.service";
import type { ListDefinition } from "./index.server";
import { searchList } from "./index.server";

export const peopleList = searchList({
  key: "people",
  gate: Permissions.People.Employees.View,
  paging: EMPLOYEES_PAGING,
  service: getPeople
});

export const attributeCategoriesList = searchList({
  key: "attribute-categories",
  gate: Permissions.People.Attributes.View,
  paging: ATTRIBUTE_CATEGORIES_PAGING,
  service: getAttributeCategories
});

export const holidaysList = searchList({
  key: "holidays",
  gate: Permissions.People.Holidays.View,
  paging: HOLIDAYS_PAGING,
  service: getHolidays
});

const SHIFT_DAYS = [
  ["monday", "M"],
  ["tuesday", "Tu"],
  ["wednesday", "W"],
  ["thursday", "Th"],
  ["friday", "F"],
  ["saturday", "Sa"],
  ["sunday", "Su"]
] as const;

export const shiftsList = searchList({
  key: "shifts",
  gate: Permissions.People.Shifts.View,
  paging: SHIFTS_PAGING,
  service: getShifts,
  exportValues: {
    days: (row) =>
      SHIFT_DAYS.filter(([day]) => row[day])
        .map(([, label]) => label)
        .join(", ")
  }
});

export const timecardEntriesList = searchList({
  key: "timecards",
  gate: Permissions.People.Timecards.View,
  paging: TIMECARD_ENTRIES_PAGING,
  service: getTimecardEntries,
  // Plain ISO times, as the background export writes every date.
  exportValues: {
    clockInTime: (row) => row.clockIn,
    clockOutTime: (row) => row.clockOut,
    duration: (row) => timecardDuration(row.clockIn, row.clockOut)
  }
});

/** The people lists. Each entry follows `sales.server.ts`. */
export const peopleLists: Record<string, ListDefinition> = {
  [peopleList.key]: peopleList,
  [attributeCategoriesList.key]: attributeCategoriesList,
  [holidaysList.key]: holidaysList,
  [shiftsList.key]: shiftsList,
  [timecardEntriesList.key]: timecardEntriesList
};
