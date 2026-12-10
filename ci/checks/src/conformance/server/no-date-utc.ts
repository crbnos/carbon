// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { typescript } from "../../sources/inputs";
import { isNamedMember, parseTypescript, walk } from "../../sources/syntax";
import { lineOf } from "../../sources/text";

// `Date.UTC(…)` is calendar arithmetic done by hand: the days in a month as
// `new Date(Date.UTC(y, m, 0)).getUTCDate()`, a period's end as month + 12,
// a week's start. @internationalized/date has each of these as a calendar
// operation (`parseDate`, `CalendarDate`, `.add`, `calendar.getDaysInMonth`),
// and @carbon/utils/date wraps the ones Carbon uses. In an ablation of the
// agent guides, every agent without the date rule in view validated a report
// date with Date.UTC, and none with it did.
//
// `Date.parse` and `new Date(instant)` stay allowed: an instant's
// milliseconds are not calendar logic. Tests are left out.
export const noDateUtc = defineCheck({
  id: "no-date-utc",
  description:
    "No Date.UTC() calendar arithmetic outside tests: use @internationalized/date (parseDate, CalendarDate, calendar.getDaysInMonth) or @carbon/utils/date.",
  provenance: {
    deprecates:
      "calendar days, months and years computed with Date.UTC and Date getters",
    replacedBy:
      "@internationalized/date calendar operations or @carbon/utils/date",
    since: "2026-12-09",
    guards: {
      rule: ".claude/rules/date-handling.md",
      reason:
        "hand-rolled calendar maths with Date is where leap years, month ends and timezones go wrong"
    }
  },
  files: typescript,
  rule() {
    return (file, contents) => {
      if (
        /\.(?:test|spec)\.tsx?$/.test(file) ||
        !contents.includes("Date.UTC")
      ) {
        return [];
      }
      const out: Violation[] = [];
      walk(parseTypescript(file, contents).program, (node) => {
        if (
          node.type === "CallExpression" &&
          isNamedMember(node.callee) &&
          node.callee.property.name === "UTC" &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === "Date"
        ) {
          const line = lineOf(contents, node.start);
          out.push({
            file,
            line,
            snippet: contents.split("\n")[line - 1]?.trim() ?? "",
            message:
              "Calendar arithmetic with Date.UTC: use @internationalized/date (parseDate, CalendarDate, .add, calendar.getDaysInMonth) or @carbon/utils/date."
          });
        }
      });
      return out;
    };
  }
});
