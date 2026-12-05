// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { moveScheduleJob } from "~/modules/production/production.server";
import {
  deadlineTypeForDueDate,
  nextJobDeadline
} from "~/modules/production/production.service";

// No handle is reachable: each refusal comes before anything is read or written.
describe("moveScheduleJob", () => {
  it.each([
    ["without the board's permission", {}, "2026-10-20", "forbidden"],
    [
      "to a column that is not a date",
      { "production.priorities": "all" },
      "not-a-column",
      "validation"
    ]
  ] as const)("is refused %s", async (_case, held, columnId, category) => {
    const result = await moveScheduleJob(
      testContext({ actor: employee(held) }),
      { id: "j1", locationId: "loc1", columnId, priority: -2 }
    );
    expect(expectRefusal(result).category).toBe(category);
  });
});

describe("deadlineTypeForDueDate", () => {
  it.each([
    ["No Deadline", "2026-10-30", "Soft Deadline"],
    ["Soft Deadline", "2026-10-30", "Soft Deadline"],
    ["Hard Deadline", "2026-10-30", "Hard Deadline"],
    ["ASAP", "2026-10-30", "Soft Deadline"],
    ["Soft Deadline", null, "No Deadline"],
    ["Hard Deadline", null, "No Deadline"],
    ["ASAP", null, "ASAP"],
    ["No Deadline", null, "No Deadline"]
  ] as const)("a %s job given due date %s is %s", (type, dueDate, expected) => {
    expect(deadlineTypeForDueDate(type, dueDate)).toBe(expected);
  });
});

describe("nextJobDeadline", () => {
  const soft = {
    dueDate: "2026-10-24",
    deadlineType: "Soft Deadline"
  } as const;
  const undated = { dueDate: null, deadlineType: "No Deadline" } as const;

  it.each([
    ["ASAP clears the date", soft, { deadlineType: "ASAP" }, null, "ASAP"],
    [
      "No Deadline clears the date",
      soft,
      { deadlineType: "No Deadline" },
      null,
      "No Deadline"
    ],
    [
      "Hard Deadline keeps it",
      soft,
      { deadlineType: "Hard Deadline" },
      "2026-10-24",
      "Hard Deadline"
    ],
    [
      "a date makes a No Deadline job Soft",
      undated,
      { dueDate: "2026-10-30" },
      "2026-10-30",
      "Soft Deadline"
    ],
    [
      "clearing the date makes a Soft job No Deadline",
      soft,
      { dueDate: null },
      null,
      "No Deadline"
    ]
  ] as const)("%s", (_, job, change, dueDate, deadlineType) => {
    expect(nextJobDeadline(job, change)).toEqual({ dueDate, deadlineType });
  });
});
