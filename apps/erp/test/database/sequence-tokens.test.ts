// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  interpolateSequenceDate,
  weekNumberings
} from "@carbon/database/sequence-tokens";
import { CalendarDateTime, parseDate, toZoned } from "@internationalized/date";
import { expect } from "vitest";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

// With a month or a day, the year is the calendar year; without, the week's.
const DATE_FORMAT = "%{yyyy}|%{yy}|%{mm}|%{ww}|%{dd}|%{hh}|%{ss}";
const WEEK_FORMAT = "%{yyyy}|%{yy}|%{ww}|%{hh}|%{ss}";

const at = (date: string) => {
  const { year, month, day } = parseDate(date);
  return toZoned(new CalendarDateTime(year, month, day, 13, 5, 9), "UTC");
};

databaseTest(
  "interpolate_sequence_date agrees with TypeScript on every day from 2000 to 2100, for both formats and systems",
  () =>
    inRolledBackTransaction(async ({ client }) => {
      const { rows } = await client.query<{
        day: string;
        iso_date: string;
        iso_week: string;
        us_date: string;
        us_week: string;
      }>(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
              interpolate_sequence_date($1, d + time '13:05:09', 'iso') AS iso_date,
              interpolate_sequence_date($2, d + time '13:05:09', 'iso') AS iso_week,
              interpolate_sequence_date($1, d + time '13:05:09', 'us') AS us_date,
              interpolate_sequence_date($2, d + time '13:05:09', 'us') AS us_week
       FROM generate_series('2000-01-01'::timestamp, '2100-12-31', '1 day') d`,
        [DATE_FORMAT, WEEK_FORMAT]
      );
      expect(rows).toHaveLength(36890);
      const mismatches = rows.filter((row) =>
        weekNumberings.some(
          (weekNumbering) =>
            row[`${weekNumbering}_date`] !==
              interpolateSequenceDate(DATE_FORMAT, {
                at: at(row.day),
                weekNumbering
              }) ||
            row[`${weekNumbering}_week`] !==
              interpolateSequenceDate(WEEK_FORMAT, {
                at: at(row.day),
                weekNumbering
              })
        )
      );
      expect(mismatches).toEqual([]);
    })
);
