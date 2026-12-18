// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The scrap of a job's Production Record, read by the real loader from the
// rows each scrap writer leaves, seeded as those writers leave them.

import {
  type Company,
  createCompany,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import {
  addMaterialLine,
  createItem,
  createScrapReason,
  recordOf,
  seedActivity,
  seedTrackedEntity
} from "@tests/helpers/production-record";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

describe("production record loader", () => {
  let f: Company;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
  });

  // Each scrap writer leaves different rows; the record lists each scrapped
  // unit once, and leaves out one an Unscrap took back after it was scrapped.
  test("scrap lists each scrapped unit once and leaves out a unit unscrapped after its scrap", async () => {
    const job = await createJob(f, "scrap");
    const serial = await createItem(f, "sensor", "Sensor", {
      itemTrackingType: "Serial"
    });
    const batch = await createItem(f, "pellet", "Pellet", {
      itemTrackingType: "Batch"
    });
    const damaged = await createScrapReason(f, "Damaged");
    const bent = await createScrapReason(f, "Bent");
    const cracked = await createScrapReason(f, "Cracked");
    const sensorLine = await addMaterialLine(f, job, {
      itemId: serial.id,
      description: "Sensor",
      quantityIssued: 1
    });
    const pelletLine = await addMaterialLine(f, job, {
      itemId: batch.id,
      description: "Pellet",
      quantityIssued: 2
    });
    const sn = (n: number) => `${f.prefix}-sn-${n}`;
    for (const n of [2, 3, 4]) {
      await seedTrackedEntity(f, sn(n), `SN-${n}`, serial.id, 1);
    }
    const lot = `${f.prefix}-pellet-lot`;
    const lotChild = `${f.prefix}-pellet-lot-child`;
    await seedTrackedEntity(f, lot, "LOT-9", batch.id, 3);
    await seedTrackedEntity(f, lotChild, "LOT-9", batch.id, 2);
    const scrappedAt = "2026-03-02T15:00:00.000Z";
    const before = "2026-03-02T14:00:00.000Z";
    const after = "2026-03-02T16:00:00.000Z";

    // jobOperationScrap: the operation's own output.
    await seedBatch(f, (trx) =>
      trx
        .insertInto("productionQuantity")
        .values({
          jobOperationId: job.operationId,
          type: "Scrap",
          quantity: 1,
          scrapReasonId: damaged,
          createdAt: scrappedAt,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    // scrapJobPart: a jobMaterialScrap row and its Scrap activity, which has no
    // Job Make Method attribute.
    const jobMaterialScrap = (row: {
      jobMaterialId: string;
      itemId: string;
      trackedEntityId: string;
      quantity: number;
      scrapReasonId: string;
    }) =>
      seedBatch(f, (trx) =>
        trx
          .insertInto("jobMaterialScrap")
          .values({
            ...row,
            jobOperationId: job.operationId,
            replacement: "Shelf",
            idempotencyKey: testId(),
            createdAt: scrappedAt,
            companyId: f.companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).then((inserted) => inserted.id);
    const sn2Scrap = await jobMaterialScrap({
      jobMaterialId: sensorLine,
      itemId: serial.id,
      trackedEntityId: sn(2),
      quantity: 1,
      scrapReasonId: bent
    });
    await seedActivity(
      f,
      "Scrap",
      {
        Job: job.jobId,
        "Job Material": sensorLine,
        "Job Material Scrap": sn2Scrap,
        "Scrap Reason": bent
      },
      { input: sn(2) },
      { createdAt: scrappedAt }
    );
    // A partial scrap of a lot splits it and scraps the split child, which
    // a later Unscrap takes back: the lot is no longer scrap.
    const lotScrap = await jobMaterialScrap({
      jobMaterialId: pelletLine,
      itemId: batch.id,
      trackedEntityId: lot,
      quantity: 2,
      scrapReasonId: bent
    });
    await seedActivity(
      f,
      "Scrap",
      {
        Job: job.jobId,
        "Job Material": pelletLine,
        "Job Material Scrap": lotScrap,
        "Scrap Reason": bent
      },
      { input: lotChild },
      { quantity: 2, createdAt: scrappedAt }
    );
    await seedActivity(
      f,
      "Unscrap",
      {},
      { output: lotChild },
      { quantity: 2, createdAt: after }
    );
    // scrapTrackedEntity, the MES scrap of a used part: SN-3 was unscrapped
    // once before it, so it is still scrap; SN-4 was unscrapped after it.
    for (const n of [3, 4]) {
      await seedActivity(
        f,
        "Scrap",
        {
          Job: job.jobId,
          "Job Make Method": "any",
          "Job Material": sensorLine,
          "Scrap Reason": cracked
        },
        { input: sn(n) },
        { createdAt: scrappedAt }
      );
    }
    await seedActivity(
      f,
      "Unscrap",
      {},
      { output: sn(3) },
      { createdAt: before }
    );
    await seedActivity(
      f,
      "Unscrap",
      {},
      { output: sn(4) },
      { createdAt: after }
    );

    const record = await recordOf(f, job.jobId);
    const scrap = (row: {
      item: string;
      description: string;
      batch: string | null;
      reason: string;
    }) => ({
      date: "2026-03-02",
      step: "1. Assemble",
      unit: "EA",
      quantity: 1,
      ...row
    });
    expect(record.scrap).toEqual([
      scrap({
        item: `${f.prefix}-ASSY`,
        description: "Assembly",
        batch: null,
        reason: "Damaged"
      }),
      scrap({
        item: serial.readableId,
        description: "Sensor",
        batch: "SN-2",
        reason: "Bent"
      }),
      scrap({
        item: serial.readableId,
        description: "Sensor",
        batch: "SN-3",
        reason: "Cracked"
      })
    ]);
  });
});
