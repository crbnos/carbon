// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type CalendarDate, getDayOfWeek } from "@internationalized/date";
import type { DeliveryScheduleFrequency } from "../types.ts";

export type SeedDelivery = { date: string; quantity: number };

/** Delivery `k`, always added from the first date, never chained. */
function scheduledDate(
  first: CalendarDate,
  frequency: DeliveryScheduleFrequency,
  k: number
): CalendarDate {
  switch (frequency) {
    case "Week":
      return first.add({ weeks: k });
    case "2 Weeks":
      return first.add({ weeks: 2 * k });
    case "Month":
      return first.add({ months: k });
    case "Quarter":
      return first.add({ months: 3 * k });
  }
}

function isWeekday(date: CalendarDate): boolean {
  const day = getDayOfWeek(date, "en-US"); // 0 = Sunday, 6 = Saturday
  return day !== 0 && day !== 6;
}

function nearestWeekday(date: CalendarDate, direction: 1 | -1): CalendarDate {
  let day = date.add({ days: direction });
  while (!isWeekday(day)) day = day.add({ days: direction });
  return day;
}

/**
 * The deliveries of a scheduled sales order line, as the ERP's
 * `planDeliverySchedule` plans them, less holidays: dates from `first` at
 * `frequency`; a weekend date moves to the Friday before, but the first
 * delivery (or one whose Friday would reach the previous delivery) moves to
 * the Monday after. A whole quantity splits in whole units, the first rows
 * carrying the remainder.
 */
export function planSeedDeliveries(args: {
  first: CalendarDate;
  frequency: DeliveryScheduleFrequency;
  deliveries: number;
  quantity: number;
}): SeedDelivery[] {
  const { first, frequency, deliveries, quantity } = args;
  if (!Number.isInteger(deliveries) || deliveries < 2) {
    throw new Error(
      `Seed: a delivery schedule has at least 2 deliveries, got ${deliveries}`
    );
  }
  if (!Number.isInteger(quantity) || quantity < deliveries) {
    throw new Error(
      `Seed: quantity ${quantity} does not split into ${deliveries} whole deliveries`
    );
  }
  const extra = quantity % deliveries;
  const perRow = (quantity - extra) / deliveries;

  const rows: SeedDelivery[] = [];
  let previous: CalendarDate | null = null;
  for (let k = 0; k < deliveries; k++) {
    const calculated = scheduledDate(first, frequency, k);
    let date = calculated;
    if (!isWeekday(calculated)) {
      const before = nearestWeekday(calculated, -1);
      date =
        previous !== null && before.compare(previous) > 0
          ? before
          : nearestWeekday(calculated, 1);
    }
    rows.push({
      date: date.toString(),
      quantity: perRow + (k < extra ? 1 : 0)
    });
    previous = date;
  }
  return rows;
}
