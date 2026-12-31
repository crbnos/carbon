// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The stock quantity import, for a row whose Storage Unit cell is blank. Stock
// booked to no unit shows on the shop floor with no unit name, so the import
// puts it in the item's default unit at the location, as a receipt does.

import type { Company } from "@tests/helpers/company";
import { createWorkCenter, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { importStockQuantities } from "~/modules/shared/shared.service";

type UnitShape = {
  active?: boolean;
  nettable?: boolean;
  /** Defaults to the fixture's location, the one the pick method is for. */
  locationId?: string;
  /** A work center's line-side unit. */
  lineSide?: boolean;
};

/** A unit made the part's default at the fixture's location. */
async function defaultUnit(
  company: Company,
  {
    active = true,
    nettable = true,
    locationId = company.locationId,
    lineSide = false
  }: UnitShape = {}
) {
  const id = `${company.prefix}-shelf-a`;
  await company.db
    .insertInto("storageUnit")
    .values({
      id,
      name: "Shelf A",
      locationId,
      active,
      nettable,
      workCenterId: lineSide ? await createWorkCenter(company) : null,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const updated = await company.db
    .updateTable("pickMethod")
    .set({ defaultStorageUnitId: id })
    .where("itemId", "=", company.partId)
    .where("locationId", "=", company.locationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) === 0) {
    await company.db
      .insertInto("pickMethod")
      .values({
        itemId: company.partId,
        locationId: company.locationId,
        defaultStorageUnitId: id,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  }
  return id;
}

/** Imports 4 of the part at the fixture's location, Storage Unit blank. */
async function importWithBlankUnit(company: Company) {
  const summary = {
    inserted: 0,
    updated: 0,
    errors: [] as { row: number; reason: string }[],
    skipped: [] as { row: number; reason: string }[]
  };
  await importStockQuantities(company.db, {
    table: "inventoryQuantity",
    mappedRecords: [
      {
        readableId: `${company.prefix}-PART`,
        locationId: company.locationId,
        storageUnitName: "",
        quantity: "4"
      }
    ],
    companyId: company.companyId,
    userId: USER,
    summary
  });
  expect(summary.errors).toEqual([]);
  return company.db
    .selectFrom("itemLedger")
    .select("storageUnitId")
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();
}

describe("a stock import row with a blank Storage Unit", () => {
  test("goes to the item's default unit at its location, and the MES lists it under that unit's name", async ({
    company,
    client
  }) => {
    const unit = await defaultUnit(company);

    expect(await importWithBlankUnit(company)).toEqual([
      { storageUnitId: unit }
    ]);

    const jobId = `${company.prefix}-job`;
    await company.db
      .insertInto("job")
      .values({
        id: jobId,
        jobId: "J-1",
        itemId: company.assemblyId,
        quantity: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const bins = await client.rpc("get_job_issue_bins", {
      p_company_id: company.companyId,
      p_job_id: jobId,
      p_item_ids: [company.partId]
    });
    expect(bins.error).toBeNull();
    expect(
      (bins.data ?? []).map((bin) => [
        bin.storageUnitName,
        Number(bin.quantity)
      ])
    ).toEqual([["Shelf A", 4]]);
  });

  // The import places the stock only where the MES lists it as stock to
  // issue (get_job_issue_bins): elsewhere the row goes to no unit, as before.
  test.for<[string, (company: Company) => UnitShape]>([
    ["inactive", () => ({ active: false })],
    ["not nettable", () => ({ nettable: false })],
    [
      "at another location",
      (company) => ({ locationId: company.otherLocationId })
    ],
    ["a work center's line-side unit", () => ({ lineSide: true })]
  ])(
    "goes to no unit when the item's default unit there is %s",
    async ([, shape], { company }) => {
      await defaultUnit(company, shape(company));

      expect(await importWithBlankUnit(company)).toEqual([
        { storageUnitId: null }
      ]);
    }
  );
});
