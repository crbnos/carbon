// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job receipt and a shipment that fills a line from the same job, on two
// connections. The receipt locks its job, then the item's Average valuation
// lock; the shipment must lock the job before the valuation lock too, or each
// holds what the other needs and Postgres aborts one (40P01). Whichever goes
// second must build on the job row the first one wrote.

import {
  type Company,
  createJob,
  seed,
  USER,
  unwrap
} from "@e2e/helpers/company";
import { handlesOf } from "@e2e/helpers/handles";
import { backendPid, waitUntilBlocked } from "@e2e/helpers/row-lock-race";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import { postShipment } from "~/modules/inventory/inventory.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

/** An Average part made by a job for a sales order line: one unit received,
 *  and a Draft shipment of it filled from the job. */
async function jobFilledShipment(f: Company) {
  await seed(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost: 10 })
      .where("itemId", "=", f.partId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  const job = await createJob(
    { ...f, assemblyId: f.partId, partId: f.assemblyId },
    "race",
    2
  );
  await f.db
    .updateTable("jobMaterial")
    .set({ quantity: 0, estimatedQuantity: 0 })
    .where("companyId", "=", f.companyId)
    .where("id", "=", job.materialId)
    .execute();
  const salesOrderId = `${f.prefix}-so-race`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-RACE",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: f.companyId })
      .execute();
  });
  const line = await f.db
    .insertInto("salesOrderLine")
    .values({
      salesOrderId,
      salesOrderLineType: "Part",
      itemId: f.partId,
      saleQuantity: 2,
      unitPrice: 25,
      methodType: "Make to Order",
      unitOfMeasureCode: "EA",
      locationId: f.locationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .updateTable("job")
    .set({ salesOrderLineId: line.id, salesOrderId })
    .where("companyId", "=", f.companyId)
    .where("id", "=", job.jobId)
    .execute();
  await sql`SELECT complete_job_to_inventory(${job.jobId}, 1::numeric, NULL, ${f.locationId}, ${f.companyId}, ${USER})`.execute(
    f.db
  );
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  const shipped = await f.db
    .selectFrom("shipmentLine")
    .innerJoin("fulfillment", "fulfillment.id", "shipmentLine.fulfillmentId")
    .select(["fulfillment.jobId", "shipmentLine.shippedQuantity"])
    .where("shipmentLine.companyId", "=", f.companyId)
    .where("shipmentLine.shipmentId", "=", shipment.id)
    .execute();
  expect(shipped).toEqual([{ jobId: job.jobId, shippedQuantity: 1 }]);
  return { jobId: job.jobId, lineId: line.id, shipmentId: shipment.id };
}

for (const first of ["shipment", "receipt"] as const) {
  test(`a job receipt and a shipment filled from the same job both count when the ${first} locks the job first`, async ({
    company: f,
    connect
  }) => {
    const holder = await connect();
    const monitor = await connect();
    const receiver = await connect();
    const holderPid = await backendPid(holder);
    let release!: () => void;
    const released = new Promise<void>((done) => {
      release = done;
    });
    let held!: () => void;
    const holding = new Promise<void>((done) => {
      held = done;
    });
    let holdingLock: Promise<void> = Promise.resolve();
    try {
      const { jobId, lineId, shipmentId } = await jobFilledShipment(f);
      holdingLock = holder.transaction().execute(async (trx) => {
        if (first === "shipment") {
          // Parks the shipment after its job lock, before its job update.
          await sql`SELECT 1 FROM "salesOrderLine" WHERE id = ${lineId} FOR NO KEY UPDATE`.execute(
            trx
          );
        } else {
          // Parks the receipt after its job lock, at the valuation lock.
          await sql`SELECT pg_advisory_xact_lock_shared(hashtextextended('sales-return-average:' || ${f.companyId}::text || ':' || ${f.partId}::text, 0))`.execute(
            trx
          );
        }
        held();
        await released;
      });
      void holdingLock.catch(() => undefined);
      await Promise.race([holding, holdingLock]);
      // Read before either posting: a connection busy in one cannot answer.
      const shipperPid = await backendPid(f.db);
      const receiverPid = await backendPid(receiver);

      const ship = () => {
        const shipping = invokePosting(
          handlesOf(f.ctx),
          "post-shipment",
          { type: "post", shipmentId },
          postShipment
        );
        void shipping.catch(() => undefined);
        return shipping;
      };
      const receive = () =>
        sql`SELECT complete_job_to_inventory(${jobId}, 2::numeric, NULL, ${f.locationId}, ${f.companyId}, ${USER})`
          .execute(receiver)
          .then(
            () => null,
            (error: { code?: string }) => error.code ?? "failed"
          );
      let shipping: ReturnType<typeof ship>;
      let receiving: ReturnType<typeof receive>;
      if (first === "shipment") {
        shipping = ship();
        await waitUntilBlocked(monitor, holderPid, shipperPid);
        receiving = receive();
        await waitUntilBlocked(monitor, shipperPid, receiverPid);
      } else {
        receiving = receive();
        await waitUntilBlocked(monitor, holderPid, receiverPid);
        shipping = ship();
        await waitUntilBlocked(monitor, receiverPid, shipperPid);
      }

      release();
      await holdingLock;
      const [shipmentResult, receiptError] = await Promise.all([
        shipping,
        receiving
      ]);
      expect(shipmentResult.error).toBeNull();
      expect(receiptError).toBeNull();

      expect(
        await f.db
          .selectFrom("job")
          .select([
            "quantityShipped",
            "quantityReceivedToInventory",
            "quantityComplete"
          ])
          .where("companyId", "=", f.companyId)
          .where("id", "=", jobId)
          .executeTakeFirstOrThrow()
      ).toEqual({
        quantityShipped: 1,
        quantityReceivedToInventory: 2,
        quantityComplete: 2
      });
    } finally {
      release();
      await holdingLock.catch(() => undefined);
    }
  });
}
