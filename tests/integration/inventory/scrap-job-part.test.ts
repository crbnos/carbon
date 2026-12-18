// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// An operator scraps two tubes out of a kit and replaces them from the shelf.
// The kit stays whole, so the stock movement is a scrap of two tubes from the
// tube's shelf bin, posted to the scrap account, booked once however often
// the request is retried.

import { getScrappableParts } from "@carbon/database/scrappable-parts";
import {
  type Company,
  createCompany,
  createJob,
  seed,
  USER
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("scrap job part", () => {
  let f: Company;
  /** A kit (`looseKit`) on the kit rack. */
  let kitItemId: string;
  /** A kit on the ordinary tube shelf. */
  let flaggedKitItemId: string;
  /** Built like a kit and kept on the kit rack, but not flagged. */
  let rackItemId: string;
  /** A kit that also holds a batch-tracked glow plug. */
  let plugKitItemId: string;
  /** The glow plug: batch-tracked. */
  let plugItemId: string;
  let shelfId: string;
  let reasonId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    kitItemId = `${f.prefix}-kit`;
    flaggedKitItemId = `${f.prefix}-kit-flag`;
    rackItemId = `${f.prefix}-kit-rack-only`;
    plugKitItemId = `${f.prefix}-kit-plug`;
    plugItemId = `${f.prefix}-plug`;
    shelfId = `${f.prefix}-shelf`;
    const rackId = `${f.prefix}-rack`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("item")
        .values([
          ...[kitItemId, flaggedKitItemId, rackItemId, plugKitItemId].map(
            (id) => ({
              id,
              readableId: id.toUpperCase(),
              name: "Fuel injector kit",
              type: "Part" as const,
              itemTrackingType: "Inventory" as const,
              replenishmentSystem: "Make" as const,
              looseKit: id !== rackItemId,
              companyId: f.companyId,
              createdBy: USER
            })
          ),
          {
            id: plugItemId,
            readableId: plugItemId.toUpperCase(),
            name: "Glow plug",
            type: "Part" as const,
            itemTrackingType: "Batch" as const,
            replenishmentSystem: "Buy" as const,
            // Flagged, yet a tracked part never comes off the shelf.
            operatorPicksScrapReplacement: true,
            companyId: f.companyId,
            createdBy: USER
          }
        ])
        .execute();
      await trx
        .insertInto("storageUnit")
        .values([
          {
            id: rackId,
            name: "Kit rack",
            kitRack: true,
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          },
          {
            id: shelfId,
            name: "Tube shelf",
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          }
        ])
        .execute();
      await trx
        .insertInto("pickMethod")
        .values([
          ...[kitItemId, rackItemId].map((itemId) => ({
            itemId,
            locationId: f.locationId,
            defaultStorageUnitId: rackId,
            companyId: f.companyId,
            createdBy: USER
          })),
          ...[f.partId, flaggedKitItemId].map((itemId) => ({
            itemId,
            locationId: f.locationId,
            defaultStorageUnitId: shelfId,
            companyId: f.companyId,
            createdBy: USER
          }))
        ])
        .onConflict((oc) =>
          oc.columns(["itemId", "locationId"]).doUpdateSet((eb) => ({
            defaultStorageUnitId: eb.ref("excluded.defaultStorageUnitId")
          }))
        )
        .execute();
      // The tubes are line-side stock: the operator may grab replacements.
      await trx
        .updateTable("item")
        .set({ operatorPicksScrapReplacement: true })
        .where("id", "=", f.partId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ unitCost: 4 })
        .where("itemId", "=", f.partId)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ unitCost: 18 })
        .where("itemId", "=", plugItemId)
        .where("companyId", "=", f.companyId)
        .execute();
    });

    // Each kit holds five tubes; the plug kit also holds a glow plug.
    for (const itemId of [
      kitItemId,
      flaggedKitItemId,
      rackItemId,
      plugKitItemId
    ]) {
      const method =
        (await f.db
          .selectFrom("makeMethod")
          .select("id")
          .where("itemId", "=", itemId)
          .executeTakeFirst()) ??
        (await f.db
          .insertInto("makeMethod")
          .values({ itemId, companyId: f.companyId, createdBy: USER })
          .returning("id")
          .executeTakeFirstOrThrow());
      await f.db
        .insertInto("methodMaterial")
        .values(
          [
            { itemId: f.partId, quantity: 5 },
            ...(itemId === plugKitItemId
              ? [{ itemId: plugItemId, quantity: 1 }]
              : [])
          ].map((part) => ({
            ...part,
            makeMethodId: method.id,
            methodType: "Pull from Inventory" as const,
            unitOfMeasureCode: "EA",
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    }

    reasonId = (
      await f.db
        .insertInto("scrapReason")
        .values({ name: "Bent", companyId: f.companyId, createdBy: USER })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });

  /** A job that pulls one kit at its operation. */
  async function jobWithKit(key: string, itemId = kitItemId) {
    const job = await createJob(f, key);
    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .executeTakeFirstOrThrow();
    const kit = await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        jobOperationId: job.operationId,
        itemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Fuel injector kit",
        quantity: 1,
        estimatedQuantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { ...job, kitMaterialId: kit.id };
  }

  type Line = { materialId: string; itemId: string; quantity: number };
  const scrapLines = (input: {
    jobOperationId: string;
    lines: Line[];
    replacement: "Shelf" | "Water Spider";
    idempotencyKey: string;
  }) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      { type: "scrapJobPart", scrapReasonId: reasonId, ...input },
      issue
    );
  /** One part, as a tap on a single row does. */
  const scrap = ({
    materialId,
    itemId,
    quantity,
    ...rest
  }: Line & {
    jobOperationId: string;
    replacement: "Shelf" | "Water Spider";
    idempotencyKey: string;
  }) => scrapLines({ ...rest, lines: [{ materialId, itemId, quantity }] });

  const scrapRows = (jobId: string) =>
    f.db
      .selectFrom("itemLedger")
      .select(["quantity", "storageUnitId", "scrapReasonId", "documentLineId"])
      .where("documentType", "=", "Scrap")
      .where("documentId", "=", jobId)
      .execute();

  test("scraps two tubes of a kit from the shelf, once per key", async () => {
    const job = await jobWithKit("shelf");
    const input = {
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: f.partId,
      quantity: 2,
      replacement: "Shelf" as const,
      idempotencyKey: `${f.prefix}-shelf`
    };

    const results = await Promise.all([scrap(input), scrap(input)]);
    expect(results.map((r) => r.error)).toEqual([null, null]);
    expect((await scrap(input)).error).toBeNull();

    const event = await f.db
      .selectFrom("jobMaterialScrap")
      .selectAll()
      .where("idempotencyKey", "=", input.idempotencyKey)
      .execute();
    expect(event).toHaveLength(1);
    expect(Number(event[0].quantity)).toBe(2);
    expect(event[0].materialRequestId).toBeNull();

    const rows = await scrapRows(job.jobId);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].quantity)).toBe(-2);
    expect(rows[0].storageUnitId).toBe(shelfId);
    expect(rows[0].scrapReasonId).toBe(reasonId);
    expect(rows[0].documentLineId).toBe(event[0].id);

    // Two tubes at 4 to the scrap account; the kit line is untouched.
    const scrapLines = await f.db
      .selectFrom("journalLine")
      .select("amount")
      .where("accountId", "=", `${f.prefix}-scrap`)
      .where("documentId", "=", job.jobId)
      .execute();
    expect(scrapLines.reduce((sum, l) => sum + Number(l.amount), 0)).toBe(8);
    const kit = await f.db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", job.kitMaterialId)
      .executeTakeFirstOrThrow();
    expect(Number(kit.quantityIssued ?? 0)).toBe(0);
  });

  test("lists and scraps the parts of a kit flagged on the item, on an ordinary shelf", async () => {
    const job = await jobWithKit("flag", flaggedKitItemId);
    const listed = await getScrappableParts(f.db, {
      companyId: f.companyId,
      jobOperationId: job.operationId
    });
    const kit = listed?.materials.find((m) => m.id === job.kitMaterialId);
    expect(kit?.isKit).toBe(true);
    expect(kit?.parts.map((p) => [p.itemId, p.perKit, p.quantity])).toEqual([
      [f.partId, 5, 5]
    ]);

    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: f.partId,
      quantity: 2,
      replacement: "Shelf",
      idempotencyKey: `${f.prefix}-flag`
    });
    expect(result.error).toBeNull();
    const rows = await scrapRows(job.jobId);
    expect(rows.map((r) => [Number(r.quantity), r.storageUnitId])).toEqual([
      [-2, shelfId]
    ]);
  });

  test("a part kept on a kit rack without the Loose Kit flag is scrapped whole, not as a kit", async () => {
    const job = await jobWithKit("rack-only", rackItemId);
    const listed = await getScrappableParts(f.db, {
      companyId: f.companyId,
      jobOperationId: job.operationId
    });
    const material = listed?.materials.find((m) => m.id === job.kitMaterialId);
    expect(
      material && {
        isKit: material.isKit,
        parts: material.parts.map((p) => [p.itemId, p.perKit, p.quantity])
      }
    ).toEqual({ isKit: false, parts: [[rackItemId, null, 1]] });
  });

  test("refuses the shelf for a part not set to come off it", async () => {
    const job = await jobWithKit("unflagged-shelf", rackItemId);
    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: rackItemId,
      quantity: 1,
      replacement: "Shelf",
      idempotencyKey: `${f.prefix}-unflagged-shelf`
    });
    expect(result.error?.message).toBe(
      `${rackItemId.toUpperCase()} is not set to come off the shelf: ask the water spider`
    );
    expect(await scrapRows(job.jobId)).toHaveLength(0);
  });

  test("asks the water spider for a part not set to come off the shelf", async () => {
    const job = await jobWithKit("unflagged-spider", rackItemId);
    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: rackItemId,
      quantity: 1,
      replacement: "Water Spider",
      idempotencyKey: `${f.prefix}-unflagged-spider`
    });
    expect(result.error).toBeNull();
    const request = await f.db
      .selectFrom("jobMaterialScrap as s")
      .innerJoin("materialRequest as r", "r.id", "s.materialRequestId")
      .select(["r.itemId", "r.quantity"])
      .where("s.idempotencyKey", "=", `${f.prefix}-unflagged-spider`)
      .executeTakeFirstOrThrow();
    expect([request.itemId, Number(request.quantity)]).toEqual([rackItemId, 1]);
  });

  test("asks the water spider for tubes of a kit: relieved from WIP, nothing off the shelf", async () => {
    const job = await jobWithKit("spider");
    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: f.partId,
      quantity: 2,
      replacement: "Water Spider",
      idempotencyKey: `${f.prefix}-spider`
    });
    expect(result.error).toBeNull();

    const request = await f.db
      .selectFrom("jobMaterialScrap as s")
      .innerJoin("materialRequest as r", "r.id", "s.materialRequestId")
      .select([
        "r.itemId",
        "r.jobOperationId",
        "r.jobMaterialId",
        "r.quantity",
        "r.status"
      ])
      .where("s.idempotencyKey", "=", `${f.prefix}-spider`)
      .executeTakeFirstOrThrow();
    // The tubes went into the kit, so the replacement issues as its own line.
    expect({ ...request, quantity: Number(request.quantity) }).toEqual({
      itemId: f.partId,
      jobOperationId: job.operationId,
      jobMaterialId: null,
      quantity: 2,
      status: "Open"
    });
    // The replacement is issued when the request resolves, not now.
    expect(await scrapRows(job.jobId)).toHaveLength(0);
  });

  test("scraps a loose material mid-job and leaves what was issued alone", async () => {
    // Five tubes on the job, all issued; two get ruined at the weld.
    const job = await createJob(f, "loose");
    await f.db
      .updateTable("jobMaterial")
      .set({ quantity: 5, estimatedQuantity: 5, quantityIssued: 5 })
      .where("id", "=", job.materialId)
      .execute();

    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.materialId,
      itemId: f.partId,
      quantity: 2,
      replacement: "Shelf",
      idempotencyKey: `${f.prefix}-loose`
    });
    expect(result.error).toBeNull();

    const rows = await scrapRows(job.jobId);
    expect(rows.map((r) => [Number(r.quantity), r.storageUnitId])).toEqual([
      [-2, shelfId]
    ]);
    // The three good tubes and the two replacements still cover the five.
    const tubes = await f.db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", job.materialId)
      .executeTakeFirstOrThrow();
    expect(Number(tubes.quantityIssued)).toBe(5);
  });

  test("scraps what one bad weld ruined in one go: tubes from the kit and a loose part", async () => {
    const job = await jobWithKit("weld");
    const input = {
      jobOperationId: job.operationId,
      lines: [
        { materialId: job.kitMaterialId, itemId: f.partId, quantity: 2 },
        { materialId: job.materialId, itemId: f.partId, quantity: 1 }
      ],
      replacement: "Water Spider" as const,
      idempotencyKey: `${f.prefix}-weld`
    };
    expect((await scrapLines(input)).error).toBeNull();
    expect((await scrapLines(input)).error).toBeNull();

    // The loose tube was never issued, so it is written off the shelf; the
    // kit's tubes went into the kit and are relieved from WIP.
    const rows = await scrapRows(job.jobId);
    expect(rows.map((r) => Number(r.quantity))).toEqual([-1]);
    const requests = await f.db
      .selectFrom("materialRequest")
      .select(["jobMaterialId", "quantity"])
      .where("jobOperationId", "=", job.operationId)
      .execute();
    // One request per material line, so each resolve issues to its line.
    expect(
      requests
        .map((r) => [r.jobMaterialId, Number(r.quantity)])
        .sort((a, b) => Number(a[1]) - Number(b[1]))
    ).toEqual([
      [job.materialId, 1],
      [null, 2]
    ]);
  });

  test("refuses a part that is not in the kit", async () => {
    const job = await jobWithKit("foreign");
    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: kitItemId,
      quantity: 1,
      replacement: "Shelf",
      idempotencyKey: `${f.prefix}-foreign`
    });
    expect(result.error?.message).toBe(
      "This part cannot be scrapped at this operation"
    );
    expect(await scrapRows(job.jobId)).toHaveLength(0);
  });

  test("lists a tracked part of a kit with no batch recorded, and asks the water spider for it", async () => {
    // A glow plug went into the kit, but no batch of it was recorded.
    const job = await jobWithKit("plug", plugKitItemId);
    const listed = await getScrappableParts(f.db, {
      companyId: f.companyId,
      jobOperationId: job.operationId
    });
    const kit = listed?.materials.find((m) => m.id === job.kitMaterialId);
    expect(kit?.parts.map((p) => [p.itemId, p.perKit, p.quantity])).toEqual(
      expect.arrayContaining([
        [f.partId, 5, 5],
        [plugItemId, 1, 1]
      ])
    );

    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: plugItemId,
      quantity: 1,
      replacement: "Water Spider",
      idempotencyKey: `${f.prefix}-plug`
    });
    expect(result.error).toBeNull();

    // Its cost leaves WIP, nothing comes off the shelf, and the water
    // spider brings a plug: the station scans its batch in.
    const toScrap = await f.db
      .selectFrom("journalLine")
      .select("amount")
      .where("accountId", "=", `${f.prefix}-scrap`)
      .where("documentId", "=", job.jobId)
      .execute();
    expect(toScrap.reduce((sum, l) => sum + Number(l.amount), 0)).toBe(18);
    expect(await scrapRows(job.jobId)).toHaveLength(0);
    const request = await f.db
      .selectFrom("materialRequest")
      .select(["itemId", "jobMaterialId", "quantity"])
      .where("jobOperationId", "=", job.operationId)
      .executeTakeFirstOrThrow();
    expect({ ...request, quantity: Number(request.quantity) }).toEqual({
      itemId: plugItemId,
      jobMaterialId: null,
      quantity: 1
    });
    // The request names no unit, so the job itself needs a plug batch.
    const plugs = await f.db
      .selectFrom("jobMaterial")
      .select(["estimatedQuantity", "requiresBatchTracking"])
      .where("jobId", "=", job.jobId)
      .where("itemId", "=", plugItemId)
      .execute();
    expect(
      plugs.map((p) => [Number(p.estimatedQuantity), p.requiresBatchTracking])
    ).toEqual([[1, true]]);
  });

  test("refuses a tracked part of a kit off the shelf, even when flagged: the shelf holds its batches", async () => {
    const job = await jobWithKit("plug-shelf", plugKitItemId);
    const result = await scrap({
      jobOperationId: job.operationId,
      materialId: job.kitMaterialId,
      itemId: plugItemId,
      quantity: 1,
      replacement: "Shelf",
      idempotencyKey: `${f.prefix}-plug-shelf`
    });
    expect(result.error?.message).toBe(
      "Ask the water spider for a tracked part: its serial or batch is scanned in at the station"
    );
    expect(await scrapRows(job.jobId)).toHaveLength(0);
  });
});
