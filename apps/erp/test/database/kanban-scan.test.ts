// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { scanKanban } from "~/modules/inventory/inventory.server";
import { type Company, seed, USER, createWorkCenter } from "./fixtures/company";
import { hasLocalDatabase } from "./fixtures/database";
import { localServiceRoleClient } from "./fixtures/supabase";
import { expect, test } from "./test";

const client = hasLocalDatabase ? localServiceRoleClient() : null;

function context(company: Company) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client as never,
    system: () => client as never,
    pg: () => company.db,
    kv: () => {
      throw new Error("The scan uses no kv");
    }
  });
}

/** An auto-release Make kanban under strict backflush. Its BoM line has a
 *  Pull From only when `pullFrom`. */
async function strictKanban(
  company: Company,
  { pullFrom }: { pullFrom: boolean }
) {
  const kanbanId = `${company.prefix}-kanban`;
  const workCenterId = await createWorkCenter(company);
  await seed(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "job",
        name: "Job",
        prefix: "J",
        next: 0,
        size: 6,
        step: 1,
        companyId: company.companyId
      })
      .execute();
    const shelf = await trx
      .insertInto("storageUnit")
      .values({
        name: "Shelf A",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const process = await trx
      .insertInto("process")
      .values({
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const method = await trx
      .insertInto("makeMethod")
      .values({
        itemId: company.assemblyId,
        version: 99,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId: method.id,
        processId: process.id,
        workCenterId,
        description: "Assemble",
        laborTime: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: method.id,
        itemId: company.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA",
        storageUnitIds: pullFrom ? { [company.locationId]: shelf.id } : {},
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("kanban")
      .values({
        id: kanbanId,
        itemId: company.assemblyId,
        replenishmentSystem: "Make",
        quantity: 5,
        locationId: company.locationId,
        purchaseUnitOfMeasureCode: "EA",
        autoRelease: true,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("companySettings")
      .set({ requireBackflushStorageUnit: true })
      .where("id", "=", company.companyId)
      .execute();
  });
  return kanbanId;
}

const messageOf = (scan: Awaited<ReturnType<typeof scanKanban>>) =>
  scan.data?.type === "job" ? scan.data.message : undefined;

async function kanbanJob(company: Company, kanbanId: string) {
  const kanban = await company.db
    .selectFrom("kanban")
    .select("jobId")
    .where("id", "=", kanbanId)
    .executeTakeFirstOrThrow();
  return company.db
    .selectFrom("job")
    .select(["id", "jobId", "status"])
    .where("id", "=", kanban.jobId!)
    .executeTakeFirstOrThrow();
}

test("a kanban job that fails the release checks stays Draft and says why", async ({
  client,
  company
}) => {
  const kanbanId = await strictKanban(company, { pullFrom: false });

  const scan = await scanKanban(context(company), { kanbanId });

  expect(scan.error).toBeNull();
  const job = await kanbanJob(company, kanbanId);
  expect(job.status).toBe("Draft");
  expect(scan.data).toMatchObject({
    type: "job",
    jobId: job.id,
    operationId: null
  });
  expect(messageOf(scan)).toContain(job.jobId);
  expect(messageOf(scan)).toContain(`${company.prefix}-PART`);
});

test("a kanban job that passes the release checks is released", async ({
  client,
  company
}) => {
  const kanbanId = await strictKanban(company, { pullFrom: true });

  const scan = await scanKanban(context(company), { kanbanId });

  expect(scan.error).toBeNull();
  expect(messageOf(scan)).toBeNull();
  const job = await kanbanJob(company, kanbanId);
  expect(job.status).toBe("Ready");
  expect(scan.data).toMatchObject({ operationId: expect.any(String) });
});

test("a kanban job whose method could not be copied stays Draft and says so", async ({
  client,
  company,
  db
}) => {
  const kanbanId = await strictKanban(company, { pullFrom: true });
  await db
    .deleteFrom("makeMethod")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .execute();

  const scan = await scanKanban(context(company), { kanbanId });

  expect(scan.error).toBeNull();
  const job = await kanbanJob(company, kanbanId);
  expect(job.status).toBe("Draft");
  expect(messageOf(scan)).toContain(job.jobId);
});

test("a scan into a storage unit that became non-nettable is refused", async ({
  client,
  company,
  db
}) => {
  const kanbanId = await strictKanban(company, { pullFrom: true });
  const hold = await db
    .insertInto("storageUnit")
    .values({
      name: "MRB Hold",
      locationId: company.locationId,
      nettable: false,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .updateTable("kanban")
    .set({ storageUnitId: hold.id })
    .where("id", "=", kanbanId)
    .where("companyId", "=", company.companyId)
    .execute();

  const scan = await scanKanban(context(company), { kanbanId });

  expect(scan.data).toBeNull();
  expect(scan.error).toMatchObject({
    category: "rule",
    message: expect.stringContaining("MRB Hold")
  });
  const kanban = await db
    .selectFrom("kanban")
    .select("jobId")
    .where("id", "=", kanbanId)
    .executeTakeFirstOrThrow();
  expect(kanban.jobId).toBeNull();
});
