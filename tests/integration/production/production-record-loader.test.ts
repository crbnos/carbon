// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The lots of a job's Production Record, built from its real postings: lots
// received on purchase orders (create + post-receipt), consumed, given back
// and merged through the `issue` posting, then read by the real loader.

import {
  type Company,
  createCompany,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { createBin } from "@tests/helpers/picking";
import {
  createItem,
  createJobWithLotLine,
  postLotIssue,
  receiveLot,
  recordOf
} from "@tests/helpers/production-record";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("production record loader", () => {
  let f: Company;
  let resin: { id: string; readableId: string };
  let binId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    resin = await createItem(f, "resin", "Resin", {
      itemTrackingType: "Batch",
      unitCost: 10
    });
    binId = await createBin(f, "FG-1");
  });

  const resinLine = (key: string, quantity: number) =>
    createJobWithLotLine(f, key, quantity, { id: resin.id, name: "Resin" });

  test("a lot consumed and partly given back shows its net use and its receipt and purchase order", async () => {
    const received = await receiveLot(f, resin.id, {
      key: "a",
      batch: "LOT-A",
      quantity: 5
    });
    const line = await resinLine("a", 5);

    unwrap(
      await postLotIssue(
        f,
        "trackedEntitiesToOperation",
        line,
        received.lotId,
        5
      )
    );
    unwrap(
      await postLotIssue(f, "unconsumeTrackedEntities", line, received.lotId, 2)
    );

    const record = await recordOf(f, line.jobId);
    expect(record.materials).toEqual([
      {
        step: "1. Assemble",
        item: resin.readableId,
        description: "Resin",
        batch: "LOT-A",
        unit: "EA",
        quantity: 3
      }
    ]);
    expect(record.purchases).toEqual([
      {
        item: resin.readableId,
        description: "Resin",
        batch: "LOT-A",
        receipt: received.receipt,
        purchaseOrder: "PO-a"
      }
    ]);
  });

  test("a lot merged from two receipts lists both receipts and purchase orders under its batch", async () => {
    const first = await receiveLot(f, resin.id, {
      key: "b1",
      batch: "LOT-B1",
      quantity: 2
    });
    const second = await receiveLot(f, resin.id, {
      key: "b2",
      batch: "LOT-B2",
      quantity: 3
    });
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
    const line = await resinLine("b", 5);

    unwrap(
      await postLotIssue(f, "trackedEntitiesToOperation", line, merged.id, 5)
    );

    const record = await recordOf(f, line.jobId);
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
          item: resin.readableId,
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
    await seedBatch(f, async (trx) => {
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

    const record = await recordOf(f, jobId);
    expect(record.output.lots).toEqual([
      { batch: "FG-LOT-7", storageUnit: "FG-1", quantity: 4 }
    ]);
  });
});
