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
  seed,
  USER
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { createBin } from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  issueMaterial as issue,
  postInventoryAdjustment
} from "~/modules/inventory/inventory.service";
import {
  invokePosting,
  type PostingHandles
} from "~/modules/shared/shared.service";

describe("scrap tracked job parts", () => {
  let f: Company;
  let serialItemId: string;
  let batchItemId: string;
  let reasonId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    serialItemId = `${f.prefix}-tube`;
    batchItemId = `${f.prefix}-wire`;
    await seed(f, async (trx) => {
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
    await seed(f, async (trx) => {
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
    children: { trackedEntityId: string; quantity: number }[],
    db: PostingHandles["db"] = f.db
  ) =>
    invokePosting(
      { ...handlesOf(f.ctx), db },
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
    idempotencyKey: string
  ) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "scrapJobPart",
        jobOperationId,
        lines,
        scrapReasonId: reasonId,
        replacement: "Shelf",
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

  for (const givenBack of [
    "never",
    "after",
    "overlapping",
    "reissued"
  ] as const) {
    test(`part of a used batch scrapped at the operation is unscrapped into the bin its issue took it from, at the issue's cost${
      {
        never: "",
        after: ", after the rest was given back",
        overlapping:
          ", when the rest was given back in a transaction begun before the scrap",
        reissued:
          ", when the rest was given back and issued again at another cost in a transaction begun before the scrap"
      }[givenBack]
    }`, async ({ connect }) => {
      const key = `flux-${givenBack}`;
      const itemId = `${f.prefix}-${key}`;
      const lot = `${f.prefix}-${key.toUpperCase()}-1`;
      await seed(f, async (trx) => {
        await trx
          .insertInto("item")
          .values({
            id: itemId,
            readableId: `${f.prefix}-${key.toUpperCase()}`,
            name: "Flux",
            type: "Part",
            itemTrackingType: "Batch",
            replenishmentSystem: "Buy",
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .updateTable("itemCost")
          .set({ unitCost: 10 })
          .where("itemId", "=", itemId)
          .where("companyId", "=", f.companyId)
          .execute();
      });
      const bin = await createBin(f, `${key}-shelf`);
      const adjust = (
        input: Omit<
          Parameters<typeof postInventoryAdjustment>[1],
          "itemId" | "companyId" | "userId"
        >
      ) =>
        invokePosting(
          handlesOf(f.ctx),
          "post-inventory-adjustment",
          { itemId, ...input },
          postInventoryAdjustment
        );
      expect(
        (
          await adjust({
            adjustmentType: "Positive Adjmt.",
            locationId: f.locationId,
            storageUnitId: bin,
            quantity: 5,
            readableId: lot
          })
        ).error
      ).toBeNull();
      const stocked = await f.db
        .selectFrom("trackedEntity")
        .select("id")
        .where("readableId", "=", lot)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      const job = await jobWithTracked(key, itemId, []);
      expect(
        (
          await consume(job.trackedMaterialId, job.unitId, [
            { trackedEntityId: stocked.id, quantity: 3 }
          ])
        ).error
      ).toBeNull();
      const used = await f.db
        .selectFrom("trackedEntity")
        .select("id")
        .where("itemId", "=", itemId)
        .where("status", "=", "Consumed")
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      const scrapTwo = () =>
        scrap(
          job.operationId,
          [
            {
              materialId: job.trackedMaterialId,
              trackedEntityId: used.id,
              quantity: 2
            }
          ],
          `${f.prefix}-${key}`
        );
      const giveBackRest = (db: PostingHandles["db"]) =>
        invokePosting(
          { ...handlesOf(f.ctx), db },
          "issue",
          {
            type: "unconsumeTrackedEntities",
            materialId: job.trackedMaterialId,
            parentTrackedEntityId: job.unitId,
            children: [{ trackedEntityId: used.id, quantity: 1 }]
          },
          issue
        );
      if (givenBack === "overlapping" || givenBack === "reissued") {
        // The return's transaction begins, the scrap commits on another
        // connection, then the return posts: its rows carry the time its
        // transaction began, before the split.
        const returner = await connect();
        try {
          await sql`begin`.execute(returner);
          await sql`select 1`.execute(returner);
          expect((await scrapTwo()).error).toBeNull();
          expect((await giveBackRest(returner)).error).toBeNull();
          if (givenBack === "reissued") {
            // Issued again after the split, though its rows date from
            // before it: a later issue than the one the split came from.
            await seed(f, (trx) =>
              trx
                .updateTable("itemCost")
                .set({ unitCost: 15 })
                .where("itemId", "=", itemId)
                .where("companyId", "=", f.companyId)
                .execute()
            );
            expect(
              (
                await consume(
                  job.trackedMaterialId,
                  job.unitId,
                  [{ trackedEntityId: used.id, quantity: 1 }],
                  returner
                )
              ).error
            ).toBeNull();
          }
        } finally {
          await sql`rollback`.execute(returner);
        }
      } else {
        expect((await scrapTwo()).error).toBeNull();
      }
      const scrapped = await f.db
        .selectFrom("trackedEntity")
        .select("id")
        .where("itemId", "=", itemId)
        .where("status", "=", "Scrapped")
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      if (givenBack === "after") {
        // The good one comes off the job first: the lot it was split from now
        // has a later movement than its issue.
        expect((await giveBackRest(f.db)).error).toBeNull();
      }
      const { returnBeforeSplit, splitNamesIssue } = (
        await sql<{
          returnBeforeSplit: boolean | null;
          splitNamesIssue: boolean | null;
        }>`
          SELECT (
            SELECT split.attributes->>'Issue Movement'
            FROM "trackedActivity" split
            JOIN "trackedActivityOutput" output
              ON output."trackedActivityId" = split.id
             AND output."companyId" = split."companyId"
            WHERE split."companyId" = ${f.companyId} AND split.type = 'Split'
              AND output."trackedEntityId" = ${scrapped.id}
          ) = (
            SELECT issued.id FROM "itemLedger" issued
            WHERE issued."companyId" = ${f.companyId}
              AND issued."trackedEntityId" = ${used.id}
              AND issued."entryType" = 'Consumption' AND issued.quantity < 0
            ORDER BY issued."entryNumber" LIMIT 1
          ) AS "splitNamesIssue",
          (
            SELECT max(back."createdAt") FROM "itemLedger" back
            WHERE back."companyId" = ${f.companyId}
              AND back."trackedEntityId" = ${used.id} AND back.quantity > 0
              AND back."entryNumber" > (
                SELECT min(issued."entryNumber") FROM "itemLedger" issued
                WHERE issued."companyId" = ${f.companyId}
                  AND issued."trackedEntityId" = ${used.id}
                  AND issued."entryType" = 'Consumption'
                  AND issued.quantity < 0
              )
          ) < (
            SELECT split."createdAt"
            FROM "trackedActivity" split
            JOIN "trackedActivityOutput" output
              ON output."trackedActivityId" = split.id
             AND output."companyId" = split."companyId"
            WHERE split."companyId" = ${f.companyId} AND split.type = 'Split'
              AND output."trackedEntityId" = ${scrapped.id}
          ) AS "returnBeforeSplit"
        `.execute(f.db)
      ).rows[0]!;
      // The part costs more today than when the batch was issued.
      await seed(f, (trx) =>
        trx
          .updateTable("itemCost")
          .set({ unitCost: 22 })
          .where("itemId", "=", itemId)
          .where("companyId", "=", f.companyId)
          .execute()
      );

      expect(
        (
          await adjust({
            adjustmentType: "Unscrap",
            trackedEntityId: scrapped.id,
            quantity: 2
          })
        ).error
      ).toBeNull();

      const restored = await f.db
        .selectFrom("itemLedger as l")
        .innerJoin("costLedger as c", (join) =>
          join
            .onRef("c.documentId", "=", "l.id")
            .onRef("c.companyId", "=", "l.companyId")
        )
        .select(["l.locationId", "l.storageUnitId", "l.quantity", "c.cost"])
        .where("l.companyId", "=", f.companyId)
        .where("l.trackedEntityId", "=", scrapped.id)
        .where("l.quantity", ">", 0)
        .execute();
      const pieces = await f.db
        .selectFrom("trackedEntity")
        .select(["status", "quantity"])
        .where("itemId", "=", itemId)
        .where("companyId", "=", f.companyId)
        .orderBy("status")
        .orderBy("quantity", "desc")
        .execute();
      // Two of the three issued at $10 come back to the shelf at $20; the
      // third stays used on the job, or was given back.
      expect({
        restored: restored.map((row) => ({
          ...row,
          quantity: Number(row.quantity),
          cost: Number(row.cost)
        })),
        pieces: pieces.map((p) => [p.status, Number(p.quantity)]),
        returnBeforeSplit,
        // The split names the issue its child came from, so a later issue
        // of the lot cannot stand in for it, whatever its rows' time.
        splitNamesIssue
      }).toEqual({
        restored: [
          {
            locationId: f.locationId,
            storageUnitId: bin,
            quantity: 2,
            cost: 20
          }
        ],
        pieces: [
          ["Available", 2],
          ["Available", 2],
          givenBack === "never" || givenBack === "reissued"
            ? ["Consumed", 1]
            : ["Available", 1]
        ],
        returnBeforeSplit: {
          never: null,
          after: false,
          overlapping: true,
          reissued: true
        }[givenBack],
        splitNamesIssue: true
      });
    });
  }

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
    await seed(f, async (trx) => {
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
    }
  );
});
