// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { updateShift } from "~/modules/people/people.server";
import { timeCardError } from "~/modules/people/people.service";

const ctx = testContext();

// The time card helpers refuse with a plain `{ message }`; the database
// errors they pass through carry a code. One is the caller's to fix, the
// other is ours.
describe("timeCardError", () => {
  it("returns a helper's refusal as a rule the caller can read", () => {
    expect(
      timeCardError(
        ctx,
        { message: "Already clocked in" },
        "Failed to clock in"
      )
    ).toMatchObject({ category: "rule", message: "Already clocked in" });
  });

  it("hides a database error behind the operation's own message", () => {
    expect(
      timeCardError(
        ctx,
        { message: "duplicate key value", code: "23505" },
        "Failed to clock in"
      )
    ).toMatchObject({ category: "internal", message: "Failed to clock in" });
  });
});

describe("updateShift", () => {
  // The shift UPDATE policy needs people update; create alone saved nothing.
  it("needs people update, not create", async () => {
    const result = await updateShift(
      testContext({ actor: employee({ people: ["view", "create"] }) }),
      {
        id: "shift-1",
        name: "Day",
        startTime: "08:00",
        endTime: "16:00",
        locationId: "loc-1",
        monday: true,
        tuesday: true,
        wednesday: true,
        thursday: true,
        friday: true,
        saturday: false,
        sunday: false
      }
    );
    expect(expectRefusal(result).category).toBe("forbidden");
  });
});
