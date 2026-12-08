// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { insertProductionQuantityIfCurrent } from "@mes/services/production-quantity.server";
import {
  createJob,
  seed,
  USER,
  createWorkCenter,
  type Company
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { holdUnits, serialJob } from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { sql, type Transaction } from "kysely";
import { vi } from "vitest";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function addInspection(
  trx: Transaction<KyselyDatabase>,
  company: Company,
  inspectionId: string,
  jobId: string,
  operationId: string
) {
  await trx
    .insertInto("inspection")
    .values({
      id: inspectionId,
      inspectionId: "INS-1",
      sourceDocument: "Job Operation",
      sourceDocumentId: jobId,
      sourceDocumentLineId: operationId,
      itemId: company.assemblyId,
      lotSize: 2,
      sampleSize: 2,
      samplingStandard: "ANSI_Z1_4",
      samplingPlanType: "All",
      acceptanceNumber: 0,
      rejectionNumber: 1,
      status: "Partial",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
}

async function waitForBlockedWriter(
  trx: Transaction<KyselyDatabase>,
  blockingPid?: number
) {
  const {
    rows: [gate]
  } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
  return vi.waitUntil(
    async () => {
      const { rows } = await sql<{ pid: number }>`
      SELECT pid FROM pg_locks
      WHERE NOT granted AND ${blockingPid ?? gate.pid}::int = ANY(pg_blocking_pids(pid))
    `.execute(trx);
      return rows[0]?.pid;
    },
    { timeout: 10_000 }
  );
}

for (const first of [
  "inspection Scrap",
  "named Scrap",
  "named Complete"
] as const) {
  const target = first === "named Complete" ? 2 : 1;
  const scrapQuantity = first === "named Complete" ? 0 : 1;
  test(`overlapping final MES Complete and Scrap preserve serial credit when ${first} posts first`, async ({
    client,
    company,
    connect,
    db
  }) => {
    const gate = await connect();
    const scrapDb = await connect();
    let scrap: PromiseLike<{ error: { message: string } | null }> | undefined;
    let production: ReturnType<typeof invokePosting> | undefined;
    try {
      await stockPart(company, 20);
      const { jobId, operationId, materialId } = await serialJob(company, 2);
      await holdUnits(company, true);
      const unit = company.prefix + "-unit-1";
      const sibling = company.prefix + "-unit-2";
      const inspectionId = company.prefix + "-inspection";
      const reason = await db
        .insertInto("scrapReason")
        .values({
          name: "Damaged",
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      // Two available serials, with one planned spare in the Scrap-first cases.
      await seed(company, async (trx) => {
        await trx
          .updateTable("job")
          .set({ quantity: target, scrapQuantity })
          .where("id", "=", jobId)
          .execute();
        await trx
          .updateTable("jobOperation")
          .set({
            quantityComplete: 0,
            quantityScrapped: 0,
            targetQuantity: target,
            operationQuantity: 2,
            status: "In Progress"
          })
          .where("id", "=", operationId)
          .execute();
        await trx
          .updateTable("jobMaterial")
          .set({ estimatedQuantity: 4 })
          .where("id", "=", materialId)
          .execute();
        if (first === "inspection Scrap") {
          await addInspection(trx, company, inspectionId, jobId, operationId);
        }
      });
      const complete = (trackedEntityId: string) =>
        invokePosting(
          handlesOf(company.ctx),
          "issue",
          {
            type: "jobOperationSerialComplete",
            jobOperationId: operationId,
            trackedEntityId,
            quantity: 1
          },
          issueMaterial
        );
      const fields = {
        jobOperationId: operationId,
        quantity: 1,
        scrapReasonId: reason.id
      };
      // The inspection disposition inserts an unnamed Scrap via PostgREST;
      // the Scrap form posts a named serial to the ERP.
      const postScrap = () =>
        first === "inspection Scrap"
          ? Promise.resolve(
              client
                .from("productionQuantity")
                .insert({
                  ...fields,
                  type: "Scrap",
                  inspectionId,
                  companyId: company.companyId,
                  createdBy: USER
                })
                .select("*")
            )
          : invokePosting(
              handlesOf({ ...company.ctx, db: scrapDb }),
              "issue",
              {
                type: "jobOperationScrap",
                ...fields,
                trackedEntityId: unit
              },
              issueMaterial
            );
      await gate.transaction().execute(async (trx) => {
        await trx
          .selectFrom("jobOperation")
          .select("id")
          .where("id", "=", operationId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        const submitCompletion = () =>
          complete(first === "inspection Scrap" ? sibling : unit);
        if (first === "named Complete") production = submitCompletion();
        else scrap = postScrap();
        const firstPid = await waitForBlockedWriter(trx);
        if (first === "named Complete") scrap = postScrap();
        else production = submitCompletion();
        await waitForBlockedWriter(trx, firstPid);
      });
      const worked = await production;
      const scrapped = await scrap;
      if (first === "named Complete") {
        expect(worked?.error).toBeNull();
        expect(scrapped?.error?.message).toMatch(
          /already complete on this operation/i
        );
        // Pre-upgrade serials may have only the genealogy of their completion.
        await sql`UPDATE "trackedEntity" SET attributes = attributes - ${"Operation " + operationId}::text
            WHERE id = ${unit} AND "companyId" = ${company.companyId}`.execute(
          db
        );
        expect((await postScrap()).error?.message).toMatch(
          /already complete on this operation/i
        );
      } else {
        expect(scrapped?.error).toBeNull();
        if (first === "named Scrap") {
          expect(worked?.error?.message).toMatch(/already been scrapped/i);
        } else {
          expect(worked?.error).toBeNull();
        }
      }
      if (first !== "inspection Scrap")
        expect((await complete(sibling)).error).toBeNull();
      expect(
        await db
          .selectFrom("jobOperation")
          .select(["status", "quantityComplete", "quantityScrapped"])
          .where("id", "=", operationId)
          .executeTakeFirstOrThrow()
      ).toEqual({
        status: "Done",
        quantityComplete: target,
        quantityScrapped: scrapQuantity
      });
      expect(
        await db
          .selectFrom("job")
          .select(["status", "quantityComplete", "quantityReceivedToInventory"])
          .where("id", "=", jobId)
          .executeTakeFirstOrThrow()
      ).toEqual({
        status: "Completed",
        quantityComplete: target,
        quantityReceivedToInventory: target
      });
      expect(
        await db
          .selectFrom("itemLedger")
          .select(["trackedEntityId", "quantity"])
          .where("documentId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .where("documentType", "=", "Job Receipt")
          .orderBy("trackedEntityId")
          .execute()
      ).toEqual(
        (first === "named Complete" ? [unit, sibling] : [sibling]).map(
          (trackedEntityId) => ({ trackedEntityId, quantity: 1 })
        )
      );
    } finally {
      await Promise.allSettled([scrap, production]);
    }
  });
}

test("ordinary MES Finish with an open timer overlaps inspection Scrap and receives only the worked serial", async ({
  client,
  company,
  connect,
  db
}) => {
  const gate = await connect();
  let finish: PromiseLike<{ error: { message: string } | null }> | undefined;
  let scrap: PromiseLike<{ error: { message: string } | null }> | undefined;
  try {
    await stockPart(company, 20);
    const { jobId, operationId } = await serialJob(company, 2);
    await holdUnits(company, true);
    const inspectionId = company.prefix + "-inspection";
    const workedUnit = company.prefix + "-unit-1";
    const workCenterId = await createWorkCenter(company);
    const reason = await db
      .insertInto("scrapReason")
      .values({
        name: "Damaged",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await seed(company, async (trx) => {
      await trx
        .updateTable("jobOperation")
        .set({
          quantityComplete: 0,
          quantityScrapped: 0,
          targetQuantity: 2,
          operationQuantity: 2,
          status: "In Progress"
        })
        .where("id", "=", operationId)
        .execute();
      await addInspection(trx, company, inspectionId, jobId, operationId);
    });
    const worked = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationSerialComplete",
        jobOperationId: operationId,
        trackedEntityId: workedUnit,
        quantity: 1
      },
      issueMaterial
    );
    expect(worked.error).toBeNull();
    const timer = await db
      .insertInto("productionEvent")
      .values({
        jobOperationId: operationId,
        type: "Labor",
        startTime: sql<string>`now() - interval '1 hour'`,
        workCenterId,
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const finishArgs = {
      p_job_operation_id: operationId,
      p_company_id: company.companyId,
      p_user_id: USER
    };
    expect(
      await client.rpc("finish_mes_job_operation", {
        ...finishArgs,
        p_company_id: company.prefix + "-foreign"
      })
    ).toMatchObject({ data: [], error: null });
    await gate.transaction().execute(async (trx) => {
      // Pause the Done trigger after it has locked the operation, at the
      // point where it ends the open timer. Then submit the inspection write.
      await trx
        .selectFrom("productionEvent")
        .select("id")
        .where("id", "=", timer.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      finish = Promise.resolve(
        client.rpc("finish_mes_job_operation", finishArgs)
      );
      const finishPid = await waitForBlockedWriter(trx);
      scrap = Promise.resolve(
        client.from("productionQuantity").insert({
          jobOperationId: operationId,
          type: "Scrap",
          quantity: 1,
          scrapReasonId: reason.id,
          inspectionId,
          companyId: company.companyId,
          createdBy: USER
        })
      );
      await waitForBlockedWriter(trx, finishPid);
    });
    expect((await finish)?.error).toBeNull();
    expect((await scrap)?.error).toBeNull();
    expect(
      await db
        .selectFrom("productionEvent")
        .select("endTime")
        .where("id", "=", timer.id)
        .executeTakeFirstOrThrow()
    ).toEqual({ endTime: expect.anything() });
    expect(
      await db
        .selectFrom("jobOperation")
        .select(["status", "quantityComplete", "quantityScrapped"])
        .where("id", "=", operationId)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Done", quantityComplete: 1, quantityScrapped: 1 });
    expect(
      await db
        .selectFrom("job")
        .select(["status", "quantityComplete", "quantityReceivedToInventory"])
        .where("id", "=", jobId)
        .executeTakeFirstOrThrow()
    ).toEqual({
      status: "Completed",
      quantityComplete: 1,
      quantityReceivedToInventory: 1
    });
    expect(
      await db
        .selectFrom("itemLedger")
        .select(["trackedEntityId", "quantity"])
        .where("documentId", "=", jobId)
        .where("companyId", "=", company.companyId)
        .where("documentType", "=", "Job Receipt")
        .execute()
    ).toEqual([{ trackedEntityId: workedUnit, quantity: 1 }]);
  } finally {
    await Promise.allSettled([finish, scrap]);
  }
});

test("untracked MES Complete with an expected quantity overlaps inspection Scrap with holds disabled", async ({
  client,
  company,
  connect,
  db
}) => {
  const gate = await connect();
  let produced:
    | ReturnType<typeof insertProductionQuantityIfCurrent>
    | undefined;
  let scrap: PromiseLike<{ error: { message: string } | null }> | undefined;
  try {
    const { jobId, operationId } = await createJob(company);
    const inspectionId = company.prefix + "-inspection";
    const reason = await db
      .insertInto("scrapReason")
      .values({
        name: "Damaged",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await holdUnits(company, false);
    await seed(company, async (trx) => {
      await trx
        .updateTable("job")
        .set({ status: "In Progress", scrapQuantity: 1 })
        .where("id", "=", jobId)
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({
          status: "In Progress",
          quantityComplete: 0,
          quantityScrapped: 0,
          targetQuantity: 1,
          operationQuantity: 2
        })
        .where("id", "=", operationId)
        .execute();
      await addInspection(trx, company, inspectionId, jobId, operationId);
    });
    const payload = {
      jobOperationId: operationId,
      companyId: company.companyId,
      createdBy: USER,
      quantity: 1
    };
    await gate.transaction().execute(async (trx) => {
      await trx
        .selectFrom("jobOperation")
        .select("id")
        .where("id", "=", operationId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      produced = insertProductionQuantityIfCurrent(db, payload, 0);
      const writer = await waitForBlockedWriter(trx);
      scrap = Promise.resolve(
        client.from("productionQuantity").insert({
          ...payload,
          type: "Scrap",
          scrapReasonId: reason.id,
          inspectionId
        })
      );
      await waitForBlockedWriter(trx, writer);
    });
    expect(await produced).toEqual({ id: expect.any(String) });
    expect((await scrap)?.error).toBeNull();
    expect(await insertProductionQuantityIfCurrent(db, payload, 0)).toBeNull();
    expect(
      await db
        .selectFrom("jobOperation")
        .select(["status", "quantityComplete", "quantityScrapped"])
        .where("id", "=", operationId)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Done", quantityComplete: 1, quantityScrapped: 1 });
    expect(
      await db
        .selectFrom("job")
        .select(["status", "quantityComplete", "quantityReceivedToInventory"])
        .where("id", "=", jobId)
        .executeTakeFirstOrThrow()
    ).toEqual({
      status: "Completed",
      quantityComplete: 1,
      quantityReceivedToInventory: 1
    });
    expect(
      await db
        .selectFrom("itemLedger")
        .select(["quantity", "trackedEntityId"])
        .where("documentType", "=", "Job Receipt")
        .where("documentId", "=", jobId)
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([{ quantity: 1, trackedEntityId: null }]);
  } finally {
    await Promise.allSettled([produced, scrap]);
  }
});
