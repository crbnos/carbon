// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// An operator ruins two of five issued brackets and asks the water spider for
// replacements. The scrap reopens the requirement; the water spider delivers
// two brackets from the shelf, which issues them to the operation and closes
// the request. The brackets are consumed once: at the delivery.

import {
  cancelMaterialRequest,
  dismissMaterialRequest
} from "@carbon/database/material-request";
import { datetime } from "@carbon/utils/datetime";
import {
  type Company,
  createCompany,
  createJob,
  createWorkCenter,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import {
  backendPid,
  raceBehindRowLock,
  waitUntilBlocked
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("material request delivery", () => {
  let f: Company;
  let shelfId: string;
  let reasonId: string;
  let boltId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    shelfId = `${f.prefix}-shelf`;
    boltId = `${f.prefix}-bolt`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: boltId,
          readableId: `${f.prefix}-BOLT`,
          name: "Bolt",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("storageUnit")
        .values({
          id: shelfId,
          name: "Bracket shelf",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("pickMethod")
        .values({
          itemId: f.partId,
          locationId: f.locationId,
          defaultStorageUnitId: shelfId,
          companyId: f.companyId,
          createdBy: USER
        })
        .onConflict((oc) =>
          oc.columns(["itemId", "locationId"]).doUpdateSet({
            defaultStorageUnitId: shelfId
          })
        )
        .execute();
    });
    await stockPart(f, 10, f.locationId, shelfId);
    reasonId = (
      await f.db
        .insertInto("scrapReason")
        .values({ name: "Bent", companyId: f.companyId, createdBy: USER })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });

  const post = (input: Record<string, unknown>, db: Company["db"] = f.db) =>
    invokePosting(handlesOf({ ...f.ctx, db }), "issue", input as never, issue);

  const deliver = (
    materialRequestId: string,
    storageUnitId?: string,
    quantity?: number,
    db?: Company["db"]
  ) =>
    post(
      {
        type: "resolveMaterialRequest",
        materialRequestId,
        storageUnitId,
        quantity
      },
      db
    );

  const onShelf = async () =>
    Number(
      (
        await f.db
          .selectFrom("itemLedger")
          .select((eb) => eb.fn.sum<number>("quantity").as("onHand"))
          .where("companyId", "=", f.companyId)
          .where("itemId", "=", f.partId)
          .where("storageUnitId", "=", shelfId)
          .executeTakeFirstOrThrow()
      ).onHand ?? 0
    );

  const issued = async (materialId: string) =>
    Number(
      (
        await f.db
          .selectFrom("jobMaterial")
          .select("quantityIssued")
          .where("id", "=", materialId)
          .executeTakeFirstOrThrow()
      ).quantityIssued ?? 0
    );

  /** A job whose bracket line has all five issued. */
  async function issuedJob(key: string) {
    const job = await createJob(f, key);
    await f.db
      .updateTable("jobMaterial")
      .set({ quantity: 5, estimatedQuantity: 5, quantityIssued: 5 })
      .where("id", "=", job.materialId)
      .execute();
    return job;
  }

  async function scrapTwo(job: Awaited<ReturnType<typeof issuedJob>>) {
    const scrapped = await post({
      type: "scrapJobPart",
      jobOperationId: job.operationId,
      lines: [{ materialId: job.materialId, itemId: f.partId, quantity: 2 }],
      scrapReasonId: reasonId,
      replacement: "Water Spider",
      idempotencyKey: `${f.prefix}-${job.jobId}`
    });
    expect(scrapped.error).toBeNull();
    return (
      await f.db
        .selectFrom("materialRequest")
        .select(["id", "jobMaterialId", "quantity"])
        .where("jobOperationId", "=", job.operationId)
        .executeTakeFirstOrThrow()
    ).id;
  }

  test("a water spider scrap of issued parts reopens the requirement and takes nothing off the shelf", async () => {
    const job = await issuedJob("reopen");
    const before = await onShelf();

    const requestId = await scrapTwo(job);

    expect(await issued(job.materialId)).toBe(3);
    expect(await onShelf()).toBe(before);
    const request = await f.db
      .selectFrom("materialRequest")
      .select(["jobMaterialId", "quantity", "status"])
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect({ ...request, quantity: Number(request.quantity) }).toEqual({
      jobMaterialId: job.materialId,
      quantity: 2,
      status: "Open"
    });
  });

  test("delivering issues from the chosen bin and resolves the request, once", async () => {
    const job = await issuedJob("deliver");
    const requestId = await scrapTwo(job);
    const before = await onShelf();

    const results = await Promise.all([
      deliver(requestId, shelfId, 2),
      deliver(requestId, shelfId, 2)
    ]);
    expect(results.map((r) => r.error)).toEqual([null, null]);

    // Two copies of one delivery issue two brackets, not four.
    expect(await onShelf()).toBe(before - 2);
    expect(await issued(job.materialId)).toBe(5);
    const request = await f.db
      .selectFrom("materialRequest")
      .select(["status", "storageUnitId", "deliveredQuantity"])
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect({
      ...request,
      deliveredQuantity: Number(request.deliveredQuantity)
    }).toEqual({
      status: "Resolved",
      storageUnitId: shelfId,
      deliveredQuantity: 2
    });
  });

  test("a bin holding less than the delivery is refused, and the request stays open", async () => {
    const job = await issuedJob("short");
    const requestId = await scrapTwo(job);
    const before = await onShelf();

    const result = await deliver(requestId, shelfId, before + 1);

    expect(result.error?.message).toMatch(/^Not enough/);
    expect(await onShelf()).toBe(before);
    const request = await f.db
      .selectFrom("materialRequest")
      .select("status")
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect(request.status).toBe("Open");
  });

  test("a part request closed without a bin moves no stock, and a quantity alone is refused", async () => {
    const job = await issuedJob("close");
    const requestId = await scrapTwo(job);
    const before = await onShelf();

    expect((await deliver(requestId, undefined, 2)).error?.message).toBe(
      "Choose the bin to deliver from"
    );
    expect((await deliver(requestId)).error).toBeNull();

    expect(await onShelf()).toBe(before);
    expect(await issued(job.materialId)).toBe(3);
    const request = await f.db
      .selectFrom("materialRequest")
      .select(["status", "storageUnitId", "deliveredQuantity"])
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect(request).toEqual({
      status: "Resolved",
      storageUnitId: null,
      deliveredQuantity: null
    });
  });

  test("a note-only request resolves with no stock", async () => {
    const job = await createJob(f, "note");
    const request = await f.db
      .insertInto("materialRequest")
      .values({
        companyId: f.companyId,
        locationId: f.locationId,
        jobOperationId: job.operationId,
        note: "Gloves",
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const before = await onShelf();

    expect((await deliver(request.id)).error).toBeNull();

    expect(await onShelf()).toBe(before);
    const resolved = await f.db
      .selectFrom("materialRequest")
      .select(["status", "storageUnitId"])
      .where("id", "=", request.id)
      .executeTakeFirstOrThrow();
    expect(resolved).toEqual({ status: "Resolved", storageUnitId: null });
  });
  test("a request is dismissed once, keeps its first reason, and is not delivered after", async ({
    client
  }) => {
    const dismiss = (materialRequestId: string, reason: string) =>
      dismissMaterialRequest(client, {
        companyId: f.companyId,
        userId: USER,
        materialRequestId,
        reason,
        at: datetime.timestamp()
      });
    const job = await issuedJob("dismiss");
    const requestId = await scrapTwo(job);
    const before = await onShelf();

    expect((await dismiss(requestId, "Duplicate")).error).toBeNull();
    expect((await dismiss(requestId, "Changed my mind")).error).toBe(
      "A Dismissed material request is final: it cannot move to Dismissed."
    );

    expect(await onShelf()).toBe(before);
    const request = await f.db
      .selectFrom("materialRequest")
      .select(["status", "dismissedReason"])
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect(request).toEqual({
      status: "Dismissed",
      dismissedReason: "Duplicate"
    });

    expect((await deliver(requestId, shelfId, 2)).error?.message).toBe(
      "A Dismissed material request is final: it cannot move to Resolved."
    );
    expect(await onShelf()).toBe(before);
  });
  test("only its requester cancels a request, once, and it is not delivered after", async ({
    client
  }) => {
    const cancel = (materialRequestId: string, userId: string) =>
      cancelMaterialRequest(client, {
        companyId: f.companyId,
        userId,
        materialRequestId,
        at: datetime.timestamp()
      });
    const job = await issuedJob("cancel");
    const requestId = await scrapTwo(job);
    const before = await onShelf();

    // Someone else's request reads as missing: it is not theirs to see moved.
    expect((await cancel(requestId, `${f.prefix}-someone-else`)).error).toBe(
      "Material request not found"
    );
    expect((await cancel(requestId, USER)).error).toBeNull();
    expect((await cancel(requestId, USER)).error).toBe(
      "A Cancelled material request is final: it cannot move to Cancelled."
    );

    expect(await onShelf()).toBe(before);
    const request = await f.db
      .selectFrom("materialRequest")
      .select(["status", "resolvedAt", "updatedBy"])
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect(request).toEqual({
      status: "Cancelled",
      resolvedAt: null,
      updatedBy: USER
    });

    expect((await deliver(requestId, shelfId, 2)).error?.message).toBe(
      "A Cancelled material request is final: it cannot move to Resolved."
    );
    expect(await onShelf()).toBe(before);
  });

  // The bin is checked for the part asked for, so the draw must be that part.
  test("a request whose job line now names another part is delivered as an extra part from the bin", async () => {
    const job = await issuedJob("another-part");
    const requestId = await scrapTwo(job);
    await f.db
      .updateTable("jobMaterial")
      .set({ itemId: boltId })
      .where("id", "=", job.materialId)
      .where("companyId", "=", f.companyId)
      .execute();
    const before = await onShelf();

    expect((await deliver(requestId, shelfId, 2)).error).toBeNull();

    expect(await onShelf()).toBe(before - 2);
    expect(await issued(job.materialId)).toBe(3);
  });

  // The job makes the part, so it comes from where it is made, not a bin.
  test("a request whose job line is made to order is brought and resolved, never drawn from a bin", async () => {
    const job = await issuedJob("made-to-order");
    const requestId = await scrapTwo(job);
    await f.db
      .updateTable("jobMaterial")
      .set({ methodType: "Make to Order" })
      .where("id", "=", job.materialId)
      .where("companyId", "=", f.companyId)
      .execute();
    const before = await onShelf();

    expect((await deliver(requestId, shelfId, 2)).error?.message).toBe(
      "The job makes this part: bring it from where it is made and resolve the request"
    );
    expect((await deliver(requestId)).error).toBeNull();

    expect(await onShelf()).toBe(before);
    expect(await issued(job.materialId)).toBe(3);
  });

  /** An open request on a fresh job, for `itemId` and on `jobMaterialId`. */
  async function openRequest(
    key: string,
    itemId: string,
    jobMaterialId: string | null = null
  ) {
    const job = await createJob(f, key);
    const request = await f.db
      .insertInto("materialRequest")
      .values({
        companyId: f.companyId,
        locationId: f.locationId,
        jobOperationId: job.operationId,
        itemId,
        jobMaterialId,
        quantity: 1,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { job, requestId: request.id };
  }

  test("a part the job does not list is added to it as an extra line, and the answer says so", async () => {
    const { job, requestId } = await openRequest("extra", f.partId);

    const result = await deliver(requestId, shelfId, 1);

    expect(result.error).toBeNull();
    expect(result.data?.message).toBe(
      "Delivered, and added to the job as an extra part"
    );
    const lines = await f.db
      .selectFrom("jobMaterial")
      .select(["id", "quantityIssued"])
      .where("jobId", "=", job.jobId)
      .where("itemId", "=", f.partId)
      .orderBy("id")
      .execute();
    // The planned line keeps what it had; the extra line holds the delivery.
    expect(
      lines
        .map((line) => ({
          planned: line.id === job.materialId,
          issued: Number(line.quantityIssued)
        }))
        .sort((a, b) => Number(b.planned) - Number(a.planned))
    ).toEqual([
      { planned: true, issued: 0 },
      { planned: false, issued: 1 }
    ]);
  });

  test("a tool is lent, not used up: delivering it from a bin is refused", async () => {
    const toolId = `${f.prefix}-driver`;
    await f.db
      .insertInto("item")
      .values({
        id: toolId,
        readableId: `${f.prefix}-DRIVER`,
        name: "Torque driver",
        type: "Tool",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    const { requestId } = await openRequest("tool", toolId);

    const result = await deliver(requestId, shelfId, 1);

    expect(result.error?.message).toBe(
      "Tools and fixtures are lent, not used up: bring it and resolve the request"
    );
    // Brought and resolved, it moves no stock.
    expect((await deliver(requestId)).error).toBeNull();
  });

  test("a bin that is not at the request's location is refused by where it is", async () => {
    const { requestId } = await openRequest("elsewhere", f.partId);
    const before = await onShelf();

    const result = await deliver(requestId, `${f.prefix}-nowhere`, 1);

    expect(result.error?.message).toBe(
      "That bin is not at this request's location"
    );
    expect(await onShelf()).toBe(before);
  });

  test("a retried delivery answers as the first did; any other answer to a resolved request is refused", async () => {
    const job = await issuedJob("replay");
    const requestId = await scrapTwo(job);
    expect((await deliver(requestId, shelfId, 2)).error).toBeNull();
    const before = await onShelf();

    const replay = await deliver(requestId, shelfId, 2);
    expect(replay.error).toBeNull();
    expect(replay.data).toMatchObject({ alreadyResolved: true });

    for (const other of [deliver(requestId, shelfId, 1), deliver(requestId)]) {
      expect((await other).error?.message).toBe(
        "This request was already resolved another way"
      );
    }
    expect(await onShelf()).toBe(before);
    expect(await issued(job.materialId)).toBe(5);
  });

  test("only a warehouse bin is delivered from: not an inactive one, a station's lineside bin, or one whose stock does not count", async () => {
    const workCenterId = await createWorkCenter(f);
    const bins = {
      inactive: { active: false },
      lineside: { workCenterId },
      held: { nettable: false }
    };
    await f.db
      .insertInto("storageUnit")
      .values(
        Object.entries(bins).map(([key, values]) => ({
          id: `${f.prefix}-${key}`,
          name: key,
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER,
          ...values
        }))
      )
      .execute();
    const { requestId } = await openRequest("warehouse", f.partId);

    const refusals = [];
    for (const key of Object.keys(bins)) {
      refusals.push(
        (await deliver(requestId, `${f.prefix}-${key}`, 1)).error?.message
      );
    }

    expect(refusals).toEqual([
      "That bin is inactive",
      "That bin is a station's lineside bin: deliver from a warehouse bin",
      "That bin holds stock that is not available to use"
    ]);
    const request = await f.db
      .selectFrom("materialRequest")
      .select("status")
      .where("id", "=", requestId)
      .executeTakeFirstOrThrow();
    expect(request.status).toBe("Open");
  });

  // The posting decides to issue to the line from a read before its lock.
  test("a job line moved to another part while the delivery waits for it is refused, not issued to", async ({
    connect
  }) => {
    const job = await issuedJob("line-moves");
    const requestId = await scrapTwo(job);
    const before = await onShelf();
    const [holder, poster] = await Promise.all([connect(), connect()]);

    let delivered: ReturnType<typeof deliver> | undefined;
    await holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("jobMaterial")
        .select("id")
        .where("id", "=", job.materialId)
        .forUpdate()
        .execute();
      delivered = deliver(requestId, shelfId, 2, poster);
      // The holder's one connection is this transaction: poll through it.
      await waitUntilBlocked(
        trx,
        await backendPid(trx),
        await backendPid(poster)
      );
      await trx
        .updateTable("jobMaterial")
        .set({ itemId: boltId })
        .where("id", "=", job.materialId)
        .where("companyId", "=", f.companyId)
        .execute();
    });

    expect((await delivered!).error?.message).toBe(
      "The job's line for this part changed. Deliver it again."
    );
    expect(await onShelf()).toBe(before);
    expect(await issued(job.materialId)).toBe(3);
  });

  test("two feeders delivering one request at once issue it once", async ({
    connect
  }) => {
    const job = await issuedJob("two-feeders");
    const requestId = await scrapTwo(job);
    const before = await onShelf();

    const results = await raceBehindRowLock(
      connect,
      { table: "materialRequest", id: requestId },
      [0, 1].map(
        () => (db: Company["db"]) => deliver(requestId, shelfId, 2, db)
      )
    );

    expect(results.map((result) => result.error)).toEqual([null, null]);
    expect(
      results.filter((result) => result.data?.alreadyResolved)
    ).toHaveLength(1);
    expect(await onShelf()).toBe(before - 2);
    expect(await issued(job.materialId)).toBe(5);
  });

  test("two requests drawing a bin's last parts at once: one delivers, the other is refused, and the bin never goes negative", async ({
    connect
  }) => {
    const lastBin = `${f.prefix}-last`;
    await f.db
      .insertInto("storageUnit")
      .values({
        id: lastBin,
        name: "Last three",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await stockPart(f, 3, f.locationId, lastBin);
    const job = await createJob(f, "last-parts");
    const requests = await f.db
      .insertInto("materialRequest")
      .values(
        [0, 1].map(() => ({
          companyId: f.companyId,
          locationId: f.locationId,
          jobOperationId: job.operationId,
          itemId: f.partId,
          jobMaterialId: job.materialId,
          quantity: 3,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute();

    const results = await raceBehindRowLock(
      connect,
      { table: "jobOperation", id: job.operationId },
      requests.map(
        ({ id }) =>
          (db: Company["db"]) =>
            deliver(id, lastBin, 3, db)
      )
    );

    expect(
      results.map((result) => (result.error ? "refused" : "delivered")).sort()
    ).toEqual(["delivered", "refused"]);
    expect(results.find((result) => result.error)?.error?.message).toMatch(
      /^Not enough/
    );
    const inBin = await f.db
      .selectFrom("itemLedger")
      .select((eb) => eb.fn.sum<number>("quantity").as("onHand"))
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.partId)
      .where("storageUnitId", "=", lastBin)
      .executeTakeFirstOrThrow();
    expect(Number(inBin.onHand)).toBe(0);
  });
});
