// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A unit whose rework failed is scrapped from the job: its issued cost leaves
// WIP for scrap, and the rework spent stays with the units received.

import {
  releasedReworkJob,
  reworkLabour,
  reworkStock
} from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import * as production from "~/modules/production/production.server";

const JOBS = { "production.jobs": "all" } as const;

test("a unit scrapped in rework leaves WIP at its issued cost, and the received unit takes all the rework cost", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "FIFO");
  const { jobId } = await releasedReworkJob(
    as,
    f,
    stock,
    stock.serialItemId,
    "scrap",
    [
      { trackedEntityId: stock.serial1, quantity: 1 },
      { trackedEntityId: stock.serial2, quantity: 1 }
    ]
  );
  await reworkLabour(f, jobId, 40);
  const second = await f.db
    .selectFrom("jobReworkUnit")
    .select("id")
    .where("jobId", "=", jobId)
    .where("trackedEntityId", "=", stock.serial2)
    .executeTakeFirstOrThrow();

  // Too many, then the unit.
  expect(
    await production.scrapReworkUnit(as.employee(JOBS), {
      jobReworkUnitId: second.id,
      quantity: 2
    })
  ).toBeRefused({ message: "The job holds only 1 of this unit" });
  expect(
    await production.scrapReworkUnit(as.employee(JOBS), {
      jobReworkUnitId: second.id,
      quantity: 1
    })
  ).toBeOk();

  const scrapLines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("documentId", "=", jobId)
    .where("documentType", "=", "Scrap")
    .orderBy("amount")
    .execute();
  expect(
    scrapLines.map((line) => [line.accountId, Number(line.amount)])
  ).toEqual([
    [`${f.prefix}-wip`, -100],
    [`${f.prefix}-scrap`, 100]
  ]);
  const serial2 = await f.db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", stock.serial2)
    .executeTakeFirstOrThrow();
  expect(serial2.status).toBe("Scrapped");

  expect(
    await production.completeJob(as.employee(JOBS), {
      jobId,
      quantityComplete: 1
    })
  ).toBeOk();
  const layers = await f.db
    .selectFrom("costLedger")
    .select(["trackedEntityId", "cost"])
    .where("documentId", "=", jobId)
    .where("itemLedgerType", "=", "Output")
    .execute();
  expect(
    layers.map((layer) => [layer.trackedEntityId, Number(layer.cost)])
  ).toEqual([[stock.serial1, 140]]);
});
