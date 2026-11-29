// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.

import { describe } from "vitest";
import { updateShift } from "~/modules/people/people.server";
import { receivedEvents } from "../inngest-receiver";
import { type Company, seed, USER } from "./fixtures/company";
import { expect, test } from "./test";

async function shift(company: Company) {
  const id = `${company.prefix}-shift`;
  await seed(company, (trx) =>
    trx
      .insertInto("shift")
      .values({
        id,
        name: "Night",
        startTime: "22:00",
        endTime: "06:00",
        locationId: company.locationId,
        companyId: company.companyId,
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

const shiftOf = (company: Company, id: string) =>
  company.db
    .selectFrom("shift")
    .select(["name", "locationId"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

/** What the scheduler was told changed. */
const notices = async (company: Company) =>
  (await receivedEvents({ companyId: company.companyId }))
    .filter(({ name }) => name === "carbon/schedule.inputs.changed")
    .map(({ data }) => [data.kind, data.entityId]);

const PEOPLE = { people: ["view", "create", "update"] } as const;

describe("updating a shift", () => {
  // The stations at the old location lose the shift's hours too, and the
  // shift-scoped notice only sees the new location.
  test("re-plans the shift, and the company once it moves to another location", async ({
    as,
    company
  }) => {
    const id = await shift(company);
    const ctx = as.employee(PEOPLE);

    const saved = await updateShift(ctx, day(id, company.locationId));
    expect(saved).toEqual({ data: { id }, error: null });
    expect(await notices(company)).toEqual([["shift", id]]);

    const moved = await updateShift(ctx, day(id, company.otherLocationId));
    expect(moved.error).toBeNull();
    expect(await shiftOf(company, id)).toEqual({
      name: "Day",
      locationId: company.otherLocationId
    });
    expect(await notices(company)).toEqual([
      ["shift", id],
      ["location", undefined]
    ]);
  });

  test("finds no shift of another company, and tells no scheduler", async ({
    as,
    company,
    otherCompany
  }) => {
    const id = await shift(otherCompany);

    const result = await updateShift(
      as.employee(PEOPLE),
      day(id, company.locationId)
    );

    expect(result.error?.category).toBe("notFound");
    expect(await shiftOf(otherCompany, id)).toEqual({
      name: "Night",
      locationId: otherCompany.locationId
    });
    expect(await notices(company)).toEqual([]);
  });
});
