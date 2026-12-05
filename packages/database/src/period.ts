// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import type { Database } from "./types.ts";

/**
 * The transaction advisory lock every writer of `period` rows takes before it
 * reads the weeks it may insert. `period` is shared by every company and has
 * no unique key on a week, so the planning screens, MRP and the dataset seeder
 * must all take this one key, or two of them insert the same week.
 */
export const PERIOD_LOCK_KEY = 4820260813;

export type WeekStartDay = Database["public"]["Enums"]["weekStartDay"];

/**
 * The day the company's planning weeks start on
 * (`companySettings.planningWeekStartDay`). MRP's weekly periods, the planning
 * grids, demand forecasts, planning purchase orders and available-to-promise
 * all group dates by this week. Sunday when the company has no settings row.
 */
/**
 * The ISO day of the week (Monday 1 … Sunday 7) a planning week starts on.
 * `period` is shared by every company, so it holds Sunday and Monday weeks
 * side by side: a read of the weeks that hold a date keeps the company's own.
 */
export function planningWeekIsoDay(startDay: WeekStartDay): 1 | 7 {
  return startDay === "Monday" ? 1 : 7;
}

export async function getPlanningWeekStartDay(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<WeekStartDay> {
  const row = await db
    .selectFrom("companySettings")
    .select("planningWeekStartDay")
    .where("id", "=", companyId)
    .executeTakeFirst();
  return row?.planningWeekStartDay ?? "Sunday";
}
