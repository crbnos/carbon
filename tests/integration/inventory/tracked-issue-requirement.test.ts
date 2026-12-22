// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The Issue dialog consumed a batch kit into a job again each time it was
// submitted: a job that needed one kit took three, and the kit rack lost two
// kits that never left it. An issue past the requirement is now refused until
// the operator confirms it.

import {
  createCompany,
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("tracked issue requirement", () => {
  let f: Company;
  let kitItemId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    kitItemId = `${f.prefix}-kit`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: kitItemId,
          readableId: `${f.prefix}-KIT`,
          name: "Station kit",
          type: "Part",
          itemTrackingType: "Batch",
          replenishmentSystem: "Make",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: "FIFO", unitCost: 10 })
        .where("itemId", "=", kitItemId)
        .where("companyId", "=", f.companyId)
        .execute();
    });
  });

  /** A job that needs one kit, the unit it builds, and a lot of five kits. */
  async function jobNeedingOneKit(key: string, lotLocationId = f.locationId) {
    const job = await createJob(f, key);
    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const material = await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        jobOperationId: job.operationId,
        itemId: kitItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Station kit",
        quantity: 1,
        estimatedQuantity: 1,
        requiresBatchTracking: true,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const parentId = `${f.prefix}-unit-${key}`;
    const lotId = `${f.prefix}-lot-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values([
          {
            id: parentId,
            quantity: 1,
            status: "Reserved",
            sourceDocument: "Item",
            sourceDocumentId: f.assemblyId,
            itemId: f.assemblyId,
            companyId: f.companyId,
            createdBy: USER
          },
          {
            id: lotId,
            readableId: `KIT-${key}`,
            quantity: 5,
            status: "Available",
            sourceDocument: "Item",
            sourceDocumentId: kitItemId,
            itemId: kitItemId,
            companyId: f.companyId,
            createdBy: USER
          }
        ])
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          itemId: kitItemId,
          trackedEntityId: lotId,
          quantity: 5,
          locationId: lotLocationId,
          entryType: "Positive Adjmt.",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });

    const issueKits = (quantity: number, allowOverIssue?: boolean) =>
      invokePosting(
        handlesOf(f.ctx),
        "issue",
        {
          type: "trackedEntitiesToOperation",
          materialId: material.id,
          parentTrackedEntityId: parentId,
          children: [{ trackedEntityId: lotId, quantity }],
          allowOverIssue
        },
        issue
      );

    // Each scrap attempt names its own reason: the names are unique.
    let scrapAttempts = 0;
    /** Scraps the kit the job consumed, as the dialog's Scrap tab does. */
    const scrapIssuedKit = async (expectedQuantity?: number) => {
      scrapAttempts += 1;
      // The issue split the consumed kit off the lot, under the lot's number.
      const consumedKit = await f.db
        .selectFrom("trackedEntity")
        .select("id")
        .where("readableId", "=", `KIT-${key}`)
        .where("status", "=", "Consumed")
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      const reason = await f.db
        .insertInto("scrapReason")
        .values({
          name: `Damaged ${key} ${scrapAttempts}`,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return invokePosting(
        handlesOf(f.ctx),
        "issue",
        {
          type: "scrapTrackedEntity",
          trackedEntityId: consumedKit.id,
          materialId: material.id,
          parentTrackedEntityId: parentId,
          scrapReasonId: reason.id,
          expectedQuantity
        },
        issue
      );
    };

    const state = async () => {
      const row = await f.db
        .selectFrom("jobMaterial")
        .select("quantityIssued")
        .where("id", "=", material.id)
        .executeTakeFirstOrThrow();
      const lot = await f.db
        .selectFrom("trackedEntity")
        .select("quantity")
        .where("id", "=", lotId)
        .executeTakeFirstOrThrow();
      return {
        issued: Number(row.quantityIssued),
        leftInLot: Number(lot.quantity)
      };
    };

    return { issueKits, scrapIssuedKit, state };
  }

  test("a kit the job already has is not issued again from the Issue dialog", async () => {
    const job = await jobNeedingOneKit("again");

    expect((await job.issueKits(1)).error).toBeNull();
    const second = await job.issueKits(1);
    expect(second.error).toMatchObject({ overIssue: true });
    expect(await job.state()).toEqual({ issued: 1, leftInLot: 4 });
  });

  // A typo in the quantity would otherwise post silently while the job still
  // needs part of the material.
  test("more kits than the job still needs ask for a confirmation from the Issue dialog", async () => {
    const job = await jobNeedingOneKit("beyond");

    const refused = await job.issueKits(3);
    expect(refused.error).toMatchObject({
      overIssue: true,
      message: "This job needs only 1 EA more Station kit"
    });
    expect(await job.state()).toEqual({ issued: 0, leftInLot: 5 });

    expect((await job.issueKits(3, true)).error).toBeNull();
    expect(await job.state()).toEqual({ issued: 3, leftInLot: 2 });
  });

  test("a replacement for a scrapped kit is issued without a confirmation", async () => {
    const job = await jobNeedingOneKit("scrapped");

    expect((await job.issueKits(1)).error).toBeNull();
    expect((await job.scrapIssuedKit()).error).toBeNull();

    expect((await job.issueKits(1)).error).toBeNull();
    expect(await job.state()).toEqual({ issued: 1, leftInLot: 3 });
  });

  // A scrap approval valued the entity at one quantity; a write since then
  // must not let the posting scrap another.
  test("refuses to scrap a kit whose quantity is not the one approved", async () => {
    const job = await jobNeedingOneKit("approved");
    expect((await job.issueKits(1)).error).toBeNull();
    const kitStatus = async () =>
      (
        await f.db
          .selectFrom("trackedEntity")
          .select("status")
          .where("readableId", "=", "KIT-approved")
          .where("status", "in", ["Consumed", "Scrapped"])
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).status;

    const changed = await job.scrapIssuedKit(2);
    expect(changed.error?.status).toBe(409);
    expect(await kitStatus()).toBe("Consumed");

    expect((await job.scrapIssuedKit(1)).error).toBeNull();
    expect(await kitStatus()).toBe("Scrapped");
  });

  test("a confirmed extra kit is issued past the requirement", async () => {
    const job = await jobNeedingOneKit("extra");

    expect((await job.issueKits(1)).error).toBeNull();
    expect((await job.issueKits(1, true)).error).toBeNull();

    expect(await job.state()).toEqual({ issued: 2, leftInLot: 3 });
  });

  // The operator cannot pick what is at another location: issuing it would
  // take the job's location below zero for a lot it never held.
  test("a lot in stock at another location is not issued to the job", async () => {
    const job = await jobNeedingOneKit("elsewhere", f.otherLocationId);

    const refused = await job.issueKits(1);

    expect(refused.error).toMatchObject({ status: 400 });
    expect(await job.state()).toEqual({ issued: 0, leftInLot: 5 });
  });
});
