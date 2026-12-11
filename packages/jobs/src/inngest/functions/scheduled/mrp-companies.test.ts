// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import {
  isMrpDue,
  MRP_TICK_MINUTES,
  mrpTick,
  selectCompaniesForMrp
} from "./mrp-companies";

// Which companies have planning work is in the ERP's database tests
// (scheduled-companies.test.ts).

const companies = [
  { id: "c1", name: "Acme" },
  { id: "c2", name: "Globex" },
  { id: "c3", name: "Initech" }
];

describe("selectCompaniesForMrp", () => {
  it("still plans for active, inactive and unknown-status companies", () => {
    const result = selectCompaniesForMrp(companies, [
      { id: "c1", stripeSubscriptionStatus: "Active" },
      { id: "c2", stripeSubscriptionStatus: "Inactive" },
      { id: "c3", stripeSubscriptionStatus: null }
    ]);
    expect(result).toEqual(companies);
  });
});

describe("selectCompaniesForMrp with a planning-work lookup", () => {
  it("plans for every company when the lookup failed", () => {
    expect(selectCompaniesForMrp(companies, null, null)).toEqual(companies);
  });

  it("still skips a cancelled company that has planning work", () => {
    const result = selectCompaniesForMrp(
      companies,
      [{ id: "c1", stripeSubscriptionStatus: "Canceled" }],
      new Set(["c1", "c2"])
    );
    expect(result.map((c) => c.id)).toEqual(["c2"]);
  });
});

// The Postgres wire is the boundary: the lookup's statement is answered with
// the rows Postgres would return. Which companies the SQL selects needs a
// database test.
const utc = (instant: string) => parseAbsolute(instant, "UTC");

/** The ticks of one UTC day a company is due on, as "HH:MM". */
function dueTicks(
  day: string,
  schedule: { timezone: string; mrpRunTime: string | null }
) {
  const due: string[] = [];
  let tick = utc(`${day}T00:00:00Z`);
  for (let i = 0; i < (24 * 60) / MRP_TICK_MINUTES; i++) {
    if (isMrpDue(tick, schedule)) {
      due.push(
        `${String(tick.hour).padStart(2, "0")}:${String(tick.minute).padStart(2, "0")}`
      );
    }
    tick = tick.add({ minutes: MRP_TICK_MINUTES });
  }
  return due;
}

describe("mrpTick", () => {
  it("stays on its slot when the run starts late", () => {
    expect(mrpTick(utc("2026-10-03T08:43:59Z")).toAbsoluteString()).toBe(
      "2026-10-03T08:30:00.000Z"
    );
  });
});

describe("isMrpDue with no run time set", () => {
  it("runs every 3 hours, on the hour, in UTC", () => {
    expect(
      dueTicks("2026-10-03", { timezone: "Asia/Kolkata", mrpRunTime: null })
    ).toEqual([
      "00:00",
      "03:00",
      "06:00",
      "09:00",
      "12:00",
      "15:00",
      "18:00",
      "21:00"
    ]);
  });
});

describe("isMrpDue with a run time set", () => {
  it("runs just after midnight for a time late in the last tick of the day", () => {
    // 23:50 on Oct 2 is first reached by the 00:00 tick of Oct 3.
    const schedule = { timezone: "UTC", mrpRunTime: "23:50:00" };
    expect(dueTicks("2026-10-03", schedule)).toEqual(["00:00"]);
  });

  it("runs in a zone whose offset is not a whole hour", () => {
    // Kathmandu is UTC+5:45, so 01:00 there is 19:15 UTC the day before.
    expect(
      dueTicks("2026-10-03", {
        timezone: "Asia/Kathmandu",
        mrpRunTime: "01:00:00"
      })
    ).toEqual(["19:15"]);
  });
});
