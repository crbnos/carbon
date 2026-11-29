// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local stack (SUPABASE_DB_URL and the PostgREST `crbn up`
// started); skipped without one. Get Method deletes the job's operations, and
// a deleted operation takes its production events with it.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";
import {
  jobMethodReplacementRefusal,
  upsertJobMethod
} from "~/modules/production/production.service";
import {
  createCompany,
  type Company,
  createJob,
  seed,
  USER
} from "./fixtures/company";
import { hasLocalDatabase } from "./fixtures/database";
import { localServiceRoleClient } from "./fixtures/supabase";
import { expect, test } from "./test";

const client = hasLocalDatabase ? localServiceRoleClient() : null;
const describeLocal = describe.skipIf(!client);

const SYSTEM: Actor = { type: "system", onBehalfOf: USER };

let f: Company;
let job: Awaited<ReturnType<typeof createJob>>;

test.beforeAll(async ({ fileDb }) => {
  if (!client) return;
  f = await createCompany(fileDb);
  job = await createJob(f);
  await seed(f, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("itemId", "=", f.assemblyId)
      .where("companyId", "=", f.companyId)
      .execute();
    // An operator started and stopped the operation.
    await trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: job.operationId,
        type: "Labor",
        startTime: "2026-11-02T08:00:00Z",
        endTime: "2026-11-02T09:00:00Z",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
});

const systemContext = () =>
  createServiceContext({
    actor: SYSTEM,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client!,
    system: () => client!,
    pg: () => f.db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

describeLocal("Get Method on a job with recorded production", () => {
  test("refuses to replace the method and keeps the operation and its time", async () => {
    const ctx = systemContext();

    const result = await production.copyMethodToJob(ctx, {
      type: "item",
      sourceId: f.assemblyId,
      targetId: job.jobId,
      parts: {
        billOfMaterial: true,
        billOfProcess: true,
        parameters: true,
        tools: true,
        steps: true,
        workInstructions: true
      }
    });

    const events = await f.db
      .selectFrom("productionEvent")
      .innerJoin(
        "jobOperation",
        "jobOperation.id",
        "productionEvent.jobOperationId"
      )
      .select("jobOperation.id")
      .where("jobOperation.jobId", "=", job.jobId)
      .execute();

    expect(result.error?.category).toBe("rule");
    expect(events.map((row) => row.id)).toEqual([job.operationId]);
  });

  test("refuses inside the replace itself, so production recorded after the first check is kept", async () => {
    // Straight to the replace, as a caller that checked before the production was recorded.
    const result = await upsertJobMethod(client!, f.db, "itemToJob", {
      sourceId: f.assemblyId,
      targetId: job.jobId,
      companyId: f.companyId,
      userId: USER,
      parts: {
        billOfMaterial: true,
        billOfProcess: true,
        parameters: true,
        tools: true,
        steps: true,
        workInstructions: true
      }
    });

    const operations = await f.db
      .selectFrom("jobOperation")
      .select("id")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", f.companyId)
      .execute();
    expect(result.error?.message).toMatch(/Production has been recorded/);
    expect(operations.map((row) => row.id)).toEqual([job.operationId]);
  });

  test("checks only what the chosen parts replace", async () => {
    const ctx = systemContext();
    const refusal = (billOfMaterial: boolean, billOfProcess: boolean) =>
      jobMethodReplacementRefusal(
        ctx,
        { jobIds: [job.jobId] },
        { billOfMaterial, billOfProcess }
      ).then((error) => error?.category ?? null);

    // The time is on an operation: replacing only the bill of material keeps it.
    expect(await refusal(true, false)).toBeNull();
    expect(await refusal(false, true)).toBe("rule");

    // Material issued to the job blocks replacing the bill of material.
    await seed(f, (trx) =>
      trx
        .updateTable("jobMaterial")
        .set({ quantityIssued: 1 })
        .where("id", "=", job.materialId)
        .where("companyId", "=", f.companyId)
        .execute()
    );
    expect(await refusal(true, false)).toBe("rule");
  });
});
