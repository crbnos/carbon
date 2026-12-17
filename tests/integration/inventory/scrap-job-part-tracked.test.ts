// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Scrapping tracked parts at an operation: the serial or batch that was used
// is the one scrapped, its cost leaves WIP, and the job needs a replacement
// scanned in.

import { getScrappableParts } from "@carbon/database/scrappable-parts";
import {
  createCompany,
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("scrap tracked job parts", () => {
  let f: Company;
  let serialItemId: string;
  let batchItemId: string;
  let reasonId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    serialItemId = `${f.prefix}-tube`;
    batchItemId = `${f.prefix}-wire`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values([
          {
            id: serialItemId,
            readableId: `${f.prefix}-TUBE`,
            name: "Tube",
            type: "Part",
            itemTrackingType: "Serial",
            replenishmentSystem: "Buy",
            companyId: f.companyId,
            createdBy: USER
          },
          {
            id: batchItemId,
            readableId: `${f.prefix}-WIRE`,
            name: "Filler wire",
            type: "Part",
            itemTrackingType: "Batch",
            replenishmentSystem: "Buy",
            companyId: f.companyId,
            createdBy: USER
          }
        ])
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ unitCost: 10 })
        .where("itemId", "in", [serialItemId, batchItemId])
        .where("companyId", "=", f.companyId)
        .execute();
    });
    reasonId = (
      await f.db
        .insertInto("scrapReason")
        .values({ name: "Bad weld", companyId: f.companyId, createdBy: USER })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });

  /** A job unit, a tracked material on it, and stock of that item. */
  async function jobWithTracked(
    key: string,
    itemId: string,
    stock: { id: string; quantity: number }[]
  ) {
    const job = await createJob(f, key);
    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .executeTakeFirstOrThrow();
    const tracking = itemId === serialItemId ? "Serial" : "Batch";
    const material = await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        jobOperationId: job.operationId,
        itemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: tracking,
        quantity: 5,
        estimatedQuantity: 5,
        requiresSerialTracking: tracking === "Serial",
        requiresBatchTracking: tracking === "Batch",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const unitId = `${f.prefix}-unit-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values([
          {
            id: unitId,
            quantity: 1,
            status: "Reserved",
            sourceDocument: "Item",
            sourceDocumentId: f.assemblyId,
            itemId: f.assemblyId,
            companyId: f.companyId,
            createdBy: USER
          },
          ...stock.map((s) => ({
            id: s.id,
            readableId: s.id,
            quantity: s.quantity,
            status: "Available" as const,
            sourceDocument: "Item",
            sourceDocumentId: itemId,
            itemId,
            companyId: f.companyId,
            createdBy: USER
          }))
        ])
        .execute();
      if (stock.length === 0) return;
      await trx
        .insertInto("itemLedger")
        .values(
          stock.map((s) => ({
            itemId,
            trackedEntityId: s.id,
            quantity: s.quantity,
            locationId: f.locationId,
            entryType: "Positive Adjmt." as const,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    return { ...job, trackedMaterialId: material.id, unitId };
  }

  const consume = (
    materialId: string,
    unitId: string,
    children: { trackedEntityId: string; quantity: number }[]
  ) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "trackedEntitiesToOperation",
        materialId,
        parentTrackedEntityId: unitId,
        children,
        allowOverIssue: true
      },
      issue
    );

  const scrap = (
    jobOperationId: string,
    lines: { materialId: string; trackedEntityId: string; quantity: number }[],
    idempotencyKey: string,
    replacement: "Shelf" | "Water Spider" = "Water Spider"
  ) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "scrapJobPart",
        jobOperationId,
        lines,
        scrapReasonId: reasonId,
        replacement,
        idempotencyKey
      },
      issue
    );

  const issued = async (materialId: string) =>
    Number(
      (
        await f.db
          .selectFrom("jobMaterial")
          .select("quantityIssued")
          .where("id", "=", materialId)
          .executeTakeFirstOrThrow()
      ).quantityIssued
    );

  const scrapToAccount = async (jobId: string) =>
    (
      await f.db
        .selectFrom("journalLine")
        .select("amount")
        .where("accountId", "=", `${f.prefix}-scrap`)
        .where("documentId", "=", jobId)
        .execute()
    ).reduce((sum, l) => sum + Number(l.amount), 0);

  test("scraps the ruined serials and reopens them for a scan", async () => {
    const serials = ["a", "b", "c"].map((s) => `${f.prefix}-tube-${s}`);
    const job = await jobWithTracked(
      "serial",
      serialItemId,
      serials.map((id) => ({ id, quantity: 1 }))
    );
    expect(
      (
        await consume(
          job.trackedMaterialId,
          job.unitId,
          serials.map((id) => ({ trackedEntityId: id, quantity: 1 }))
        )
      ).error
    ).toBeNull();
    expect(await issued(job.trackedMaterialId)).toBe(3);

    const lines = serials.slice(0, 2).map((id) => ({
      materialId: job.trackedMaterialId,
      trackedEntityId: id,
      quantity: 1
    }));
    expect(
      (await scrap(job.operationId, lines, `${f.prefix}-s`)).error
    ).toBeNull();
    expect(
      (await scrap(job.operationId, lines, `${f.prefix}-s`)).error
    ).toBeNull();

    const statuses = await f.db
      .selectFrom("trackedEntity")
      .select(["id", "status"])
      .where("id", "in", serials)
      .orderBy("id")
      .execute();
    expect(statuses.map((s) => s.status)).toEqual([
      "Scrapped",
      "Scrapped",
      "Consumed"
    ]);
    // The two replacements are needed again; the good one stays issued.
    expect(await issued(job.trackedMaterialId)).toBe(1);
    expect(await scrapToAccount(job.jobId)).toBe(20);

    // Scrapped serials are no longer offered.
    const again = await scrap(
      job.operationId,
      [lines[0]],
      `${f.prefix}-s-again`
    );
    expect(again.error?.message).toBe(
      "This serial or batch was not used at this operation"
    );
  });

  test("refuses the shelf for a used serial, even when its item is flagged", async () => {
    const serial = `${f.prefix}-tube-shelf`;
    const job = await jobWithTracked("shelf", serialItemId, [
      { id: serial, quantity: 1 }
    ]);
    expect(
      (
        await consume(job.trackedMaterialId, job.unitId, [
          { trackedEntityId: serial, quantity: 1 }
        ])
      ).error
    ).toBeNull();
    await f.db
      .updateTable("item")
      .set({ operatorPicksScrapReplacement: true })
      .where("id", "=", serialItemId)
      .execute();

    const result = await scrap(
      job.operationId,
      [
        {
          materialId: job.trackedMaterialId,
          trackedEntityId: serial,
          quantity: 1
        }
      ],
      `${f.prefix}-shelf`,
      "Shelf"
    );
    expect(result.error?.message).toBe(
      "Ask the water spider for a tracked part: its serial or batch is scanned in at the station"
    );
    const status = await f.db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", serial)
      .executeTakeFirstOrThrow();
    expect(status.status).toBe("Consumed");
  });

  test("refuses a used part on a finished job", async () => {
    const serial = `${f.prefix}-tube-done`;
    const job = await jobWithTracked("done", serialItemId, [
      { id: serial, quantity: 1 }
    ]);
    expect(
      (
        await consume(job.trackedMaterialId, job.unitId, [
          { trackedEntityId: serial, quantity: 1 }
        ])
      ).error
    ).toBeNull();
    await f.db
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", job.jobId)
      .execute();

    const result = await scrap(
      job.operationId,
      [
        {
          materialId: job.trackedMaterialId,
          trackedEntityId: serial,
          quantity: 1
        }
      ],
      `${f.prefix}-done`
    );
    expect(result.error?.message).toBe(
      "This job is finished: its used parts can no longer be scrapped"
    );
    expect(await scrapToAccount(job.jobId)).toBe(0);
  });

  test("scraps part of a batch that was used", async () => {
    const lot = `${f.prefix}-lot`;
    const job = await jobWithTracked("batch", batchItemId, [
      { id: lot, quantity: 5 }
    ]);
    expect(
      (
        await consume(job.trackedMaterialId, job.unitId, [
          { trackedEntityId: lot, quantity: 3 }
        ])
      ).error
    ).toBeNull();
    const consumed = await f.db
      .selectFrom("trackedEntity")
      .select(["id", "quantity"])
      .where("itemId", "=", batchItemId)
      .where("status", "=", "Consumed")
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(consumed.quantity)).toBe(3);

    const result = await scrap(
      job.operationId,
      [
        {
          materialId: job.trackedMaterialId,
          trackedEntityId: consumed.id,
          quantity: 2
        }
      ],
      `${f.prefix}-b`
    );
    expect(result.error).toBeNull();

    // The Scrap activity names its jobMaterialScrap row; the Production Record
    // finds the scrapped split child through it.
    const scrapRow = await f.db
      .selectFrom("jobMaterialScrap")
      .select("id")
      .where("idempotencyKey", "=", `${f.prefix}-b`)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const scrappedByRow = await f.db
      .selectFrom("trackedActivity as ta")
      .innerJoin("trackedActivityInput as link", (join) =>
        join
          .onRef("link.trackedActivityId", "=", "ta.id")
          .onRef("link.companyId", "=", "ta.companyId")
      )
      .innerJoin("trackedEntity as te", (join) =>
        join
          .onRef("te.id", "=", "link.trackedEntityId")
          .onRef("te.companyId", "=", "link.companyId")
      )
      .select(["te.status", "link.quantity"])
      .where("ta.companyId", "=", f.companyId)
      .where("ta.type", "=", "Scrap")
      .where(
        sql<string>`ta.attributes->>'Job Material Scrap'`,
        "=",
        scrapRow.id
      )
      .execute();
    expect(
      scrappedByRow.map((row) => [row.status, Number(row.quantity)])
    ).toEqual([["Scrapped", 2]]);

    const pieces = await f.db
      .selectFrom("trackedEntity")
      .select(["status", "quantity"])
      .where("itemId", "=", batchItemId)
      .where("status", "in", ["Consumed", "Scrapped"])
      .where("companyId", "=", f.companyId)
      .orderBy("status")
      .execute();
    expect(pieces.map((p) => [p.status, Number(p.quantity)])).toEqual([
      ["Consumed", 1],
      ["Scrapped", 2]
    ]);
    expect(await issued(job.trackedMaterialId)).toBe(1);
    expect(await scrapToAccount(job.jobId)).toBe(20);
  });

  /**
   * A kit serial with a tube serial inside, pulled into a unit on a job. The
   * kit item is flagged `looseKit` and kept on a kit rack (`rack`) or on an
   * ordinary shelf (`shelf`).
   */
  async function jobWithKitSerial(key: string, kept: "rack" | "shelf") {
    const kitItemId = `${f.prefix}-kit-${key}`;
    const shelfId = `${f.prefix}-shelf-${key}`;
    const kitSerial = `${f.prefix}-kit-${key}-1`;
    const tube = `${f.prefix}-kit-${key}-tube`;
    const job = await jobWithTracked(`kit-${key}`, serialItemId, []);
    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .executeTakeFirstOrThrow();
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: kitItemId,
          readableId: `${f.prefix}-KIT-${key}`,
          name: "Kit",
          type: "Part",
          itemTrackingType: "Serial",
          replenishmentSystem: "Make",
          looseKit: true,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("storageUnit")
        .values({
          id: shelfId,
          name: kept === "rack" ? "Kit rack" : "Station shelf",
          kitRack: kept === "rack",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("pickMethod")
        .values({
          itemId: kitItemId,
          locationId: f.locationId,
          defaultStorageUnitId: shelfId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("trackedEntity")
        .values(
          [kitSerial, tube].map((id) => ({
            id,
            readableId: id,
            quantity: 1,
            status: "Consumed" as const,
            sourceDocument: "Item",
            sourceDocumentId: id === tube ? serialItemId : kitItemId,
            itemId: id === tube ? serialItemId : kitItemId,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    // The kit's method lists the tube it holds.
    const kitMethod =
      (await f.db
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", kitItemId)
        .executeTakeFirst()) ??
      (await f.db
        .insertInto("makeMethod")
        .values({ itemId: kitItemId, companyId: f.companyId, createdBy: USER })
        .returning("id")
        .executeTakeFirstOrThrow());
    await f.db
      .insertInto("methodMaterial")
      .values({
        makeMethodId: kitMethod.id,
        itemId: serialItemId,
        methodType: "Pull from Inventory",
        quantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    const kitMaterial = await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        jobOperationId: job.operationId,
        itemId: kitItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Kit",
        quantity: 1,
        estimatedQuantity: 1,
        quantityIssued: 1,
        requiresSerialTracking: true,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    // The tube went into the kit when it was built; the kit went into the
    // unit on this job.
    const genealogy = [
      {
        id: `${f.prefix}-built-${key}`,
        source: `kit-job-material-${key}`,
        input: tube,
        output: kitSerial
      },
      {
        id: `${f.prefix}-used-${key}`,
        source: kitMaterial.id,
        input: kitSerial,
        output: job.unitId
      }
    ];
    for (const g of genealogy) {
      await f.db
        .insertInto("trackedActivity")
        .values({
          id: g.id,
          type: "Consume",
          sourceDocument: "Job Material",
          sourceDocumentId: g.source,
          attributes: {},
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await f.db
        .insertInto("trackedActivityInput")
        .values({
          trackedActivityId: g.id,
          trackedEntityId: g.input,
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await f.db
        .insertInto("trackedActivityOutput")
        .values({
          trackedActivityId: g.id,
          trackedEntityId: g.output,
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    }
    return {
      ...job,
      jobMakeMethodId: makeMethod.id,
      kitMaterialId: kitMaterial.id,
      kitSerial,
      tube
    };
  }

  test.for(["rack", "shelf"] as const)(
    "scraps a serial inside a kit serial and asks for its replacement (kit on a %s)",
    async (kept) => {
      const job = await jobWithKitSerial(kept, kept);

      // The tube inside is offered, in its kit; the kit serial is not.
      const listed = await getScrappableParts(f.db, {
        companyId: f.companyId,
        jobOperationId: job.operationId
      });
      const kit = listed?.materials.find((m) => m.id === job.kitMaterialId);
      expect(kit?.isKit).toBe(true);
      expect(
        kit?.tracked.map((e) => [e.trackedEntityId, e.kitReadableId])
      ).toEqual([[job.tube, job.kitSerial]]);
      // The kit recorded its tube, so the tube is not also offered by count.
      expect(kit?.parts).toEqual([]);
      expect(
        listed?.materials.flatMap((m) =>
          m.tracked.map((e) => e.trackedEntityId)
        )
      ).not.toContain(job.kitSerial);

      const result = await scrap(
        job.operationId,
        [
          {
            materialId: job.kitMaterialId,
            trackedEntityId: job.tube,
            quantity: 1
          }
        ],
        `${f.prefix}-k-${kept}`
      );
      expect(result.error).toBeNull();

      const statuses = await f.db
        .selectFrom("trackedEntity")
        .select(["id", "status"])
        .where("id", "in", [job.tube, job.kitSerial])
        .execute();
      expect(Object.fromEntries(statuses.map((s) => [s.id, s.status]))).toEqual(
        { [job.tube]: "Scrapped", [job.kitSerial]: "Consumed" }
      );
      // The kit serial stays used; the job needs a tube scanned in. The
      // tube material on the job takes the extra requirement.
      const tubes = await f.db
        .selectFrom("jobMaterial")
        .select(["id", "estimatedQuantity"])
        .where("jobMakeMethodId", "=", job.jobMakeMethodId)
        .where("itemId", "=", serialItemId)
        .execute();
      expect(tubes.map((t) => Number(t.estimatedQuantity))).toEqual([6]);
      expect(await scrapToAccount(job.jobId)).toBe(10);

      // The scrapped tube leaves the kit: it is not offered again by count.
      const after = await getScrappableParts(f.db, {
        companyId: f.companyId,
        jobOperationId: job.operationId
      });
      expect(
        after?.materials.find((m) => m.id === job.kitMaterialId)?.parts ?? []
      ).toEqual([]);
    }
  );
});
