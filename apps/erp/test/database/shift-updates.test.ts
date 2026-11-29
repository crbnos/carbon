// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.

import { describe, expect } from "vitest";
import { updateShift } from "~/modules/people/people.server";
import { receivedEvents } from "../inngest-receiver";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

async function shift(f: Fixture) {
  const id = `${f.prefix}-shift`;
  await seed(f, (trx) =>
    trx
      .insertInto("shift")
      .values({
        id,
        name: "Night",
        startTime: "22:00",
        endTime: "06:00",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const day = (id: string, locationId: string) => ({
  id,
  name: "Day",
  startTime: "08:00",
  endTime: "16:00",
  locationId,
  monday: true,
  tuesday: true,
  wednesday: true,
  thursday: true,
  friday: true,
  saturday: false,
  sunday: false
});

const shiftOf = (f: Fixture, id: string) =>
  f.db
    .selectFrom("shift")
    .select(["name", "locationId"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

/** What the scheduler was told changed. */
const notices = async (f: Fixture) =>
  (await receivedEvents({ companyId: f.companyId }))
    .filter(({ name }) => name === "carbon/schedule.inputs.changed")
    .map(({ data }) => [data.kind, data.entityId]);

const PEOPLE = { people: ["view", "create", "update"] } as const;

describe("updating a shift", () => {
  // The stations at the old location lose the shift's hours too, and the
  // shift-scoped notice only sees the new location.
  twoCompanyTest("re-plans the shift, and the company once it moves to another location", async ({ ours, as }) => {
    const id = await shift(ours);
    const ctx = as.employee(PEOPLE);

    const saved = await updateShift(ctx, day(id, ours.locationId));
    expect(saved).toEqual({ data: { id }, error: null });
    expect(await notices(ours)).toEqual([["shift", id]]);

    const moved = await updateShift(ctx, day(id, ours.otherLocationId));
    expect(moved.error).toBeNull();
    expect(await shiftOf(ours, id)).toEqual({
      name: "Day",
      locationId: ours.otherLocationId
    });
    expect(await notices(ours)).toEqual([
      ["shift", id],
      ["location", undefined]
    ]);
  });

  twoCompanyTest("finds no shift of another company, and tells no scheduler", async ({ ours, theirs, as }) => {
    const id = await shift(theirs);

    const result = await updateShift(
      as.employee(PEOPLE),
      day(id, ours.locationId)
    );

    expect(result.error?.category).toBe("notFound");
    expect(await shiftOf(theirs, id)).toEqual({
      name: "Night",
      locationId: theirs.locationId
    });
    expect(await notices(ours)).toEqual([]);
  });
});
