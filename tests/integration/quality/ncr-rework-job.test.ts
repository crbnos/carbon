// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An NCR line with the "Rework" disposition can send its units to a rework
// job. Closing the NCR then leaves them On Hold: only the job's receipt makes
// them Available, so a unit cannot ship half reworked.

import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { insertReworkJob, reworkStock } from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import * as production from "~/modules/production/production.server";
import { closeIssue } from "~/modules/quality/quality.service";

const JOBS = { "production.jobs": "all" } as const;

const statusOf = async (f: Company, id: string) =>
  (
    await f.db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).status;

test("closing an NCR leaves the units of its rework job on hold, and the job's receipt makes them Available", async ({
  as,
  client,
  company: f
}) => {
  const stock = await reworkStock(f);
  const ncrId = `${f.prefix}-ncr`;
  const lineId = `${f.prefix}-ncr-line`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("nonConformanceType")
      .values({
        id: `${f.prefix}-ncr-type`,
        name: "Damage",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("nonConformance")
      .values({
        id: ncrId,
        nonConformanceId: `NCR-${f.prefix}`.toUpperCase(),
        name: "Bent fan",
        source: "Internal",
        locationId: f.locationId,
        nonConformanceTypeId: `${f.prefix}-ncr-type`,
        openDate: f.today,
        status: "In Progress",
        approvalRequirements: [],
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("nonConformanceItem")
      .values({
        id: lineId,
        nonConformanceId: ncrId,
        itemId: stock.serialItemId,
        disposition: "Rework",
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("nonConformanceItemTrackedEntity")
      .values({
        nonConformanceId: ncrId,
        nonConformanceItemId: lineId,
        trackedEntityId: stock.serial1,
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ status: "On Hold" })
      .where("id", "=", stock.serial1)
      .execute();
  });
  const jobId = await insertReworkJob(f, stock.serialItemId, "ncr", 1);
  await seedBatch(f, (trx) =>
    trx
      .insertInto("jobReworkUnit")
      .values({
        jobId,
        itemId: stock.serialItemId,
        trackedEntityId: stock.serial1,
        locationId: f.locationId,
        storageUnitId: stock.bin,
        quantity: 1,
        nonConformanceItemId: lineId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

  const closed = await closeIssue(client, f.db, {
    nonConformanceId: ncrId,
    companyId: f.companyId,
    userId: USER
  });
  expect(closed.error).toBeNull();
  expect(await statusOf(f, stock.serial1)).toBe("On Hold");

  const released = await production.releaseCheckedJobs(as.employee(JOBS), {
    jobIds: [jobId],
    purchaseOrdersBySupplierId: {}
  });
  expect(released.unwrap()?.failure).toBeNull();
  expect(await statusOf(f, stock.serial1)).toBe("Consumed");

  expect(
    await production.completeJob(as.employee(JOBS), {
      jobId,
      quantityComplete: 1
    })
  ).toBeOk();
  expect(await statusOf(f, stock.serial1)).toBe("Available");
});
