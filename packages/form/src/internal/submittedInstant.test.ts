// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  CalendarDateTime,
  parseAbsolute,
  toCalendarDateTime
} from "@internationalized/date";
import { describe, expect, it } from "vitest";
import { submittedInstant } from "./submittedInstant";

// A saved time comes back to its form as a wall time. Turned back into an
// instant, 01:30 on the morning a fall-back hour repeats is the first copy,
// so a save that did not touch the field would move it an hour.
describe("submittedInstant", () => {
  const zone = "America/New_York";

  // 01:30 on 1 November 2026 happens twice in New York: 05:30Z, then 06:30Z.
  it.each(["2026-11-01T05:30:00.123Z", "2026-11-01T06:30:00.123Z"])(
    "submits %s unchanged while its wall time is not edited",
    (given) => {
      const shown = toCalendarDateTime(parseAbsolute(given, zone));
      expect(submittedInstant(given, shown, zone)).toBe(given);
    }
  );

  it("submits an edited wall time in the field's time zone", () => {
    const picked = new CalendarDateTime(2026, 11, 1, 9, 0);
    expect(submittedInstant("2026-11-01T06:30:00.123Z", picked, zone)).toBe(
      "2026-11-01T14:00:00.000Z"
    );
  });
});
