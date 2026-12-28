// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { partsPerUnitQuantity } from "@carbon/utils/items";
import { CalendarDate, getLocalTimeZone, today } from "@internationalized/date";

export function calculatePromisedDate(
  leadTime: number,
  holidays: Database["public"]["Tables"]["holiday"]["Row"][]
) {
  const now = new Date();
  const cutoffHour = 10;
  const timeZone = getLocalTimeZone();

  let startDate = today(timeZone);

  if (now.getHours() >= cutoffHour) {
    startDate = startDate.add({ days: 1 });
  }

  const holidayDates = new Set(
    holidays.map((holiday) => {
      const parts = holiday.date.split("-").map(Number);
      return new CalendarDate(parts[0]!, parts[1]!, parts[2]!).toString();
    })
  );

  let businessDaysAdded = 0;
  let currentDate = startDate;

  while (businessDaysAdded < leadTime) {
    currentDate = currentDate.add({ days: 1 });

    const dayOfWeek = currentDate.toDate(timeZone).getDay();
    const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;

    const isNotHoliday = !holidayDates.has(currentDate.toString());

    if (isWeekday && isNotHoliday) {
      businessDaysAdded++;
    }
  }

  return currentDate.toDate(timeZone).toISOString();
}

/** The largest value a Postgres INTEGER column stores. */
const MAX_INTEGER_COLUMN = 2147483647;

/**
 * The material line the import writes from the parts per sheet the AI read. A
 * whole count of 1 or more becomes partsPerUnit, and the quantity is what the
 * line stores for it. Any other value keeps the quantity the import always
 * derived (1 / value) and no partsPerUnit: rounding 26.6
 * to 27 would claim a nest nobody counted and cost the material lower. With no
 * value, the line takes the fallback quantity.
 */
export function materialLineFromPartsPerSheet(
  partsPerSheet: number | null | undefined,
  fallbackQuantity: number
): { quantity: number; partsPerUnit: number | null } {
  if (!partsPerSheet || partsPerSheet <= 0) {
    return { quantity: fallbackQuantity, partsPerUnit: null };
  }
  // partsPerUnit is an INTEGER column; a larger count keeps its quantity
  // instead, so the material write is not refused.
  if (
    Number.isInteger(partsPerSheet) &&
    partsPerSheet >= 1 &&
    partsPerSheet <= MAX_INTEGER_COLUMN
  ) {
    const line = partsPerUnitQuantity({
      quantity: fallbackQuantity,
      partsPerUnit: partsPerSheet
    });
    return { quantity: line.quantity, partsPerUnit: line.partsPerUnit ?? null };
  }
  return { quantity: 1 / partsPerSheet, partsPerUnit: null };
}
