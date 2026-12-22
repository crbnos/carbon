// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { validateDefinition } from "@carbon/ee/workflows";
import { getWorkflowCatalog } from "@carbon/ee/workflows.server";
import { parseDate } from "@internationalized/date";
import { walkWorkflow } from "@packages/jobs/src/workflows/engine/execute";
import { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createCompany,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { jobIssueScenario } from "@tests/helpers/job-issue";
import { createBin } from "@tests/helpers/picking";
import {
  type RefillFlow,
  seedRefill,
  refillSteps
} from "@tests/helpers/refill";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { employeeSession } from "@tests/helpers/session";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import { pickStockTransferLineEntity } from "~/modules/inventory/inventory.server";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import {
  consumePreviousBatch,
  recalculateConsumptionRate,
  issueItemToJob
} from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";
import { OPTIONS_PROVIDERS } from "~/modules/workflows/workflows.service";
import { loader as workflowOptions } from "~/routes/api+/workflows.options";
import { wireWorkflowDispatch } from "~/utils/workflow-dispatch.server";

describe("batch refills", () => {
  let f: Company;
  let as: ReturnType<typeof callersOf>;
  let shelfId: string;
  let soon: string;
  let later: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    as = callersOf(f, getTestServiceRoleClient());
    shelfId = await createBin(f, "shelf");
    // Relative to today, so the lots never expire under the test.
    const today = parseDate(f.today);
    soon = today.add({ days: 30 }).toString();
    later = today.add({ days: 90 }).toString();
  });
  const planner = () => as.employee({ "production.jobs": "all" });
  const refillOwner = () =>
    as.employee({
      "production.jobs": "all",
      "inventory.stockTransfers": ["view"]
    });

  /** A dedicated bin. The new batch expires first, so the ordinary pick order
   * would take the wrong one. The old load lasted exactly two days. */
  async function refill(key: string, remaining = 2, reissuedTo?: string) {
    const s = await jobIssueScenario(f, shelfId, key, { tracking: "Batch" });
    const { itemId, oldId, newId, read, rateField, fieldId } = await seedRefill(
      f,
      s,
      shelfId,
      remaining,
      soon,
      later,
      reissuedTo
    );
    const input = {
      jobId: s.jobId,
      itemId,
      stockTransferId: "st-" + newId,
      rateField: fieldId
    };
    return { s, input, oldId, newId, read, fieldId, rateField };
  }

  test("a refill issues only the previous lot once and saves the measured daily rate", async () => {
    const { input, read } = await refill("both");
    const results = await Promise.all([
      consumePreviousBatch(refillOwner(), input),
      consumePreviousBatch(refillOwner(), input)
    ]);
    for (const result of results) expect(result).toBeOk();
    expect(await read()).toEqual({
      rate: 4,
      prior: 0,
      incoming: 12,
      issued: 10
    });
    expect(await recalculateConsumptionRate(refillOwner(), input)).toBeOk();
    expect(await read()).toEqual({
      rate: 4,
      prior: 0,
      incoming: 12,
      issued: 10
    });
  });

  test("a whole load used by another operation cannot set this material’s rate", async () => {
    const { s, input, read, oldId } = await refill("elsewhere", 0);
    const other = await s.addOperation();
    const otherLine = await s.addLine(other.id);
    await f.db
      .updateTable("trackedActivity")
      .set({ sourceDocumentId: otherLine.id })
      .where("companyId", "=", f.companyId)
      .where("id", "=", "draw-" + oldId)
      .execute();
    expect(
      await recalculateConsumptionRate(refillOwner(), {
        ...input,
        jobOperationId: s.job.operationId
      })
    ).toBeRefused({ category: "validation" });
    expect((await read()).rate).toBeNull();
  });

  test("a refill refuses the only serial unit when it has finished this operation", async () => {
    const { s, input, read } = await refill("finished");
    await f.db
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: true })
      .where("companyId", "=", f.companyId)
      .where("id", "=", s.makeMethodId)
      .execute();
    await f.db
      .updateTable("trackedEntity")
      .set({
        attributes: sql`attributes || jsonb_build_object(${"Operation " + s.job.operationId}::text, true)`
      })
      .where("companyId", "=", f.companyId)
      .where(sql<string>`attributes->>'Job Make Method'`, "=", s.makeMethodId)
      .executeTakeFirstOrThrow();
    expect(await consumePreviousBatch(refillOwner(), input)).toBeRefused({
      category: "rule"
    });
    expect(await read()).toEqual({
      rate: null,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });

  test("recalculating alone changes only the job rate", async () => {
    const { input, read } = await refill("rate");
    expect(await recalculateConsumptionRate(refillOwner(), input)).toBeOk();
    expect(await read()).toEqual({
      rate: 4,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });

  test("a missing rate field cannot drain a batch, and transfers require view access", async () => {
    const { input, read } = await refill("guard");
    expect(await consumePreviousBatch(planner(), input)).toBeRefused({
      category: "forbidden"
    });
    expect(
      await consumePreviousBatch(refillOwner(), {
        ...input,
        rateField: "missing"
      })
    ).toBeRefused({ category: "validation" });
    expect(await read()).toEqual({
      rate: null,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });

  test("a refill refuses an over-issue without updating the rate", async () => {
    const { s, input, read } = await refill("excess", 6);
    await f.db
      .updateTable("jobMaterial")
      .set({ quantity: 5, estimatedQuantity: 5 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", s.line.id)
      .execute();
    expect(await consumePreviousBatch(refillOwner(), input)).toBeRefused({
      category: "validation"
    });
    expect(await read()).toEqual({
      rate: null,
      prior: 6,
      incoming: 12,
      issued: 4
    });
  });

  test("a refill never draws an expired batch or a newer load on a late trigger", async () => {
    const { input, read, oldId } = await refill("expiry");
    await f.db
      .updateTable("trackedEntity")
      .set({
        expirationDate: parseDate(f.today).subtract({ days: 1 }).toString()
      })
      .where("companyId", "=", f.companyId)
      .where("id", "=", oldId)
      .execute();
    expect((await consumePreviousBatch(refillOwner(), input)).isErr()).toBe(
      true
    );
    expect(
      (
        await consumePreviousBatch(refillOwner(), {
          ...input,
          stockTransferId: "st-" + oldId
        })
      ).isErr()
    ).toBe(true);
    expect(await read()).toEqual({
      rate: null,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });
  test("returning a whole load before another job uses it cannot set a rate", async () => {
    const other = await createJob(f, "second-job");
    const { input, read } = await refill("returned", 0, other.jobId);
    expect(await recalculateConsumptionRate(refillOwner(), input)).toBeRefused({
      category: "validation"
    });
    expect((await read()).rate).toBeNull();
  });

  test.for(["issue", "rate"])(
    "a concurrent edit disabling tracking prevents the %s",
    async (mode, { connect }) => {
      const { s, input, read } = await refill("locked-" + mode);
      const [holder, writer] = await Promise.all([connect(), connect()]);
      const [holderPid, writerPid] = await Promise.all([
        backendPid(holder),
        backendPid(writer)
      ]);
      const action =
        mode === "issue" ? consumePreviousBatch : recalculateConsumptionRate;
      let started: ReturnType<typeof action>;
      await holder.transaction().execute(async (trx) => {
        await trx
          .updateTable("jobMaterial")
          .set({ requiresBatchTracking: false })
          .where("companyId", "=", f.companyId)
          .where("id", "=", s.line.id)
          .execute();
        started = action(
          as.employee(
            {
              "production.jobs": "all",
              "inventory.stockTransfers": ["view"]
            },
            { pg: writer }
          ),
          input
        );
        await waitUntilBlocked(trx, holderPid, writerPid);
      });
      expect(await started!).toBeRefused({ category: "validation" });
      expect(await read()).toEqual({
        rate: null,
        prior: 2,
        incoming: 12,
        issued: 8
      });
    }
  );

  test("a completed serial does not invalidate a successful refill on retry", async () => {
    const { s, input, read } = await refill("serial-retry");
    await f.db
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: true })
      .where("companyId", "=", f.companyId)
      .where("id", "=", s.makeMethodId)
      .execute();
    expect(await consumePreviousBatch(refillOwner(), input)).toBeOk();
    await f.db
      .updateTable("trackedEntity")
      .set({
        attributes: sql`attributes || jsonb_build_object(${"Operation " + s.job.operationId}::text,true)`
      })
      .where("companyId", "=", f.companyId)
      .where(sql<string>`attributes->>'Job Make Method'`, "=", s.makeMethodId)
      .executeTakeFirstOrThrow();
    expect(await consumePreviousBatch(refillOwner(), input)).toBeOk(
      expect.objectContaining({ skipped: true })
    );
    expect(await read()).toEqual({
      rate: 4,
      prior: 0,
      incoming: 12,
      issued: 10
    });
  });

  test("the selected numeric job field keeps its identity across a name change", async () => {
    const { input, fieldId, rateField, read } = await refill("renamed");
    const replacement = fieldId + "-other";
    await f.db
      .updateTable("customField")
      .set({ name: "Original field" })
      .where("id", "=", fieldId)
      .where("companyId", "=", f.companyId)
      .execute();
    await f.db
      .insertInto("customField")
      .values({
        id: replacement,
        name: rateField,
        companyId: f.companyId,
        createdBy: USER,
        table: "job",
        dataTypeId: 4,
        active: true
      })
      .execute();
    expect(await recalculateConsumptionRate(refillOwner(), input)).toBeOk();
    expect((await read()).rate).toBe(4);
    const row = await f.db
      .selectFrom("job")
      .select("customFields")
      .where("companyId", "=", f.companyId)
      .where("id", "=", input.jobId)
      .executeTakeFirstOrThrow();
    expect(row.customFields).not.toHaveProperty(replacement);
  });

  test("the rate picker tells a workflow editor they need Jobs Edit", async () => {
    const { headers } = await employeeSession(f, [
      { module: "Workflows", page: "workflows.workflows", level: "Edit" }
    ]);
    const request = new Request(
      "http://localhost/api/workflows/options?provider=job.numericFields",
      { headers }
    );
    expect(
      await workflowOptions({ request } as Parameters<
        typeof workflowOptions
      >[0])
    ).toEqual({
      options: [],
      errorCode: "forbidden",
      reason: {
        code: "needsAccess",
        values: {
          pages: [{ page: "production.jobs", level: "Edit" }],
          match: "all"
        }
      }
    });
  });

  test("the rate picker lists active numeric job fields by id", async () => {
    const { fieldId, rateField } = await refill("picker");
    const source = OPTIONS_PROVIDERS["job.numericFields"]!;
    const choices = () =>
      source.resolve({ companyId: f.companyId, params: {}, values: {} });
    expect((await choices()).options).toContainEqual({
      label: rateField,
      value: fieldId
    });
    await f.db
      .updateTable("customField")
      .set({ active: false })
      .where("id", "=", fieldId)
      .where("companyId", "=", f.companyId)
      .execute();
    expect((await choices()).options).not.toContainEqual({
      label: rateField,
      value: fieldId
    });
  });

  async function runRefillWorkflow(
    { input }: Awaited<ReturnType<typeof refill>>,
    flow: RefillFlow
  ) {
    const { userId, client } = await employeeSession(f, [
      { module: "Production", page: "production.jobs", level: "Edit" },
      { module: "Inventory", page: "inventory.stockTransfers", level: "View" }
    ]);
    const { definition, payload } = refillSteps(f, input, userId, flow);
    const catalog = await getWorkflowCatalog(client, f.companyId);
    expect(validateDefinition(definition, catalog)).toEqual([]);
    wireWorkflowDispatch();
    const settled = vi.fn(async () => undefined);
    const result = await walkWorkflow({
      payload,
      definition,
      companyGroupId: f.groupId,
      startedAt: "2026-01-03T09:01:00Z",
      step: { run: async (_id, handler) => handler() },
      ledger: {
        claimStep: async ({ nodeId }) => ({
          claimed: true,
          stepRunId: nodeId
        }),
        settleStep: settled,
        failInterruptedSteps: async () => 0,
        finishRun: async () => undefined
      },
      catalog,
      logger: { info: vi.fn(), error: vi.fn() }
    });

    expect(result).toMatchObject({ status: "Succeeded", error: null });

    return { settled, runId: payload.runId };
  }

  test("a fully used batch still runs the following rate calculation", async () => {
    const batch = await refill("flow-empty", 0);
    await runRefillWorkflow(batch, "separate");
    expect(await batch.read()).toEqual({
      rate: 5,
      prior: 0,
      incoming: 12,
      issued: 10
    });
  });

  test.each(["transfer", "unrelated", "schedule"])(
    "the owner's workflow reads the rate only when appropriate (%s)",
    async (mode) => {
      const batch = await refill("flow-" + mode);
      const { input, s, read } = batch;
      if (mode !== "transfer")
        expect(await recalculateConsumptionRate(refillOwner(), input)).toBeOk();
      if (mode === "unrelated")
        input.stockTransferId = (
          await refill("unrelated-flow")
        ).input.stockTransferId;
      if (mode === "transfer")
        await f.db
          .insertInto("eventSystemSubscription")
          .values({
            name: "watch-job",
            table: "job",
            companyId: f.companyId,
            operations: ["UPDATE"],
            handlerType: "WORKFLOW",
            config: {},
            filter: {},
            active: true
          })
          .execute();

      const { settled, runId } = await runRefillWorkflow(
        batch,
        mode === "schedule" ? "schedule" : "combined"
      );
      if (mode === "unrelated") {
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining({ stepRunId: "refill", status: "Skipped" })
        );
        expect(settled).not.toHaveBeenCalledWith(
          expect.objectContaining({ stepRunId: "rate" })
        );
      } else {
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining({
            stepRunId: "rate",
            branchTaken: "measured"
          })
        );
      }
      if (mode === "transfer") {
        const events = await sql<{
          origin: string | null;
        }>`
            SELECT message->>'workflowRunId' AS origin
            FROM pgmq.q_event_system
            WHERE message->>'companyId' = ${f.companyId}
              AND message->>'handlerType' = 'WORKFLOW'
              AND message->'event'->>'recordId' = ${s.jobId}
          `.execute(f.db);
        expect(events.rows).toEqual([{ origin: runId }]);
      }
      expect((await read()).issued).toBe(mode === "transfer" ? 10 : 8);
    }
  );
  test("a completed transfer of another item is a no-op even with a refill pending", async () => {
    const { input, read } = await refill("pending-refill");
    const unrelated = await refill("unrelated");
    expect(
      await consumePreviousBatch(refillOwner(), {
        ...input,
        stockTransferId: unrelated.input.stockTransferId
      })
    ).toBeOk();
    expect(await read()).toEqual({
      rate: null,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });

  test("a transfer in another company cannot close a batch or set a rate", async ({
    otherCompany
  }) => {
    const { input, read } = await refill("foreign");
    const otherId = otherCompany.prefix + "-other";
    await seedBatch(otherCompany, (trx) =>
      trx
        .insertInto("stockTransfer")
        .values({
          id: otherId,
          stockTransferId: otherId,
          locationId: otherCompany.locationId,
          status: "Completed",
          completedAt: "2026-01-03T09:00:00Z",
          companyId: otherCompany.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect(
      await consumePreviousBatch(refillOwner(), {
        ...input,
        stockTransferId: otherId
      })
    ).toBeRefused({ category: "notFound" });
    expect(await read()).toEqual({
      rate: null,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });

  test("a refill leaves the entire quantity untouched on quality hold", async () => {
    const { input, read, oldId } = await refill("hold");
    await f.db
      .updateTable("trackedEntity")
      .set({ status: "On Hold" })
      .where("companyId", "=", f.companyId)
      .where("id", "=", oldId)
      .execute();
    expect((await consumePreviousBatch(refillOwner(), input)).isErr()).toBe(
      true
    );
    expect(await read()).toEqual({
      rate: null,
      prior: 2,
      incoming: 12,
      issued: 8
    });
  });
  async function transferScenario(key: string, load = 5) {
    const s = await jobIssueScenario(f, shelfId, key, {
      tracking: "Batch"
    });
    const { companyId, locationId } = f;
    const destination = await createBin(f, "refill-" + key);
    await f.db
      .updateTable("jobMaterial")
      .set({ storageUnitId: destination })
      .where("companyId", "=", companyId)
      .where("id", "=", s.line.id)
      .execute();
    const fill = async (name: string, amount: number) => {
      const transferId = s.itemId + "-" + name;
      const lineId = transferId + "-line";
      await s.addLot(name, amount, later);
      await seedBatch(f, async (trx) => {
        await trx
          .insertInto("stockTransfer")
          .values({
            id: transferId,
            stockTransferId: transferId,
            locationId,
            status: "Released",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("stockTransferLine")
          .values({
            id: lineId,
            stockTransferId: transferId,
            fromStorageUnitId: shelfId,
            toStorageUnitId: destination,
            quantity: amount,
            itemId: s.itemId,
            requiresBatchTracking: true,
            companyId,
            createdBy: USER
          })
          .execute();
      });
      const trackedEntityId = f.prefix + "-" + key + "-" + name;
      expect(
        await pickStockTransferLineEntity(as.system(), {
          lineId,
          trackedEntityId,
          quantity: amount,
          locationId
        })
      ).toBeOk();
      return transferId;
    };
    const rateField = s.itemId + "-rate";
    await f.db
      .insertInto("customField")
      .values({
        companyId,
        createdBy: USER,
        id: rateField,
        name: rateField,
        table: "job",
        dataTypeId: 4,
        active: true
      })
      .execute();
    const args = { itemId: s.itemId, jobId: s.jobId, rateField };
    const first = await fill("first", load);
    const refillBin = async () => {
      const stockTransferId = await fill("second", 12);
      // Keep the actual order of the postings and put exactly two days between loads.
      await f.db
        .updateTable("itemLedger")
        .set({
          createdAt: sql`(SELECT max("createdAt") - interval '2 days' FROM "itemLedger"
          WHERE "companyId" = ${companyId} AND "documentId" = ${stockTransferId} AND quantity > 0)`
        })
        .where("companyId", "=", companyId)
        .where("documentId", "=", first)
        .execute();
      return { ...args, stockTransferId };
    };
    const rate = async () =>
      (
        await f.db
          .selectFrom("job")
          .select(
            sql<number | null>`("customFields"->>${rateField}::text)::float`.as(
              "rate"
            )
          )
          .where("companyId", "=", companyId)
          .where("id", "=", s.jobId)
          .executeTakeFirstOrThrow()
      ).rate;
    return { s, first, args, refillBin, rate, destination };
  }

  test("a real transfer measures the split draw and issues only the remainder", async () => {
    const { s, first, args, refillBin, rate } =
      await transferScenario("picked");
    expect(
      await consumePreviousBatch(refillOwner(), {
        ...args,
        stockTransferId: first
      })
    ).toBeOk(expect.objectContaining({ skipped: true }));
    expect(await s.quantityIssued()).toBe(0);
    expect(
      await issueItemToJob(planner(), {
        itemId: s.itemId,
        jobId: s.jobId,
        quantity: 3
      })
    ).toBeOk();
    expect(
      await consumePreviousBatch(refillOwner(), await refillBin())
    ).toBeOk();
    expect(await s.quantityIssued()).toBe(5);
    expect(await s.consumed()).toEqual({ first: -5 });
    expect(await rate()).toBe(1.5);
  });

  test("a refill cannot issue two units to a serial that only needs one", async () => {
    const { s, refillBin, rate } = await transferScenario("serial-limit", 2);
    await f.db
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: true })
      .where("companyId", "=", f.companyId)
      .where("id", "=", s.makeMethodId)
      .execute();
    await f.db
      .updateTable("jobMaterial")
      .set({ quantity: 1 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", s.line.id)
      .execute();
    const input = await refillBin();
    expect(await consumePreviousBatch(refillOwner(), input)).toBeRefused({
      category: "validation"
    });
    expect(await s.quantityIssued()).toBe(0);
    expect(await s.consumed()).toEqual({});
    expect(await rate()).toBeNull();
  });

  async function twoOperations(key: string, whole: boolean) {
    const { s, refillBin, rate, destination } = await transferScenario(key);
    const other = await s.addOperation();
    const otherLine = await s.addLine(other.id);
    await f.db
      .updateTable("jobMaterial")
      .set({ storageUnitId: destination })
      .where("companyId", "=", f.companyId)
      .where("id", "=", otherLine.id)
      .execute();
    const quantity = whole ? 5 : 3;
    expect(
      await issueItemToJob(planner(), {
        jobId: s.jobId,
        itemId: s.itemId,
        quantity,
        jobOperationId: whole ? other.id : s.job.operationId
      })
    ).toBeOk();
    const lot = await f.db
      .selectFrom("itemLedger")
      .select("trackedEntityId")
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", s.itemId)
      .where("entryType", "=", "Consumption")
      .executeTakeFirstOrThrow();
    const output = await f.db
      .selectFrom("trackedEntity")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where(sql<string>`attributes->>'Job Make Method'`, "=", s.makeMethodId)
      .executeTakeFirstOrThrow();
    const post = async (
      type: "trackedEntitiesToOperation" | "unconsumeTrackedEntities",
      materialId: string
    ) => {
      const result = await invokePosting(
        handlesOf(f.ctx),
        "issue",
        {
          type,
          materialId,
          parentTrackedEntityId: output.id,
          children: [{ trackedEntityId: lot.trackedEntityId!, quantity }]
        },
        issueMaterial
      );
      expect(result.error).toBeNull();
    };
    const reassign = async () => {
      await post("unconsumeTrackedEntities", whole ? otherLine.id : s.line.id);
      await post(
        "trackedEntitiesToOperation",
        whole ? s.line.id : otherLine.id
      );
    };
    const refillForFirst = async () => ({
      ...(await refillBin()),
      jobOperationId: s.job.operationId
    });
    return { refillForFirst, reassign, rate };
  }

  test("a returned split used by another operation cannot set the original operation's rate", async () => {
    const { refillForFirst, reassign, rate } = await twoOperations(
      "split-return",
      false
    );
    await reassign();
    expect(
      await recalculateConsumptionRate(refillOwner(), await refillForFirst())
    ).toBeRefused({ category: "validation" });
    expect(await rate()).toBeNull();
  });

  test("reissuing a whole batch after refill cannot change which operation used it before refill", async () => {
    const { refillForFirst, reassign, rate } = await twoOperations(
      "whole-return",
      true
    );
    const input = await refillForFirst();
    expect(await recalculateConsumptionRate(refillOwner(), input)).toBeRefused({
      category: "validation"
    });
    await reassign();
    expect(await recalculateConsumptionRate(refillOwner(), input)).toBeRefused({
      category: "validation"
    });
    expect(await rate()).toBeNull();
  });
});
