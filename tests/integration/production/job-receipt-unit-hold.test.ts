// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// With
// companySettings.holdUnitsWithOpenIssues on, a serial unit with an open
// quality issue is not received to stock when its job is completed: the other
// units are, and it follows once its issue is closed. A completion names no
// unit (a finish by hand, the ERP's Complete), so the receipt itself decides.

import {
  createCompany,
  type Company,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import { holdUnits, raiseIssue, serialJob } from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import {
  getJobReceiptHolds,
  triggerRework
} from "~/modules/production/production.service";
import { closeIssue as dispositionIssue } from "~/modules/quality/quality.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function completeToInventory(
  company: Company,
  jobId: string,
  quantityComplete: number
) {
  await sql`
    SELECT complete_job_to_inventory(
      p_job_id := ${jobId},
      p_quantity_complete := ${quantityComplete}::numeric,
      p_company_id := ${company.companyId},
      p_user_id := ${USER}
    )
  `.execute(company.db);
}

async function terminalJob(company: Company, quantity: number) {
  await stockPart(company, 20);
  const job = await serialJob(company, 3);
  await holdUnits(company, true);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ quantity })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({
        quantityComplete: 0,
        targetQuantity: quantity,
        operationQuantity: quantity,
        status: "In Progress"
      })
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return job;
}

function postSerial(
  company: Company,
  type: "jobOperationSerialComplete" | "jobOperationBatchComplete",
  jobOperationId: string,
  number: number
) {
  return invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type,
      trackedEntityId: `${company.prefix}-unit-${number}`,
      quantity: 1,
      jobOperationId
    },
    issueMaterial
  );
}

async function closeIssue(company: Company, issueId: string) {
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", issueId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
}

/** The serial numbers this job received to stock, in order. */
async function received(company: Company, jobId: string) {
  const rows = await company.db
    .selectFrom("itemLedger")
    .innerJoin(
      "trackedEntity",
      "trackedEntity.id",
      "itemLedger.trackedEntityId"
    )
    .select("trackedEntity.readableId")
    .where("itemLedger.companyId", "=", company.companyId)
    .where("itemLedger.documentType", "=", "Job Receipt")
    .where("itemLedger.documentId", "=", jobId)
    .orderBy("trackedEntity.readableId")
    .execute();
  return rows.map((row) => row.readableId);
}

async function jobQuantities(company: Company, jobId: string) {
  const job = await company.db
    .selectFrom("job")
    .select(["status", "quantityComplete", "quantityReceivedToInventory"])
    .where("id", "=", jobId)
    .executeTakeFirstOrThrow();
  return {
    status: job.status,
    quantityComplete: Number(job.quantityComplete),
    quantityReceivedToInventory: Number(job.quantityReceivedToInventory)
  };
}

