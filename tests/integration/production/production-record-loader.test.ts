// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Production Record built from a job's real postings: lots received on
// purchase orders (create + post-receipt), consumed, given back and merged
// through the `issue` posting, then read by the real loader.

import { loadProductionRecord } from "@carbon/database/production-record-reads";
import {
  type Company,
  createCompany,
  createJob,
  seed,
  USER,
  unwrap
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  issueMaterial as issue,
  postReceipt
} from "~/modules/inventory/inventory.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

describe("production record loader", () => {
  let f: Company;
  let lotItemId: string;
  let lotItem: string;
  let binId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    lotItemId = `${f.prefix}-resin`;
    lotItem = `${f.prefix}-RESIN`;
    binId = `${f.prefix}-fg-bin`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: lotItemId,
          readableId: lotItem,
          name: "Resin",
          type: "Part",
          itemTrackingType: "Batch",
          unitOfMeasureCode: "EA",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ unitCost: 10 })
        .where("itemId", "=", lotItemId)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .insertInto("storageUnit")
        .values({
          id: binId,
          name: "FG-1",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
  });

  /** Receives `quantity` of the lot item as batch `batch` on a new purchase order. */
  async function receiveLot(key: string, batch: string, quantity: number) {
    const purchaseOrderId = `${f.prefix}-po-${key}`;
    await seed(f, async (trx) => {
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId: f.supplierId, companyId: f.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrder")
        .values({
          id: purchaseOrderId,
          purchaseOrderId: `PO-${key}`,
          supplierId: f.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderDelivery")
        .values({
          id: purchaseOrderId,
          locationId: f.locationId,
          companyId: f.companyId
        })
        .execute();
      await trx
        .insertInto("purchaseOrderLine")
        .values({
          purchaseOrderId,
          purchaseOrderLineType: "Part",
          itemId: lotItemId,
          purchaseQuantity: quantity,
          supplierUnitPrice: 10,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    const created = unwrap(
      await invokeCreate(handlesOf(f.ctx), {
        type: "receiptFromPurchaseOrder",
        purchaseOrderId,
        locationId: f.locationId
      })
    );
    const line = await f.db
      .selectFrom("receiptLine")
      .select("id")
      .where("receiptId", "=", created.id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await sql`SELECT update_receipt_line_batch_tracking(
        ${line.id}, ${created.id}, ${batch}, ${quantity}
      )`.execute(f.db);
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-receipt",
        { type: "post", receiptId: created.id },
        postReceipt
      )
    );
    const receipt = await f.db
      .selectFrom("receipt")
      .select("receiptId")
      .where("id", "=", created.id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const lot = await f.db
      .selectFrom("trackedEntity")
      .select("id")
      .where(sql<boolean>`attributes ->> 'Receipt' = ${created.id}`)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    return {
      lotId: lot.id,
      receipt: receipt.receiptId,
      purchaseOrder: `PO-${key}`
    };
  }

  /** A job with a batch-tracked material line and the unit it builds. */
  async function jobWithLotLine(key: string, quantity: number) {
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
        itemId: lotItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Resin",
        quantity,
        estimatedQuantity: quantity,
        requiresBatchTracking: true,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const unitId = `${f.prefix}-unit-${key}`;
    await seed(f, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          quantity: 1,
          status: "Reserved",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          itemId: f.assemblyId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return { jobId: job.jobId, materialId: material.id, unitId };
  }

  const post = (
    type: "trackedEntitiesToOperation" | "unconsumeTrackedEntities",
    line: { materialId: string; unitId: string },
    trackedEntityId: string,
    quantity: number
  ) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type,
        materialId: line.materialId,
        parentTrackedEntityId: line.unitId,
        children: [{ trackedEntityId, quantity }],
        ...(type === "trackedEntitiesToOperation"
          ? { allowOverIssue: true }
          : {})
      },
      issue
    );

  const recordOf = async (jobId: string) =>
    (await loadProductionRecord(f.db, f.companyId, jobId, {
      timeZone: "UTC"
    }))!.record;

  test("a lot consumed and partly given back shows its net use and its receipt and purchase order", async () => {
    const received = await receiveLot("a", "LOT-A", 5);
    const line = await jobWithLotLine("a", 5);

    unwrap(await post("trackedEntitiesToOperation", line, received.lotId, 5));
    unwrap(await post("unconsumeTrackedEntities", line, received.lotId, 2));

    const record = await recordOf(line.jobId);
    expect(record.materials).toEqual([
      {
        step: "1. Assemble",
        item: lotItem,
        description: "Resin",
        batch: "LOT-A",
        unit: "EA",
        quantity: 3
      }
    ]);
    expect(record.purchases).toEqual([
      {
        item: lotItem,
        description: "Resin",
        batch: "LOT-A",
        receipt: received.receipt,
        purchaseOrder: "PO-a"
      }
    ]);
  });

  test("a lot merged from two receipts lists both receipts and purchase orders under its batch", async () => {
    const first = await receiveLot("b1", "LOT-B1", 2);
    const second = await receiveLot("b2", "LOT-B2", 3);
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "issue",
        {
          type: "mergeTrackedEntities",
          trackedEntityIds: [first.lotId, second.lotId],
          readableId: "LOT-M"
        },
        issue
      )
    );
    const merged = await f.db
      .selectFrom("trackedEntity")
      .select(["id", "attributes"])
      .where(
        sql<boolean>`attributes -> 'Merged From Entity IDs' ? ${first.lotId}`
      )
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    // The premise: the merged lot keeps no Receipt of its own.
    expect(merged.attributes).not.toHaveProperty("Receipt");
    const line = await jobWithLotLine("b", 5);

    unwrap(await post("trackedEntitiesToOperation", line, merged.id, 5));

    const record = await recordOf(line.jobId);
    expect(
      record.materials.map(({ batch, quantity }) => ({ batch, quantity }))
    ).toEqual([{ batch: "LOT-M", quantity: 5 }]);
    expect(
      [...record.purchases].sort((a, b) => a.receipt.localeCompare(b.receipt))
    ).toEqual(
      [
        { receipt: first.receipt, purchaseOrder: "PO-b1" },
        { receipt: second.receipt, purchaseOrder: "PO-b2" }
      ]
        .sort((a, b) => a.receipt.localeCompare(b.receipt))
        .map((receipt) => ({
          item: lotItem,
          description: "Resin",
          batch: "LOT-M",
          ...receipt
        }))
    );
  });

  test("a Job Receipt of a lot into a storage unit shows as an output lot", async () => {
    const { jobId } = await createJob(f, "output", 4);
    const lotId = `${f.prefix}-fg-lot`;
    // Seeded: the rows util.receive_job_output writes for a batch receipt, a
    // finished lot and its positive Job Receipt ledger row in the bin.
    await seed(f, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: lotId,
          readableId: "FG-LOT-7",
          quantity: 4,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          itemId: f.assemblyId,
          attributes: { Job: jobId },
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          itemId: f.assemblyId,
          trackedEntityId: lotId,
          quantity: 4,
          locationId: f.locationId,
          storageUnitId: binId,
          entryType: "Output",
          documentType: "Job Receipt",
          documentId: jobId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });

    const record = await recordOf(jobId);
    expect(record.output.lots).toEqual([
      { batch: "FG-LOT-7", storageUnit: "FG-1", quantity: 4 }
    ]);
  });
});
