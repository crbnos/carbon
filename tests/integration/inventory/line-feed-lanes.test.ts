// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The line feed shows a part as a kit by its Loose Kit flag, not by where it
// is stored: a tote kept on an ordinary shelf is a kit, and a part kept on a
// kit rack without the flag is not.

import {
  type Company,
  createCompany,
  createJob,
  createWorkCenter,
  seed,
  USER
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

describe("line feed lanes", () => {
  let f: Company;
  let toteId: string;
  let rackItemId: string;
  let shelfId: string;
  let rackId: string;
  let stationBinId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    const workCenterId = await createWorkCenter(f);
    toteId = `${f.prefix}-tote`;
    rackItemId = `${f.prefix}-rack-only`;
    shelfId = `${f.prefix}-shelf`;
    rackId = `${f.prefix}-rack`;
    stationBinId = `${f.prefix}-station`;
    const job = await createJob(f, "lanes");

    await seed(f, async (trx) => {
      await trx
        .insertInto("item")
        .values(
          [toteId, rackItemId].map((id) => ({
            id,
            readableId: id.toUpperCase(),
            name: "Engine tote",
            type: "Part" as const,
            itemTrackingType: "Inventory" as const,
            replenishmentSystem: "Make" as const,
            looseKit: id === toteId,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("storageUnit")
        .values(
          [
            { id: shelfId, name: "Shelf", kitRack: false, workCenterId: null },
            { id: rackId, name: "Kit rack", kitRack: true, workCenterId: null },
            { id: stationBinId, name: "Station", kitRack: false, workCenterId }
          ].map((unit) => ({
            ...unit,
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("pickMethod")
        .values(
          [
            [toteId, shelfId],
            [rackItemId, rackId]
          ].map(([itemId, defaultStorageUnitId]) => ({
            itemId,
            locationId: f.locationId,
            defaultStorageUnitId,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .onConflict((oc) =>
          oc.columns(["itemId", "locationId"]).doUpdateSet((eb) => ({
            defaultStorageUnitId: eb.ref("excluded.defaultStorageUnitId")
          }))
        )
        .execute();
      // A tote ready on the shelf and one at the station; a part on the rack.
      await trx
        .insertInto("itemLedger")
        .values(
          [
            [toteId, shelfId],
            [toteId, stationBinId],
            [rackItemId, rackId]
          ].map(([itemId, storageUnitId]) => ({
            entryType: "Positive Adjmt." as const,
            itemId,
            quantity: 1,
            locationId: f.locationId,
            storageUnitId,
            postingDate: f.today,
            companyId: f.companyId
          }))
        )
        .execute();
      await trx
        .updateTable("job")
        .set({ status: "Ready" })
        .where("id", "=", job.jobId)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({ workCenterId })
        .where("id", "=", job.operationId)
        .where("companyId", "=", f.companyId)
        .execute();
    });

    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("jobMaterial")
      .values(
        [toteId, rackItemId].map((itemId) => ({
          jobId: job.jobId,
          jobMakeMethodId: makeMethod.id,
          jobOperationId: job.operationId,
          itemId,
          itemType: "Part",
          methodType: "Pull from Inventory" as const,
          description: "Engine tote",
          quantity: 1,
          estimatedQuantity: 1,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  const kitRows = async () => {
    const { rows } = await sql<{
      tier: string;
      state: string;
      itemId: string | null;
      storageUnitId: string | null;
      quantity: string | null;
    }>`select * from get_line_feed_lanes(${f.locationId}, ${f.companyId})`.execute(
      f.db
    );
    return rows
      .filter(
        (r) =>
          (r.tier === "kit" || (r.tier === "station" && r.state === "kit")) &&
          (r.itemId === toteId || r.itemId === rackItemId)
      )
      .map((r) => [
        r.tier,
        r.state,
        r.itemId,
        r.storageUnitId,
        r.quantity === null ? null : Number(r.quantity)
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  };

  test("a part flagged Loose Kit is a kit, complete on an ordinary shelf and at the station", async () => {
    expect((await kitRows()).filter((r) => r[2] === toteId)).toEqual([
      ["kit", "complete", toteId, shelfId, 1],
      ["kit", "slot", toteId, shelfId, null],
      ["station", "kit", toteId, stationBinId, 1]
    ]);
  });

  test("a part kept on a kit rack without the flag is not a kit", async () => {
    expect((await kitRows()).filter((r) => r[2] === rackItemId)).toEqual([]);
  });
});