describe("job receipt with a unit on hold", () => {
  test("receives the finished units and leaves the unit on hold out", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 20);
    const job = await serialJob(f, 4);
    await holdUnits(f, true);
    // The lowest serial number: by number alone it would be received first.
    await raiseIssue(f, 1);

    // Three units finished; the last operation was finished by hand.
    await completeToInventory(f, job.jobId, 3);

    expect(await received(f, job.jobId)).toEqual([
      "SN-002",
      "SN-003",
      "SN-004"
    ]);
  });

  test("stops a completion of every unit short of the unit on hold, then receives it once its issue is closed", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 20);
    const job = await serialJob(f, 4);
    await holdUnits(f, true);
    const issueId = await raiseIssue(f, 2);

    await completeToInventory(f, job.jobId, 4);
    expect(await received(f, job.jobId)).toEqual([
      "SN-001",
      "SN-003",
      "SN-004"
    ]);
    expect(await jobQuantities(f, job.jobId)).toEqual({
      status: "Completed",
      quantityComplete: 3,
      quantityReceivedToInventory: 3
    });

    // A new issue on a unit already received must not appear as outstanding.
    await raiseIssue(f, 1);
    const otherIssue = await raiseIssue(f, 2, 9);
    expect(await getJobReceiptHolds(f.db, job.jobId, f.companyId)).toEqual([
      {
        id: `${f.prefix}-unit-2`,
        serial: "SN-002",
        rejected: false,
        issues: ["NCR-2", "NCR-9"]
      }
    ]);
    await closeIssue(f, otherIssue);
    expect(await getJobReceiptHolds(f.db, job.jobId, f.companyId)).toEqual([
      {
        id: `${f.prefix}-unit-2`,
        serial: "SN-002",
        rejected: false,
        issues: ["NCR-2"]
      }
    ]);
    expect(
      await getJobReceiptHolds(f.db, job.jobId, "another-company")
    ).toEqual([]);

    await closeIssue(f, issueId);
    expect(await getJobReceiptHolds(f.db, job.jobId, f.companyId)).toEqual([]);
    await completeToInventory(f, job.jobId, 4);
    expect(await received(f, job.jobId)).toEqual([
      "SN-001",
      "SN-002",
      "SN-003",
      "SN-004"
    ]);
    expect(await jobQuantities(f, job.jobId)).toEqual({
      status: "Completed",
      quantityComplete: 4,
      quantityReceivedToInventory: 4
    });
  });

  test("refuses a completion when every unit left is on hold", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 20);
    const job = await serialJob(f, 1);
    await holdUnits(f, true);
    await raiseIssue(f, 1);

    await expect(completeToInventory(f, job.jobId, 1)).rejects.toThrow(
      /blocked by a quality issue/
    );
    expect(await received(f, job.jobId)).toEqual([]);
    expect((await jobQuantities(f, job.jobId)).status).toBe("In Progress");
  });

  test.for([false, true])(
    "keeps an unnumbered held seed intact (sequence %s)",
    async (withSequence, { db }) => {
      const f = await createCompany(db);
      await stockPart(f, 20);
      const job = await serialJob(f, 3);
      await holdUnits(f, true);
      const seedId = `${f.prefix}-unit-1`;
      await seedBatch(f, async (trx) => {
        await trx
          .deleteFrom("trackedEntity")
          .where("companyId", "=", f.companyId)
          .where("id", "=", `${f.prefix}-unit-2`)
          .execute();
        await trx
          .updateTable("trackedEntity")
          .set({ quantity: 2, status: "Reserved", readableId: null })
          .where("companyId", "=", f.companyId)
          .where("id", "=", seedId)
          .execute();
        if (withSequence) {
          // A fourth unit has not been started. The sequence may create it
          // without consuming either of the two units on the held seed.
          await trx
            .updateTable("job")
            .set({ quantity: 4 })
            .where("id", "=", job.jobId)
            .where("companyId", "=", f.companyId)
            .execute();
          await trx
            .insertInto("itemSerialSequence")
            .values({
              itemId: f.assemblyId,
              prefix: "LATE-",
              suffix: "",
              next: 0,
              size: 3,
              step: 1,
              companyId: f.companyId,
              createdBy: USER
            })
            .execute();
        }
      });
      await raiseIssue(f, 1);
      expect(
        await getJobReceiptHolds(f.db, job.jobId, f.companyId)
      ).toMatchObject([{ id: seedId }]);
      const planned = withSequence ? 4 : 3;
      const expectedUnits = withSequence ? ["LATE-001", "SN-003"] : ["SN-003"];
      await completeToInventory(f, job.jobId, planned);
      expect(await received(f, job.jobId)).toEqual(expectedUnits);
      expect(
        await f.db
          .selectFrom("trackedEntity")
          .select(["quantity", "status"])
          .where("companyId", "=", f.companyId)
          .where("id", "=", seedId)
          .executeTakeFirstOrThrow()
      ).toMatchObject({ quantity: 2, status: "Reserved" });
      await seedBatch(f, (trx) =>
        trx
          .updateTable("job")
          .set({ status: "In Progress" })
          .where("id", "=", job.jobId)
          .where("companyId", "=", f.companyId)
          .execute()
      );
      await expect(completeToInventory(f, job.jobId, planned)).rejects.toThrow(
        /blocked by a quality issue/
      );
      expect(await jobQuantities(f, job.jobId)).toEqual({
        status: "In Progress",
        quantityComplete: expectedUnits.length,
        quantityReceivedToInventory: expectedUnits.length
      });
    }
  );

  test("receives every eligible peer when a second unit failed inspection without an issue", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 20);
    const job = await serialJob(f, 4);
    await holdUnits(f, true);
    await raiseIssue(f, 1);
    await seedBatch(f, (trx) =>
      trx
        .updateTable("trackedEntity")
        .set({ status: "Rejected" })
        .where("companyId", "=", f.companyId)
        .where("id", "=", `${f.prefix}-unit-2`)
        .execute()
    );
    await completeToInventory(f, job.jobId, 4);
    expect(await received(f, job.jobId)).toEqual(["SN-003", "SN-004"]);
  });

  test("rolls back a stale named preview when Quality releases the first serial", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 20);
    const job = await serialJob(f, 4);
    await holdUnits(f, true);
    const issue = await raiseIssue(f, 1);
    const fromPreview = (numbers: number[]) =>
      sql`
        SELECT complete_job_to_inventory_previewed(p_job_id := ${job.jobId}, p_quantity_complete := 3,
          p_company_id := ${f.companyId}, p_user_id := ${USER},
          p_expected_unit_ids := ${numbers.map((n) => `${f.prefix}-unit-${n}`)}::text[])`.execute(
        f.db
      );
    await closeIssue(f, issue);
    await expect(fromPreview([2, 3, 4])).rejects.toThrow(
      /serials available for this receipt changed/
    );
    expect(await received(f, job.jobId)).toEqual([]);
    expect((await jobQuantities(f, job.jobId)).status).toBe("In Progress");
    await fromPreview([1, 2, 3]);
    expect(await received(f, job.jobId)).toEqual([
      "SN-001",
      "SN-002",
      "SN-003"
    ]);
  });

  test("checks a named preview for a production employee without inventory read access", async ({
    db
  }) => {
    const f = await createCompany(db);
    const employee = crypto.randomUUID();
    await stockPart(f, 20);
    const job = await serialJob(f, 2);
    await holdUnits(f, true);
    await raiseIssue(f, 1);
    await expect(
      f.db.transaction().execute(async (trx) => {
        await sql`INSERT INTO "user" (id, email) VALUES (${employee}, ${employee + "@example.test"})`.execute(
          trx
        );
        await sql`INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (${employee}, ${f.companyId}, 'employee')`.execute(
          trx
        );
        await trx
          .insertInto("permission")
          .values({
            companyId: f.companyId,
            userId: employee,
            module: "Production",
            page: "production.jobs",
            level: "Edit",
            createdBy: USER
          })
          .execute();
        await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: employee, role: "authenticated" })}, true)`.execute(
          trx
        );
        await sql`SET LOCAL ROLE authenticated`.execute(trx);
        const post = (companyId: string) =>
          sql`SELECT complete_job_to_inventory_previewed(p_job_id := ${job.jobId}, p_quantity_complete := 1,
          p_company_id := ${companyId}, p_user_id := ${employee},
          p_expected_unit_ids := ${[`${f.prefix}-unit-2`]}::text[])`.execute(
            trx
          );
        await sql`SAVEPOINT denied_company`.execute(trx);
        await expect(post("unrelated-company")).rejects.toThrow(
          /not authorized/i
        );
        await sql`ROLLBACK TO SAVEPOINT denied_company`.execute(trx);
        await post(f.companyId);
        await sql`RESET ROLE`.execute(trx);
        const receipt = await trx
          .selectFrom("itemLedger")
          .select("trackedEntityId")
          .where("companyId", "=", f.companyId)
          .where("documentType", "=", "Job Receipt")
          .where("documentId", "=", job.jobId)
          .execute();
        expect(receipt).toEqual([{ trackedEntityId: `${f.prefix}-unit-2` }]);
        throw new Error("roll back verified employee receipt");
      })
    ).rejects.toThrow("roll back verified employee receipt");
  });

  test("waits for a Quality acceptance in progress before selecting the units and quantity", async ({
    connect,
    db
  }) => {
    const f = await createCompany(db);
    const second = await connect();
    await stockPart(f, 20);
    const job = await serialJob(f, 4);
    await holdUnits(f, true);
    const issue = await raiseIssue(f, 1);
    let receipt: Promise<unknown> | undefined;
    const {
      rows: [backend]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(
      second
    );
    await f.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom("trackedEntity")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("id", "=", `${f.prefix}-unit-1`)
        .forUpdate()
        .executeTakeFirstOrThrow();
      receipt =
        sql`SELECT complete_job_to_inventory(p_job_id := ${job.jobId}, p_quantity_complete := 4,
          p_company_id := ${f.companyId}, p_user_id := ${USER})`.execute(
          second
        );
      await vi.waitUntil(
        async () => {
          const { rows } = await sql<{
            waiting: boolean;
          }>`SELECT pg_backend_pid() = ANY(pg_blocking_pids(${backend!.pid})) AS waiting`.execute(
            trx
          );
          return rows[0]!.waiting;
        },
        { timeout: 10_000 }
      );
      await trx
        .updateTable("nonConformance")
        .set({ status: "Closed" })
        .where("id", "=", issue)
        .where("companyId", "=", f.companyId)
        .execute();
    });
    await receipt;
    expect(await received(f, job.jobId)).toEqual([
      "SN-001",
      "SN-002",
      "SN-003",
      "SN-004"
    ]);
  });

  test("runs the named terminal receipt trigger for an authenticated production employee", async ({
    db
  }) => {
    const f = await createCompany(db);
    const employee = crypto.randomUUID();
    const job = await terminalJob(f, 1);
    await expect(
      f.db.transaction().execute(async (trx) => {
        // The marker is what the serial posting writes before recording production.
        await sql`UPDATE "trackedEntity" SET attributes = attributes || jsonb_build_object(${"Operation " + job.operationId}::text, 1)
          WHERE id = ${f.prefix + "-unit-2"}`.execute(trx);
        await sql`INSERT INTO "user" (id,email) VALUES (${employee},${employee + "@example.test"})`.execute(
          trx
        );
        await sql`INSERT INTO "userToCompany" ("userId","companyId",role) VALUES (${employee},${f.companyId},'employee')`.execute(
          trx
        );
        await trx
          .insertInto("permission")
          .values({
            companyId: f.companyId,
            userId: employee,
            module: "Production",
            page: "production.jobs",
            level: "Edit",
            createdBy: USER
          })
          .execute();
        await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: employee, role: "authenticated" })}, true)`.execute(
          trx
        );
        await sql`SET LOCAL ROLE authenticated`.execute(trx);
        const privilege = await sql<{
          allowed: boolean;
        }>`SELECT has_schema_privilege(current_user, 'util','USAGE') AS allowed`.execute(
          trx
        );
        expect(privilege.rows[0].allowed).toBe(false);
        const updated = await trx
          .updateTable("jobOperation")
          .set({ status: "Done", quantityComplete: 1, updatedBy: employee })
          .where("id", "=", job.operationId)
          .returning("id")
          .executeTakeFirstOrThrow();
        expect(updated.id).toBe(job.operationId);
        await sql`RESET ROLE`.execute(trx);
        const entries = await trx
          .selectFrom("itemLedger")
          .select("trackedEntityId")
          .where("documentType", "=", "Job Receipt")
          .where("companyId", "=", f.companyId)
          .where("documentId", "=", job.jobId)
          .execute();
        expect(entries).toEqual([{ trackedEntityId: f.prefix + "-unit-2" }]);
        throw new Error("roll back authenticated terminal receipt");
      })
    ).rejects.toThrow("roll back authenticated terminal receipt");
  });

  for (const posting of [
    "jobOperationSerialComplete",
    "jobOperationBatchComplete"
  ] as const) {
    test(`automatically receives the exact worked serials via ${posting} after a lower serial is released`, async ({
      db
    }) => {
      const f = await createCompany(db);
      const job = await terminalJob(f, 2);
      const hold = await raiseIssue(f, 1);
      expect(
        (await postSerial(f, posting, job.operationId, 2)).error
      ).toBeNull();
      expect(await received(f, job.jobId)).toEqual([]);
      await closeIssue(f, hold);
      expect(
        (await postSerial(f, posting, job.operationId, 3)).error
      ).toBeNull();
      const operation = await f.db
        .selectFrom("jobOperation")
        .select(["quantityComplete", "status"])
        .where("id", "=", job.operationId)
        .executeTakeFirstOrThrow();
      expect(operation).toMatchObject({
        status: "Done",
        quantityComplete: 2
      });
      const worked = await f.db
        .selectFrom("trackedEntity")
        .select(["readableId", "quantity"])
        .where("companyId", "=", f.companyId)
        .where(sql<boolean>`attributes ? ${"Operation " + job.operationId}`)
        .orderBy("readableId")
        .execute();
      expect(worked).toEqual([
        { readableId: "SN-002", quantity: 1 },
        { readableId: "SN-003", quantity: 1 }
      ]);
      expect(await received(f, job.jobId)).toEqual(["SN-002", "SN-003"]);
    });
  }

  for (const historical of [
    "Produce",
    "Complete",
    "multi-unit Produce"
  ] as const) {
    test(`uses pre-upgrade ${historical} genealogy when finishing a serial operation`, async ({
      db
    }) => {
      const f = await createCompany(db);
      const job = await terminalJob(f, 2);
      const ambiguous = historical === "multi-unit Produce";
      await seedBatch(f, async (trx) => {
        const activity = await trx
          .insertInto("trackedActivity")
          .values({
            type: historical === "Complete" ? "Complete" : "Produce",
            sourceDocument: "Job Operation",
            sourceDocumentId: job.operationId,
            attributes: { "Job Operation": job.operationId, Employee: USER },
            companyId: f.companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("trackedActivityOutput")
          .values({
            trackedActivityId: activity.id,
            trackedEntityId: f.prefix + "-unit-2",
            quantity: ambiguous ? 2 : 1,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("productionQuantity")
          .values({
            jobOperationId: job.operationId,
            quantity: 1,
            type: "Production",
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .updateTable("jobOperation")
          .set({ quantityComplete: 1 })
          .where("id", "=", job.operationId)
          .execute();
      });
      const result = await postSerial(
        f,
        "jobOperationSerialComplete",
        job.operationId,
        3
      );
      if (ambiguous) {
        // The multi-unit output is anonymous. The later SN-003 posting
        // identifies one unit and only the other slot uses serial order.
        expect(result.error).toBeNull();
        expect(await received(f, job.jobId)).toEqual(["SN-001", "SN-003"]);
      } else {
        expect(result.error).toBeNull();
        expect(await received(f, job.jobId)).toEqual(["SN-002", "SN-003"]);
      }
    });
  }

  test.for(["named completions", "anonymous work and a held serial"])(
    "reconciles a prior grouped receipt with %s",
    async (scenario, { db }) => {
      const f = await createCompany(db);
      const job = await terminalJob(f, 3);
      const seedId = f.prefix + "-unit-1";
      const singles = await f.db
        .selectFrom("trackedEntity")
        .selectAll()
        .where("companyId", "=", f.companyId)
        .where("id", "in", [f.prefix + "-unit-2", f.prefix + "-unit-3"])
        .execute();
      await seedBatch(f, async (trx) => {
        await trx
          .deleteFrom("trackedEntity")
          .where(
            "id",
            "in",
            singles.map((unit) => unit.id)
          )
          .execute();
        await trx
          .updateTable("trackedEntity")
          .set({ quantity: 3, status: "Reserved" })
          .where("id", "=", seedId)
          .execute();
      });
      await completeToInventory(f, job.jobId, 2);
      expect(
        await f.db
          .selectFrom("itemLedger")
          .select(["trackedEntityId", "quantity"])
          .where("documentType", "=", "Job Receipt")
          .where("documentId", "=", job.jobId)
          .execute()
      ).toEqual([{ trackedEntityId: seedId, quantity: 2 }]);

      await seedBatch(f, async (trx) => {
        await trx
          .updateTable("job")
          .set({ status: "In Progress" })
          .where("id", "=", job.jobId)
          .execute();
        await trx
          .updateTable("jobOperation")
          .set({
            status: "In Progress",
            quantityComplete: 0,
            operationQuantity: 3,
            targetQuantity: 3
          })
          .where("id", "=", job.operationId)
          .execute();
        await trx
          .updateTable("trackedEntity")
          .set({ quantity: 1 })
          .where("id", "=", seedId)
          .execute();
        await trx.insertInto("trackedEntity").values(singles).execute();
      });
      if (scenario === "anonymous work and a held serial") {
        const named = await postSerial(
          f,
          "jobOperationSerialComplete",
          job.operationId,
          3
        );
        expect(named.error).toBeNull();
        await raiseIssue(f, 3);
        // The grouped receipt already accounts for both anonymous completions.
        // Only SN-003 remains outstanding, and it is now held.
        await expect(
          f.db
            .insertInto("productionQuantity")
            .values({
              jobOperationId: job.operationId,
              quantity: 2,
              type: "Production",
              companyId: f.companyId,
              createdBy: USER
            })
            .execute()
        ).rejects.toThrow(/blocked by a quality issue/);
        expect(await received(f, job.jobId)).toEqual(["SN-001"]);
        return;
      }
      for (const unit of [1, 2]) {
        expect(
          (
            await postSerial(
              f,
              "jobOperationSerialComplete",
              job.operationId,
              unit
            )
          ).error
        ).toBeNull();
      }
      const prior = await f.db
        .selectFrom("jobOperation")
        .select(["quantityComplete", "status", "targetQuantity"])
        .where("id", "=", job.operationId)
        .executeTakeFirstOrThrow();
      expect(prior).toMatchObject({
        status: "In Progress",
        quantityComplete: 2,
        targetQuantity: 3
      });
      const attempt = await postSerial(
        f,
        "jobOperationSerialComplete",
        job.operationId,
        3
      );
      const state = await jobQuantities(f, job.jobId);
      // The seed's receipt of 2 cannot be ascribed to worked serials, so the
      // third completion receives the one unit the job still owes.
      expect({
        error: attempt.error,
        status: state.status,
        quantity: state.quantityReceivedToInventory
      }).toEqual({ error: null, status: "Completed", quantity: 3 });
      expect(await received(f, job.jobId)).toEqual(["SN-001", "SN-002"]);
    }
  );

  test("applies a prior receipt to the anonymous completion when a reopened job names a different serial", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await terminalJob(f, 2);
    await completeToInventory(f, job.jobId, 1);
    expect(await received(f, job.jobId)).toEqual(["SN-001"]);
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("job")
        .set({ status: "In Progress" })
        .where("id", "=", job.jobId)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({
          status: "In Progress",
          quantityComplete: 0,
          targetQuantity: 2
        })
        .where("id", "=", job.operationId)
        .where("companyId", "=", f.companyId)
        .execute();
    });
    await f.db
      .insertInto("productionQuantity")
      .values({
        jobOperationId: job.operationId,
        quantity: 1,
        type: "Production",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    const result = await postSerial(
      f,
      "jobOperationSerialComplete",
      job.operationId,
      3
    );
    expect(result.error).toBeNull();
    expect(await received(f, job.jobId)).toEqual(["SN-001", "SN-003"]);
    expect(await jobQuantities(f, job.jobId)).toMatchObject({
      status: "Completed",
      quantityReceivedToInventory: 2
    });
  });

  test("fills only the anonymous slot when a previously completed serial goes on hold", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await terminalJob(f, 2);
    const result = await postSerial(
      f,
      "jobOperationSerialComplete",
      job.operationId,
      3
    );
    expect(result.error).toBeNull();
    await raiseIssue(f, 3);
    await f.db
      .insertInto("productionQuantity")
      .values({
        jobOperationId: job.operationId,
        quantity: 1,
        type: "Production",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    expect(await received(f, job.jobId)).toEqual(["SN-001"]);
    expect(await jobQuantities(f, job.jobId)).toMatchObject({
      status: "Completed",
      quantityReceivedToInventory: 1
    });
  });

  test("refuses to guess which named serial on a longer parallel operation finished the shorter one", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await terminalJob(f, 2);
    await seedBatch(f, async (trx) => {
      const final = await trx
        .selectFrom("jobOperation")
        .select("processId")
        .where("id", "=", job.operationId)
        .executeTakeFirstOrThrow();
      const other = await trx
        .insertInto("jobOperation")
        .values({
          jobId: job.jobId,
          jobMakeMethodId: job.makeMethodId,
          description: "Longer parallel check",
          processId: final.processId,
          status: "Done",
          quantityComplete: 3,
          operationQuantity: 3,
          targetQuantity: 3,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await sql`UPDATE "trackedEntity" SET attributes = attributes || jsonb_build_object(${"Operation " + other.id}::text, 1)
          WHERE id = ${f.prefix + "-unit-2"} AND "companyId" = ${f.companyId}`.execute(
        trx
      );
      await trx
        .updateTable("jobOperation")
        .set({ quantityComplete: 1 })
        .where("id", "=", job.operationId)
        .where("companyId", "=", f.companyId)
        .execute();
    });
    const result = await postSerial(
      f,
      "jobOperationSerialComplete",
      job.operationId,
      3
    );
    expect(result.error?.message).toMatch(/final operations do not identify/i);
    expect(await received(f, job.jobId)).toEqual([]);
  });

  for (const scenario of [
    "mixed named and anonymous output",
    "different serials on parallel terminal operations",
    "a new hold on a previously worked serial"
  ] as const) {
    test(`${
      scenario === "different serials on parallel terminal operations"
        ? "rolls back final production and receipt"
        : "completes the final operation and receives"
    } for ${scenario}`, async ({ db }) => {
      const f = await createCompany(db);
      const parallel =
        scenario === "different serials on parallel terminal operations";
      const job = await terminalJob(f, parallel ? 1 : 2);
      if (parallel) {
        const final = await f.db
          .selectFrom("jobOperation")
          .select("processId")
          .where("id", "=", job.operationId)
          .executeTakeFirstOrThrow();
        const other = await f.db
          .insertInto("jobOperation")
          .values({
            jobId: job.jobId,
            jobMakeMethodId: job.makeMethodId,
            description: "Parallel check",
            processId: final.processId,
            status: "In Progress",
            operationQuantity: 1,
            targetQuantity: 1,
            companyId: f.companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        expect(
          (await postSerial(f, "jobOperationSerialComplete", other.id, 2)).error
        ).toBeNull();
      } else if (scenario === "mixed named and anonymous output") {
        await f.db
          .insertInto("productionQuantity")
          .values({
            jobOperationId: job.operationId,
            quantity: 1,
            type: "Production",
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
      } else {
        expect(
          (
            await postSerial(
              f,
              "jobOperationSerialComplete",
              job.operationId,
              2
            )
          ).error
        ).toBeNull();
        await raiseIssue(f, 2);
      }
      const result = await postSerial(
        f,
        "jobOperationSerialComplete",
        job.operationId,
        3
      );
      const last = await f.db
        .selectFrom("jobOperation")
        .select(["quantityComplete", "status"])
        .where("id", "=", job.operationId)
        .executeTakeFirstOrThrow();
      if (!parallel) {
        // SN-003 is named in both cases. Only anonymous work can take
        // another eligible serial.
        expect({ error: result.error, status: last.status }).toEqual({
          error: null,
          status: "Done"
        });
        expect(await received(f, job.jobId)).toEqual(
          scenario === "mixed named and anonymous output"
            ? ["SN-001", "SN-003"]
            : ["SN-003"]
        );
        return;
      }
      expect(result.error?.message).toMatch(
        /final operations do not identify/i
      );
      expect(await received(f, job.jobId)).toEqual([]);
      expect(last).toMatchObject({
        status: "In Progress",
        quantityComplete: 0
      });
      const unit = await f.db
        .selectFrom("trackedEntity")
        .select("attributes")
        .where("id", "=", `${f.prefix}-unit-3`)
        .executeTakeFirstOrThrow();
      expect(unit.attributes).not.toHaveProperty(
        `Operation ${job.operationId}`
      );
      expect(
        await f.db
          .selectFrom("trackedActivityOutput")
          .select("trackedEntityId")
          .where("trackedEntityId", "=", `${f.prefix}-unit-3`)
          .execute()
      ).toEqual([]);
    });
  }

  test("receives by serial number as before when the company does not hold units", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 20);
    const job = await serialJob(f, 4);
    await raiseIssue(f, 1);
    expect(await getJobReceiptHolds(f.db, job.jobId, f.companyId)).toEqual([]);

    await completeToInventory(f, job.jobId, 3);

    expect(await received(f, job.jobId)).toEqual([
      "SN-001",
      "SN-002",
      "SN-003"
    ]);
  });
});

test("MES Finish refuses an all-held job when its worked serial is also Rejected", async ({
  client,
  company,
  db
}) => {
  const job = await terminalJob(company, 3);
  const worked = await postSerial(
    company,
    "jobOperationSerialComplete",
    job.operationId,
    3
  );
  expect(worked.error).toBeNull();
  for (const number of [1, 2, 3]) await raiseIssue(company, number);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("trackedEntity")
      .set({ status: "Rejected" })
      .where("id", "=", company.prefix + "-unit-3")
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const finish = await client.rpc("finish_mes_job_operation", {
    p_job_operation_id: job.operationId,
    p_company_id: company.companyId,
    p_user_id: USER
  });
  const operation = await db
    .selectFrom("jobOperation")
    .select(["status", "quantityComplete"])
    .where("id", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect({
    error: finish.error?.message,
    operation,
    job: await jobQuantities(company, job.jobId),
    receipts: await received(company, job.jobId)
  }).toEqual({
    error: expect.stringMatching(/blocked by a quality issue/i),
    operation: { status: "In Progress", quantityComplete: 1 },
    job: {
      status: "In Progress",
      quantityComplete: 1,
      quantityReceivedToInventory: 0
    },
    receipts: []
  });
});

for (const disposition of ["Scrap", "Return to Supplier"] as const) {
  test(`a closed ${disposition} disposition prevents serial completion and receipt`, async ({
    client,
    company,
    db
  }) => {
    await stockPart(company, 20);
    const job = await serialJob(company, 2);
    await holdUnits(company, true);
    const issueId = await raiseIssue(company, 1);
    const unitId = `${company.prefix}-unit-1`;
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("nonConformance")
        .set({ status: "In Progress" })
        .where("id", "=", issueId)
        .execute();
      for (const [id, decision] of [
        [unitId, disposition],
        [`${company.prefix}-unit-2`, "Use As Is"]
      ] as const) {
        const row = await trx
          .insertInto("nonConformanceItem")
          .values({
            nonConformanceId: issueId,
            itemId: company.assemblyId,
            disposition: decision,
            quantity: 1,
            companyId: company.companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("nonConformanceItemTrackedEntity")
          .values({
            nonConformanceId: issueId,
            nonConformanceItemId: row.id,
            trackedEntityId: id,
            quantity: 1,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      }
    });
    // The item's link alone must hold unit 2 until Quality accepts it.
    const open = await getJobReceiptHolds(db, job.jobId, company.companyId);
    expect(open.map((unit) => unit.id)).toEqual([
      unitId,
      `${company.prefix}-unit-2`
    ]);
    const closed = await dispositionIssue(client, db, {
      nonConformanceId: issueId,
      companyId: company.companyId,
      userId: USER
    });
    expect(closed.error).toBeNull();
    const serialStatus = async () =>
      (
        await db
          .selectFrom("trackedEntity")
          .select("status")
          .where("id", "=", unitId)
          .executeTakeFirstOrThrow()
      ).status;
    expect(await serialStatus()).toBe("Rejected");

    const attempt = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationSerialComplete",
        trackedEntityId: unitId,
        jobOperationId: job.operationId,
        quantity: 1
      },
      issueMaterial
    );
    expect(attempt.error?.message).toContain(`NCR-1 (${disposition})`);
    const reason = await db
      .insertInto("scrapReason")
      .values({
        name: "Damaged",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const scrap = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationScrap",
        trackedEntityId: unitId,
        jobOperationId: job.operationId,
        quantity: 1,
        scrapReasonId: reason.id
      },
      issueMaterial
    );
    expect(scrap.error?.message).toContain(`NCR-1 (${disposition})`);
    expect(await serialStatus()).toBe("Rejected");
    expect(
      await db
        .selectFrom("productionQuantity")
        .select("id")
        .where("jobOperationId", "=", job.operationId)
        .execute()
    ).toEqual([]);

    expect(await getJobReceiptHolds(db, job.jobId, company.companyId)).toEqual([
      {
        id: unitId,
        serial: "SN-001",
        issues: [`NCR-1 · ${disposition}`],
        rejected: true
      }
    ]);
    const holds = await client
      .from("unitQualityHold")
      .select("trackedEntityId,issueNumber,disposition")
      .eq("companyId", company.companyId)
      .in("trackedEntityId", [unitId, `${company.prefix}-unit-2`]);
    expect(holds.error).toBeNull();
    expect(holds.data).toEqual([
      { trackedEntityId: unitId, issueNumber: "NCR-1", disposition }
    ]);

    await expect(
      triggerRework(systemServiceOf(company.ctx, company.groupId), {
        jobId: job.jobId,
        triggeredAtJobOperationId: job.operationId,
        targetJobOperationId: job.operationId,
        reason: "Repair",
        quantity: 1,
        trackedEntityIds: [unitId]
      })
    ).rejects.toThrow(`NCR-1 (${disposition})`);

    // Older MES completions could reset the rejected serial to Available.
    // Its recorded disposition must still keep it out of the job receipt.
    await seedBatch(company, (trx) =>
      trx
        .updateTable("trackedEntity")
        .set({ status: "Available" })
        .where("id", "=", unitId)
        .execute()
    );
    await completeToInventory(company, job.jobId, 2);
    expect(await received(company, job.jobId)).toEqual(["SN-002"]);
    expect((await jobQuantities(company, job.jobId)).quantityComplete).toBe(1);

    // The rejection belongs to the serial, not to one unit of job capacity.
    await seedBatch(company, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          itemId: company.assemblyId,
          sourceDocument: "Job",
          sourceDocumentId: job.jobId,
          attributes: {
            "Job Make Method": job.makeMethodId,
            Job: job.jobId
          },
          readableId: "SN-003",
          quantity: 1,
          status: "Reserved",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    await completeToInventory(company, job.jobId, 2);
    expect(await received(company, job.jobId)).toEqual(["SN-002", "SN-003"]);
    const balance = await db
      .selectFrom("itemLedger")
      .select((eb) => [
        eb.fn.sum("quantity").as("item"),
        eb.fn
          .sum("quantity")
          .filterWhere("trackedEntityId", "=", unitId)
          .as("rejected")
      ])
      .where("itemId", "=", company.assemblyId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(balance.rejected)).toBe(0);
    expect(Number(balance.item)).toBe(2);
  });
}

for (const decision of ["Use As Is", "Scrap", "Return to Supplier"] as const) {
  test(`closing the final header-only issue preserves the serial's ${decision} decision`, async ({
    client,
    company,
    db
  }) => {
    await stockPart(company, 20);
    const job = await serialJob(company, 1);
    await holdUnits(company, true);
    const unitId = `${company.prefix}-unit-1`;
    const materialIssue = await raiseIssue(company, 1);
    const headerIssue = await raiseIssue(company, 1, 2);
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("trackedEntity")
        .set({ status: "Rejected" })
        .where("id", "=", unitId)
        .execute();
      const row = await trx
        .insertInto("nonConformanceItem")
        .values({
          nonConformanceId: materialIssue,
          itemId: company.assemblyId,
          disposition: decision,
          quantity: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("nonConformanceItemTrackedEntity")
        .values({
          nonConformanceItemId: row.id,
          nonConformanceId: materialIssue,
          trackedEntityId: unitId,
          quantity: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const close = (nonConformanceId: string) =>
      dispositionIssue(client, db, {
        nonConformanceId,
        companyId: company.companyId,
        userId: USER
      });
    expect((await close(materialIssue)).error).toBeNull();
    const work = () =>
      postSerial(company, "jobOperationSerialComplete", job.operationId, 1);
    expect((await work()).error?.message).toMatch(/NCR-/);
    await expect(completeToInventory(company, job.jobId, 1)).rejects.toThrow(
      /quality issue/
    );
    expect(await received(company, job.jobId)).toEqual([]);

    expect((await close(headerIssue)).error).toBeNull();
    const unit = await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", unitId)
      .executeTakeFirstOrThrow();
    if (decision === "Use As Is") {
      expect(unit.status).toBe("Available");
      expect((await work()).error).toBeNull();
      await completeToInventory(company, job.jobId, 1);
      await completeToInventory(company, job.jobId, 1);
      expect(await received(company, job.jobId)).toEqual(["SN-001"]);
      expect(
        (await jobQuantities(company, job.jobId)).quantityReceivedToInventory
      ).toBe(1);
    } else {
      expect(unit.status).toBe("Rejected");
      expect((await work()).error?.message).toContain(decision);
      await expect(completeToInventory(company, job.jobId, 1)).rejects.toThrow(
        /quality issue/
      );
      expect(await received(company, job.jobId)).toEqual([]);
    }
  });
}
