// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

//
// Scrap approval: the estimate a scrap rule is matched against, who may sign
// it, the record written before the posting, and the ERP's job quantity
// entry, which only an approver may use. Approval rules are a commercial
// feature, off in the community edition.

import type { Actor } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import type { Result } from "@carbon/database/postgrest";
import * as scrapApproval from "@carbon/ee/approvals/scrap.server";
import type { ServiceError } from "@carbon/errors";
import { postScrapWithApproval } from "@mes/services/scrap-approval.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientRefusing, keyCaller } from "@tests/helpers/callers";
import {
  createCompany,
  type Company,
  createJob,
  seed,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import {
  draftReceiptFromPurchaseOrder,
  stockPart
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { claims, testContext } from "@tests/helpers/test-context";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import { adjustInventory } from "~/modules/inventory/inventory.server";
import { postReceipt } from "~/modules/inventory/inventory.service";
import {
  createProductionQuantity,
  updateProductionQuantity
} from "~/modules/production/production.server";
import {
  completeIssue,
  partialInspection,
  rejectInspection
} from "~/modules/quality/quality.server";
import { completeIssueWithDisposition } from "~/modules/quality/quality.service";
import { invokePosting } from "~/modules/shared/shared.service";

let client: SupabaseClient<Database>;
let f: Company;
let job: Awaited<ReturnType<typeof createJob>>;
let people: { approver: string; operator: string };
/** Reaches PostgREST with an API key, as any integration can. */
let keyClient: SupabaseClient<Database>;

/** Every page of the modules a scrap touches. */
const held = {
  production: "all",
  inventory: "all",
  quality: "all",
  accounting: "all"
} as const;

function userActor(userId: string): Actor {
  return {
    type: "user",
    role: "employee",
    userId,
    permissions: claims(held, f.companyId)
  };
}

function apiKeyActor(): Actor {
  return {
    type: "apiKey",
    createdBy: USER,
    permissions: claims(held, f.companyId)
  };
}

function contextFor(actor: Actor, caller: SupabaseClient<Database> = client) {
  return testContext({
    actor,
    company: { id: f.companyId, groupId: f.groupId },
    caller,
    system: client,
    pg: f.db
  });
}

/** What an operation refused with, null when it did not. */
const errorOf = (outcome: Result<unknown, ServiceError>) =>
  outcome.isErr() ? outcome.error : null;

/** Replaces the company's scrap rules with tiers from these floors. */
async function scrapRules(...floors: number[]) {
  await f.db
    .deleteFrom("approvalRule")
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "scrap")
    .execute();
  if (floors.length === 0) return;
  await f.db
    .insertInto("approvalRule")
    .values(
      floors.map((lowerBoundAmount) => ({
        documentType: "scrap" as const,
        lowerBoundAmount,
        approverGroupIds: [people.approver, people.operator],
        enabled: true,
        companyId: f.companyId,
        createdBy: USER
      }))
    )
    .execute();
}

const scrapOf = (quantity: number) =>
  scrapApproval.describeScrap(f.db, f.companyId, {
    type: "operation",
    jobOperationId: job.operationId,
    quantity
  });

/** Only `people.approver` may sign; every tier floor given applies to them. */
async function approverOnlyRules(...floors: number[]) {
  await scrapRules(...floors);
  await f.db
    .updateTable("approvalRule")
    .set({ approverGroupIds: [people.approver] })
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "scrap")
    .execute();
}

async function newScrapReason(name: string) {
  const reason = await f.db
    .insertInto("scrapReason")
    .values({
      name: `${f.prefix} ${name}`,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return reason.id;
}

/** An item of the company with this unit cost, bought unless `make`. */
async function costedItem(
  key: string,
  unitCost: number,
  {
    tracking = "Inventory",
    make = false,
    type = "Part"
  }: {
    tracking?: "Inventory" | "Serial" | "Batch";
    make?: boolean;
    type?: "Part" | "Service" | "Tool";
  } = {}
) {
  const id = `${f.prefix}-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id,
        readableId: id,
        name: key,
        type,
        itemTrackingType: tracking,
        replenishmentSystem: make ? "Make" : "Buy",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    // The item insert creates its itemCost row.
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost })
      .where("itemId", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  return id;
}

async function scrappedOnOperation() {
  const operation = await f.db
    .selectFrom("jobOperation")
    .select("quantityScrapped")
    .where("id", "=", job.operationId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return Number(operation.quantityScrapped);
}

describe("scrap approval", () => {
  test.beforeAll(async ({ db }) => {
    client = getTestServiceRoleClient();
    f = await createCompany(db);
    job = await createJob(f, "1");
    people = {
      approver: `${f.prefix}-approver`,
      operator: `${f.prefix}-operator`
    };
    const employeeType = `${f.prefix}-type`;
    // No triggers: the employee type would want the groups a seed makes.
    await withoutTriggers(f.db, async (trx) => {
      await trx
        .insertInto("user")
        .values([
          {
            id: people.approver,
            email: `${f.prefix}-approver@carbon.ms`,
            firstName: "Sam",
            lastName: "Approver"
          },
          {
            id: people.operator,
            email: `${f.prefix}-operator@carbon.ms`,
            firstName: "Olu",
            lastName: "Operator"
          }
        ])
        .execute();
      await trx
        .insertInto("employeeType")
        .values({ id: employeeType, name: f.prefix, companyId: f.companyId })
        .execute();
      await trx
        .insertInto("employee")
        .values(
          [people.approver, people.operator].map((id) => ({
            id,
            companyId: f.companyId,
            employeeTypeId: employeeType,
            active: true
          }))
        )
        .execute();
    });
    // Both have a console PIN; the operator is in the approver list too, as an
    // operator who is also a lead would be.
    for (const [employeeId, pin] of [
      [people.approver, "4321"],
      [people.operator, "1234"]
    ] as const) {
      await sql`SELECT set_employee_pin(${employeeId}, ${f.companyId}, ${pin}, ${USER})`.execute(
        f.db
      );
    }
    keyClient = await keyCaller(f, { "production.jobs": "Full" });
  });

  test("has no rule to meet until one is enabled", async () => {
    await scrapRules();
    expect(await scrapApproval.hasScrapApprovalRules(client, f.companyId)).toBe(
      false
    );
    await scrapRules(0);
    expect(await scrapApproval.hasScrapApprovalRules(client, f.companyId)).toBe(
      true
    );
  });

  test("values operation scrap at the material it writes off", async () => {
    // Two parts per unit at a unit cost of 10.
    const scrap = await scrapOf(3);
    expect(scrap).toMatchObject({
      jobId: job.jobId,
      jobOperationId: job.operationId,
      itemId: f.assemblyId,
      quantity: 3,
      estimatedValue: 60
    });
  });

  /**
   * A job whose operation holds two brackets at 10 (the job helper's), a
   * $5000 serial motor and a made subassembly holding a $500 housing; the
   * subassembly item costs 0. Built once for the tests that read it.
   */
  const madeJob = (() => {
    let built: Promise<{
      operationId: string;
      subassemblyLineId: string;
      subassembly: string;
    }> | null = null;
    return () => {
      built ??= (async () => {
        const valued = await createJob(f, "valued");
        const motor = await costedItem("motor", 5000, { tracking: "Serial" });
        const housing = await costedItem("housing", 500);
        const subassembly = await costedItem("subassembly", 0, {
          tracking: "Serial",
          make: true
        });
        const topMethod = await f.db
          .selectFrom("jobMakeMethod")
          .select("id")
          .where("jobId", "=", valued.jobId)
          .where("parentMaterialId", "is", null)
          .executeTakeFirstOrThrow();
        const onOperation = {
          jobId: valued.jobId,
          jobMakeMethodId: topMethod.id,
          jobOperationId: valued.operationId,
          itemType: "Part",
          quantity: 1,
          estimatedQuantity: 1,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        };
        await f.db
          .insertInto("jobMaterial")
          .values({
            ...onOperation,
            itemId: motor,
            methodType: "Pull from Inventory",
            description: "Motor",
            requiresSerialTracking: true
          })
          .execute();
        const made = await f.db
          .insertInto("jobMaterial")
          .values({
            ...onOperation,
            itemId: subassembly,
            methodType: "Make to Order",
            description: "Subassembly"
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        // Inserting a Make to Order line makes its job make method.
        const subMethod = await f.db
          .selectFrom("jobMakeMethod")
          .select("id")
          .where("parentMaterialId", "=", made.id)
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow();
        await f.db
          .insertInto("jobMaterial")
          .values({
            ...onOperation,
            jobMakeMethodId: subMethod.id,
            jobOperationId: null,
            itemId: housing,
            methodType: "Pull from Inventory",
            description: "Housing"
          })
          .execute();
        return {
          operationId: valued.operationId,
          subassemblyLineId: made.id,
          subassembly
        };
      })();
      return built;
    };
  })();

  // A unit holds what is scanned in and what was made for it, not only what
  // is backflushed: a costly serial part or a made subassembly must meet the
  // tiers.
  test("values operation scrap with its tracked parts and made subassemblies", async () => {
    const { operationId } = await madeJob();
    expect(
      await scrapApproval.describeScrap(f.db, f.companyId, {
        type: "operation",
        jobOperationId: operationId,
        quantity: 2
      })
    ).toMatchObject({
      quantity: 2,
      // (20 brackets + 5000 motor + 500 in the subassembly) × 2.
      estimatedValue: 11040
    });
  });

  // Scrapped as a component, the same subassembly holds the same parts.
  test("values a made subassembly scrapped as a component at what its method puts in it", async () => {
    const { subassemblyLineId, subassembly } = await madeJob();
    const unitId = `${f.prefix}-subassembly-unit`;
    await seed(f, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          readableId: "SA-001",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: subassembly,
          itemId: subassembly,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect(
      await scrapApproval.describeScrap(f.db, f.companyId, {
        type: "material",
        jobMaterialId: subassemblyLineId,
        trackedEntityId: unitId
      })
    ).toMatchObject({ quantity: 1, estimatedValue: 500 });
  });

  // The scrap journal relieves a component at its item's cost; a subassembly
  // costed before (stocked, or by hand) is never valued under it, whatever
  // its method holds.
  test("values a costed subassembly scrapped as a component at no less than its item's cost", async () => {
    const costedJob = await createJob(f, "costed-component");
    const costed = await costedItem("costed-subassembly", 2000, {
      tracking: "Serial",
      make: true
    });
    const housing = await costedItem("costed-housing", 500);
    const line = await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: costedJob.jobId,
        jobMakeMethodId: (
          await f.db
            .selectFrom("jobOperation")
            .select("jobMakeMethodId")
            .where("id", "=", costedJob.operationId)
            .executeTakeFirstOrThrow()
        ).jobMakeMethodId!,
        jobOperationId: costedJob.operationId,
        itemId: costed,
        itemType: "Part",
        methodType: "Make to Order",
        description: "Costed subassembly",
        quantity: 1,
        estimatedQuantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const unitId = `${f.prefix}-costed-unit`;
    await seed(f, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          readableId: "SA-002",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: costed,
          itemId: costed,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    const value = async () =>
      (
        await scrapApproval.describeScrap(f.db, f.companyId, {
          type: "material",
          jobMaterialId: line.id,
          trackedEntityId: unitId
        })
      ).estimatedValue;

    // Its method has no lines yet.
    expect(await value()).toBe(2000);

    const subMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("parentMaterialId", "=", line.id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: costedJob.jobId,
        jobMakeMethodId: subMethod.id,
        jobOperationId: null,
        itemId: housing,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Housing",
        quantity: 1,
        estimatedQuantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    // A $500 housing inside does not lower it.
    expect(await value()).toBe(2000);
  });

  // The scrap journal writes off every line of the earlier operations, a
  // service or a tool too; the value a rule is matched against never counts
  // less.
  test("values operation scrap with every line of the earlier operations", async () => {
    const later = await createJob(f, "earlier-lines");
    const service = await costedItem("prep-service", 300, { type: "Service" });
    const tool = await costedItem("prep-tool", 200, { type: "Tool" });
    const operation = await f.db
      .selectFrom("jobOperation")
      .select(["jobMakeMethodId", "processId", "order"])
      .where("id", "=", later.operationId)
      .executeTakeFirstOrThrow();
    const earlier = await f.db
      .insertInto("jobOperation")
      .values({
        jobId: later.jobId,
        jobMakeMethodId: operation.jobMakeMethodId,
        processId: operation.processId,
        order: Number(operation.order) - 1,
        description: "Prepare",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("jobMaterial")
      .values(
        [
          { itemId: service, itemType: "Service" as const },
          { itemId: tool, itemType: "Tool" as const }
        ].map((line) => ({
          ...line,
          jobId: later.jobId,
          jobMakeMethodId: operation.jobMakeMethodId!,
          jobOperationId: earlier.id,
          methodType: "Pull from Inventory" as const,
          description: line.itemType,
          quantity: 1,
          estimatedQuantity: 1,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();

    expect(
      await scrapApproval.describeScrap(f.db, f.companyId, {
        type: "operation",
        jobOperationId: later.operationId,
        quantity: 1
      })
    ).toMatchObject({
      // 20 brackets here + a $300 service and a $200 tool before.
      estimatedValue: 520
    });
  });

  test("asks only scrap at or above the lowest tier for an approver", async () => {
    await scrapRules(100);
    const under = await scrapApproval.getScrapApprovalRequirement(
      client,
      f.db,
      { companyId: f.companyId, recordedBy: USER, estimatedValue: 60 }
    );
    expect(under.required).toBe(false);

    const over = await scrapApproval.getScrapApprovalRequirement(client, f.db, {
      companyId: f.companyId,
      recordedBy: USER,
      estimatedValue: 120
    });
    expect(over.required).toBe(true);
  });

  test("offers the approvers with a PIN, never the person scrapping", async () => {
    await scrapRules(0);
    const requirement = await scrapApproval.getScrapApprovalRequirement(
      client,
      f.db,
      {
        companyId: f.companyId,
        recordedBy: people.operator,
        estimatedValue: 60
      }
    );
    expect(requirement.required).toBe(true);
    if (!requirement.required) return;
    expect(requirement.approvers.map((a) => a.id)).toEqual([people.approver]);
    expect(requirement.currencyCode).toBe("USD");
    expect(requirement.decimalPlaces).toBe(2);
  });

  test("says why no one is offered when the recorder is the only approver or the group is empty", async () => {
    await scrapRules(0);
    const offeredTo = async (approverGroupIds: string[]) => {
      await f.db
        .updateTable("approvalRule")
        .set({ approverGroupIds })
        .where("companyId", "=", f.companyId)
        .where("documentType", "=", "scrap")
        .execute();
      const requirement = await scrapApproval.getScrapApprovalRequirement(
        client,
        f.db,
        {
          companyId: f.companyId,
          recordedBy: people.operator,
          estimatedValue: 60
        }
      );
      if (!requirement.required) throw new Error("expected an approval");
      return {
        approvers: requirement.approvers.map((approver) => approver.id),
        noApproverReason: requirement.noApproverReason
      };
    };
    const emptyGroup = `${f.prefix}-empty-group`;
    await withoutTriggers(f.db, (trx) =>
      trx
        .insertInto("group")
        .values({ id: emptyGroup, name: "Nobody", companyId: f.companyId })
        .execute()
    );

    // The operator has a PIN, but never signs their own scrap.
    expect(await offeredTo([people.operator])).toEqual({
      approvers: [],
      noApproverReason: "only-recorder"
    });
    expect(await offeredTo([emptyGroup])).toEqual({
      approvers: [],
      noApproverReason: "no-active-approver"
    });
    expect(await offeredTo([people.approver])).toEqual({
      approvers: [people.approver],
      noApproverReason: null
    });
  });

  // Read as "no group members", a failed read left the prompt with no
  // approver, or without a group's members.
  test("refuses to offer approvers when the approver group read fails", async () => {
    await scrapRules(0);
    await expect(
      scrapApproval.getScrapApprovalRequirement(
        clientRefusing(({ path }) => path === "rpc/users_for_groups"),
        f.db,
        {
          companyId: f.companyId,
          recordedBy: people.operator,
          estimatedValue: 60
        }
      )
    ).rejects.toThrow("Failed to read approver groups");
  });

  test("refuses the recorder and a person outside the rule", async () => {
    await scrapRules(0);
    const self = await scrapApproval.authorizeScrapApprover(client, {
      companyId: f.companyId,
      approverId: people.operator,
      recordedBy: people.operator,
      estimatedValue: 60
    });
    expect(self.error?.code).toBe("self");

    const outsider = await scrapApproval.authorizeScrapApprover(client, {
      companyId: f.companyId,
      approverId: USER,
      recordedBy: people.operator,
      estimatedValue: 60
    });
    expect(outsider.error?.code).toBe("forbidden");

    const approver = await scrapApproval.authorizeScrapApprover(client, {
      companyId: f.companyId,
      approverId: people.approver,
      recordedBy: people.operator,
      estimatedValue: 60
    });
    expect(approver.error).toBeNull();
  });

  test("records the approval before the posting and marks it posted", async () => {
    const scrap = await scrapOf(2);
    const recorded = await scrapApproval.recordScrapApproval(f.db, {
      companyId: f.companyId,
      scrap,
      recordedBy: people.operator,
      approvedBy: people.approver
    });

    const request = await f.db
      .selectFrom("approvalRequest")
      .select(["status", "amount", "requestedBy", "decisionBy", "documentId"])
      .where("id", "=", recorded.approvalRequestId)
      .executeTakeFirstOrThrow();
    expect(request).toMatchObject({
      status: "Approved",
      amount: 40,
      requestedBy: people.operator,
      decisionBy: people.approver,
      documentId: recorded.scrapRequestId
    });

    // The approvals view names the job and the item.
    const view = await client
      .from("approvalRequests")
      .select("documentReadableId, documentDescription")
      .eq("id", recorded.approvalRequestId)
      .single();
    expect(view.data).toEqual({
      documentReadableId: "J-1",
      documentDescription: `${f.prefix}-ASSY`
    });

    // Listed before it posted, as not confirmed.
    const before = await scrapApproval.getScrapApprovals(client, f.companyId, {
      limit: 10,
      offset: 0
    });
    expect(
      before.data?.find((row) => row.id === recorded.scrapRequestId)?.postedAt
    ).toBeNull();

    await scrapApproval.markScrapApprovalPosted(f.db, {
      companyId: f.companyId,
      scrapRequestIds: [recorded.scrapRequestId],
      userId: people.operator
    });
    const after = await scrapApproval.getScrapApprovals(client, f.companyId, {
      limit: 10,
      offset: 0
    });
    const listed = after.data?.find(
      (row) => row.id === recorded.scrapRequestId
    );
    // Posted: the list shows when.
    expect(listed?.postedAt).toEqual(expect.any(String));
    expect(listed).toMatchObject({
      jobReadableId: "J-1",
      quantity: 2,
      estimatedValue: 40,
      createdBy: people.operator,
      approvedBy: people.approver,
      approvalStatus: "Approved"
    });
  });

  test("removes the record of a scrap the posting refused", async () => {
    const recorded = await scrapApproval.recordScrapApproval(f.db, {
      companyId: f.companyId,
      scrap: await scrapOf(1),
      recordedBy: people.operator,
      approvedBy: people.approver
    });
    await scrapApproval.discardScrapApproval(f.db, {
      companyId: f.companyId,
      scrapRequestIds: [recorded.scrapRequestId]
    });
    const left = await f.db
      .selectFrom("approvalRequest")
      .select("id")
      .where("documentId", "=", recorded.scrapRequestId)
      .execute();
    const request = await f.db
      .selectFrom("scrapRequest")
      .select("id")
      .where("id", "=", recorded.scrapRequestId)
      .execute();
    expect(left).toHaveLength(0);
    expect(request).toHaveLength(0);
  });

  test("posts a batch's scrap without asking only past phase 1, confirming its one approval", async () => {
    const newBatch = async (key: string) =>
      (
        await f.db
          .insertInto("jobOperationBatch")
          .values({
            readableId: `${f.prefix}-${key}`,
            locationId: f.locationId,
            processId: `${f.prefix}-process-1`,
            status: "Active",
            companyId: f.companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const pastPhaseOne = (batchId: string) =>
      f.db
        .updateTable("jobOperationBatch")
        .set({ status: "Completing" })
        .where("id", "=", batchId)
        .where("companyId", "=", f.companyId)
        .execute();
    const reused = (batchId: string, quantity: number) =>
      scrapApproval.findBatchScrapApproval(f.db, {
        companyId: f.companyId,
        jobOperationBatchId: batchId,
        quantity
      });

    const approved = await newBatch("B1");
    const recorded = await scrapApproval.recordScrapApproval(f.db, {
      companyId: f.companyId,
      scrap: await scrapApproval.describeScrap(f.db, f.companyId, {
        type: "batch",
        jobOperationBatchId: approved,
        members: [{ jobOperationId: job.operationId, scrapQuantity: 2 }]
      }),
      recordedBy: people.operator,
      approvedBy: people.approver
    });
    // A record kept from a failed attempt while the batch is still Active.
    expect(await reused(approved, 2)).toBeNull();

    await pastPhaseOne(approved);
    // Unconfirmed, it is the record the resume marks posted.
    expect(await reused(approved, 2)).toEqual({
      scrapRequestId: recorded.scrapRequestId
    });
    expect(await reused(approved, 3)).toEqual({ scrapRequestId: null });

    // Phase 1 recorded scrap before a rule applied: the resume records none,
    // so it asks no approver.
    const unruled = await newBatch("B2");
    expect(await reused(unruled, 2)).toBeNull();
    await pastPhaseOne(unruled);
    expect(await reused(unruled, 2)).toEqual({ scrapRequestId: null });
  });

  test("lets only an approver record scrap on a job's quantities", async () => {
    await scrapRules(0);
    const reason = await f.db
      .insertInto("scrapReason")
      .values({
        name: `${f.prefix} damaged`,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const input = {
      jobOperationId: job.operationId,
      type: "Scrap" as const,
      scrapReasonId: reason.id,
      quantity: 1
    };

    const refused = await createProductionQuantity(
      contextFor(userActor(people.operator)),
      input
    );
    // The operator is on the rule too: at a desk an approver signs their
    // own, so take them off it to see a refusal.
    expect(errorOf(refused)).toBeNull();

    await f.db
      .updateTable("approvalRule")
      .set({ approverGroupIds: [people.approver] })
      .where("companyId", "=", f.companyId)
      .where("documentType", "=", "scrap")
      .execute();
    const outsider = await createProductionQuantity(
      contextFor(userActor(people.operator)),
      input
    );
    expect(errorOf(outsider)?.category).toBe("forbidden");

    const approved = await createProductionQuantity(
      contextFor(userActor(people.approver)),
      input
    );
    expect(errorOf(approved)).toBeNull();

    const records = await f.db
      .selectFrom("scrapRequest")
      .innerJoin("approvalRequest", (join) =>
        join
          .onRef("approvalRequest.documentId", "=", "scrapRequest.id")
          .on("approvalRequest.documentType", "=", "scrap")
      )
      .select([
        "scrapRequest.createdBy",
        "scrapRequest.postedAt",
        "approvalRequest.decisionBy"
      ])
      .where("scrapRequest.companyId", "=", f.companyId)
      .where("scrapRequest.jobOperationId", "=", job.operationId)
      .where("scrapRequest.createdBy", "in", [people.operator, people.approver])
      .where("scrapRequest.quantity", "=", 1)
      .execute();
    // The operator's own (while on the rule) and the approver's: both
    // posted, each signed by its recorder.
    expect(records).toHaveLength(2);
    for (const record of records) {
      expect(record.postedAt).toEqual(expect.any(Date));
      expect(record.decisionBy).toBe(record.createdBy);
    }
  });

  test("refuses scrap written straight to the database while a rule is on", async () => {
    await scrapRules(0);
    const before = await scrappedOnOperation();
    const row = {
      jobOperationId: job.operationId,
      type: "Scrap" as const,
      quantity: 1,
      companyId: f.companyId,
      createdBy: USER
    };

    const inserted = await keyClient
      .from("productionQuantity")
      .insert(row)
      .select("id");
    expect(inserted.error?.code).toBe("42501");

    const edited = await keyClient
      .from("jobOperation")
      .update({ quantityScrapped: before + 5 })
      .eq("id", job.operationId)
      .select("id");
    expect(edited.error?.code).toBe("42501");
    expect(await scrappedOnOperation()).toBe(before);

    const rework = await keyClient
      .from("productionQuantity")
      .insert({ ...row, type: "Rework" })
      .select("id");
    expect(rework.error).toBeNull();
  });

  test("refuses a direct Scrap row that names another company's operation", async () => {
    // No rule in this company; the operation is a second company's.
    await scrapRules();
    const other = await createCompany(f.db);
    const otherJob = await createJob(other, "other");
    const scrapped = async () =>
      (
        await other.db
          .selectFrom("jobOperation")
          .select("quantityScrapped")
          .where("id", "=", otherJob.operationId)
          .executeTakeFirstOrThrow()
      ).quantityScrapped;
    const before = await scrapped();

    const inserted = await keyClient
      .from("productionQuantity")
      .insert({
        jobOperationId: otherJob.operationId,
        type: "Scrap",
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .select("id");
    expect(inserted.error?.code).toBe("42501");
    expect(await scrapped()).toBe(before);
  }, 60_000);

  test("allows direct scrap with no rule on, and removing it with one on", async () => {
    await scrapRules();
    const before = await scrappedOnOperation();
    const inserted = await keyClient
      .from("productionQuantity")
      .insert({
        jobOperationId: job.operationId,
        type: "Scrap",
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .select("id")
      .single();
    expect(inserted.error).toBeNull();
    expect(await scrappedOnOperation()).toBe(before + 1);

    await scrapRules(0);
    const removed = await keyClient
      .from("productionQuantity")
      .delete()
      .eq("id", inserted.data!.id)
      .select("id");
    expect(removed.error).toBeNull();
    expect(await scrappedOnOperation()).toBe(before);
  });

  test("records scrap under every tier through the API while a rule is on", async () => {
    const input = {
      jobOperationId: job.operationId,
      type: "Scrap" as const,
      scrapReasonId: await newScrapReason("api"),
      quantity: 1
    };
    const context = contextFor(apiKeyActor(), keyClient);

    await scrapRules(1000);
    const before = await scrappedOnOperation();
    expect(errorOf(await createProductionQuantity(context, input))).toBeNull();
    expect(await scrappedOnOperation()).toBe(before + 1);

    await scrapRules(0);
    const refused = await createProductionQuantity(context, input);
    expect(errorOf(refused)?.category).toBe("forbidden");
    expect(await scrappedOnOperation()).toBe(before + 1);

    await scrapRules();
    expect(errorOf(await createProductionQuantity(context, input))).toBeNull();
    expect(await scrappedOnOperation()).toBe(before + 2);
  });

  test("lets only an approver scrap stock through an inventory adjustment", async () => {
    await approverOnlyRules(0);
    await stockPart(f, 5);
    const input = {
      itemId: f.partId,
      adjustmentType: "Scrap" as const,
      quantity: 2,
      locationId: f.locationId,
      scrapReasonId: await newScrapReason("stock")
    };

    const operator = await adjustInventory(
      contextFor(userActor(people.operator)),
      input
    );
    expect(errorOf(operator)?.category).toBe("forbidden");
    const apiKey = await adjustInventory(contextFor(apiKeyActor()), input);
    expect(errorOf(apiKey)?.category).toBe("forbidden");

    const approved = await adjustInventory(
      contextFor(userActor(people.approver)),
      input
    );
    expect(errorOf(approved)).toBeNull();

    const ledger = await f.db
      .selectFrom("itemLedger")
      .select(["quantity"])
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.partId)
      .where("documentType", "=", "Scrap")
      .execute();
    expect(ledger.map((row) => Number(row.quantity))).toEqual([-2]);

    const listed = await scrapApproval.getScrapApprovals(client, f.companyId, {
      limit: 50,
      offset: 0
    });
    const record = listed.data?.find((row) => row.itemId === f.partId);
    expect(record).toMatchObject({
      jobId: null,
      quantity: 2,
      // Two parts at a unit cost of 10.
      estimatedValue: 20,
      createdBy: people.approver,
      approvedBy: people.approver,
      approvalStatus: "Approved"
    });
    expect(record?.postedAt).toEqual(expect.any(String));
  });

  // The quantities page sends a made-up id when no serial or lot is picked.
  test("refuses an inventory scrap of a lot that does not exist for that reason, rule or not", async () => {
    const lotted = await costedItem("lotted", 5, { tracking: "Batch" });
    const scrapReasonId = await newScrapReason("no lot");
    const scrap = () =>
      adjustInventory(contextFor(userActor(people.approver)), {
        itemId: lotted,
        adjustmentType: "Scrap",
        quantity: 1,
        locationId: f.locationId,
        trackedEntityId: `${f.prefix}-no-such-lot`,
        scrapReasonId
      });

    await scrapRules();
    const unruled = errorOf(await scrap());
    expect(unruled?.message).toBe("Tracked entity not found");

    await approverOnlyRules(0);
    const ruled = errorOf(await scrap());
    expect(ruled?.message).toBe("Tracked entity not found");
    expect(ruled?.status).toBeLessThan(500);
  });

  // On the tablet too: a unit that does not exist is the reason given, and
  // the scrap never reaches its posting.
  test("refuses a tablet scrap of a unit that does not exist for that reason", async () => {
    await approverOnlyRules(0);
    const outcome = await postScrapWithApproval({
      request: new Request("http://mes.test"),
      companyId: f.companyId,
      userId: people.operator,
      sessionUserId: people.operator,
      subject: {
        type: "operation",
        jobOperationId: job.operationId,
        quantity: 1,
        trackedEntityId: `${f.prefix}-no-such-unit`
      },
      approver: {},
      post: () => Promise.reject(new Error("The scrap must not post"))
    });
    expect(outcome).toEqual({
      status: "refused",
      message: "Tracked entity not found"
    });
  });

  test("removes the approval of an inventory scrap the posting refused", async () => {
    await approverOnlyRules(0);
    const scrapReasonId = await newScrapReason("too many");
    // Copies each approval this company records, so the test sees the one
    // written before the posting even after the settlement removes it.
    const seen = `${f.prefix.replaceAll("-", "_")}_recorded_scrap`;
    await sql
      .raw(
        `CREATE TABLE "${seen}" ("id" TEXT NOT NULL);
         CREATE FUNCTION "${seen}"() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           INSERT INTO "${seen}" ("id") VALUES (NEW."id");
           RETURN NEW;
         END $$;
         CREATE TRIGGER "${seen}" AFTER INSERT ON "scrapRequest"
           FOR EACH ROW WHEN (NEW."companyId" = '${f.companyId}')
           EXECUTE FUNCTION "${seen}"();`
      )
      .execute(f.db);
    try {
      const refused = await adjustInventory(
        contextFor(userActor(people.approver)),
        {
          itemId: f.partId,
          adjustmentType: "Scrap",
          quantity: 100000,
          locationId: f.locationId,
          scrapReasonId
        }
      );
      // The posting refused the quantity; the approval check passed.
      expect(errorOf(refused)).not.toBeNull();
      expect(errorOf(refused)?.category).not.toBe("forbidden");

      const recorded = (
        await sql<{ id: string }>`SELECT "id" FROM ${sql.table(seen)}`.execute(
          f.db
        )
      ).rows;
      expect(recorded).toHaveLength(1);
      const left = await f.db
        .selectFrom("scrapRequest")
        .select("id")
        .where("id", "=", recorded[0]!.id)
        .execute();
      expect(left).toEqual([]);
    } finally {
      await sql
        .raw(
          `DROP TRIGGER "${seen}" ON "scrapRequest"; DROP FUNCTION "${seen}"(); DROP TABLE "${seen}";`
        )
        .execute(f.db);
    }
  });

  test("values a tracked scrap with no quantity at the whole entity", async () => {
    // The posting reads quantity 0 as "all of it", as the serial screens send.
    const entity = await f.db
      .insertInto("trackedEntity")
      .values({
        companyId: f.companyId,
        itemId: f.partId,
        quantity: 4,
        status: "Available",
        sourceDocument: "Item",
        sourceDocumentId: f.partId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    expect(
      await scrapApproval.describeScrap(f.db, f.companyId, {
        type: "item",
        itemId: f.partId,
        trackedEntityId: entity.id,
        quantity: 0
      })
    ).toMatchObject({
      itemId: f.partId,
      trackedEntityId: entity.id,
      quantity: 4,
      estimatedValue: 40
    });

    // The posting values the item it is given, so the lot must be that item.
    await expect(
      scrapApproval.describeScrap(f.db, f.companyId, {
        type: "item",
        itemId: f.assemblyId,
        trackedEntityId: entity.id,
        quantity: 100
      })
    ).rejects.toThrow();
  });

  // Receipt lots held for inspection in one goods-in unit, received through
  // the real posting; set up once for the tests that use them.
  const heldUnit = () => `${f.prefix}-qc`;
  let heldUnitReady: Promise<void> | null = null;
  const setUpHeldUnit = () => {
    heldUnitReady ??= seed(f, async (trx) => {
      await trx
        .insertInto("storageUnit")
        .values({
          id: heldUnit(),
          name: heldUnit(),
          locationId: f.locationId,
          nettable: false,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      // No rejected storage unit: a Partial lot's remainder stays held where
      // it was received until its issue closes.
      await trx
        .updateTable("location")
        .set({
          inspectionStorageUnitId: heldUnit(),
          rejectedStorageUnitId: null
        })
        .where("id", "=", f.locationId)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .insertInto("sequence")
        .values(
          [
            { table: "inspection", name: "Inspection", prefix: "INS-" },
            { table: "nonConformance", name: "Issue", prefix: "NCR" }
          ].map((row) => ({ ...row, companyId: f.companyId }))
        )
        .onConflict((oc) => oc.doNothing())
        .execute();
      const document = await trx
        .insertInto("inspectionDocument")
        .values({ partId: f.partId, companyId: f.companyId, createdBy: USER })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("itemInspectionDocumentAssignment")
        .values({
          itemId: f.partId,
          usage: "Receipt",
          inspectionDocumentId: document.id,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("nonConformanceType")
        .values({
          name: `${f.prefix} receiving`,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    return heldUnitReady;
  };
  // The postings below run with the interceptors on, as in the app.
  const withTriggers = <T>(run: () => Promise<T>) => run();
  /** Ten parts received into the held unit: their lot's id. */
  const receiveHeldLot = async (key: string) => {
    await setUpHeldUnit();
    const receiptId = await draftReceiptFromPurchaseOrder(f, key);
    await seed(f, (trx) =>
      trx
        .updateTable("receiptLine")
        .set({ storageUnitId: heldUnit() })
        .where("receiptId", "=", receiptId)
        .where("companyId", "=", f.companyId)
        .execute()
    );
    const received = await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId },
      postReceipt
    );
    expect(received.error).toBeNull();
    const lot = await f.db
      .selectFrom("inspection")
      .select("id")
      .where("sourceDocumentId", "=", receiptId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    return lot.id;
  };
  const inHeldUnit = async () =>
    Number(
      (
        await f.db
          .selectFrom("itemLedger")
          .select(sql<number>`COALESCE(SUM("quantity"), 0)`.as("quantity"))
          .where("companyId", "=", f.companyId)
          .where("itemId", "=", f.partId)
          .where("storageUnitId", "=", heldUnit())
          .executeTakeFirstOrThrow()
      ).quantity
    );

  test("lets only an approver complete an issue that scraps a lot's held remainder", async () => {
    await approverOnlyRules(0);
    // Ten received into the held unit, six accepted: four stay held for the NCR.
    const lotId = await receiveHeldLot("held");
    const partial = await withTriggers(() =>
      partialInspection(contextFor({ type: "system", onBehalfOf: USER }), {
        id: lotId,
        acceptedQuantity: 6,
        createNcr: true
      })
    );
    expect(errorOf(partial)).toBeNull();
    const issueId = partial.unwrap()!.issueId!;
    await seed(f, (trx) =>
      trx
        .updateTable("nonConformanceItem")
        .set({ disposition: "Scrap" })
        .where("nonConformanceId", "=", issueId)
        .where("companyId", "=", f.companyId)
        .execute()
    );
    // The six accepted stay in the unit until put away.
    const status = async () =>
      (
        await f.db
          .selectFrom("nonConformance")
          .select("status")
          .where("id", "=", issueId)
          .executeTakeFirstOrThrow()
      ).status;
    expect(await inHeldUnit()).toBe(10);

    const operator = await withTriggers(() =>
      completeIssue(contextFor(userActor(people.operator)), { id: issueId })
    );
    expect(errorOf(operator)?.category).toBe("forbidden");
    const apiKey = await withTriggers(() =>
      completeIssue(contextFor(apiKeyActor()), { id: issueId })
    );
    expect(errorOf(apiKey)?.category).toBe("forbidden");
    expect(await inHeldUnit()).toBe(10);
    expect(await status()).not.toBe("Closed");

    const approved = await withTriggers(() =>
      completeIssue(contextFor(userActor(people.approver)), { id: issueId })
    );
    expect(errorOf(approved)).toBeNull();
    expect(await status()).toBe("Closed");
    expect(await inHeldUnit()).toBe(6);

    const listed = await scrapApproval.getScrapApprovals(client, f.companyId, {
      limit: 50,
      offset: 0
    });
    const records = listed.data?.filter(
      (row) => row.itemId === f.partId && row.quantity === 4
    );
    expect(records).toHaveLength(1);
    expect(records?.[0]).toMatchObject({
      jobId: null,
      // Four parts at a unit cost of 10.
      estimatedValue: 40,
      createdBy: people.approver,
      approvedBy: people.approver,
      approvalStatus: "Approved"
    });
    expect(records?.[0]?.postedAt).toEqual(expect.any(String));
  }, 60_000);

  // An integration closes an issue as the system, as the tablet's postings
  // run, but no approver entered a PIN before it.
  test("refuses an integration's completion that scraps stock while a rule applies", async () => {
    await approverOnlyRules(0);
    const integration = contextFor({ type: "system", onBehalfOf: USER });
    const lotId = await receiveHeldLot("integration");
    const partial = await partialInspection(integration, {
      id: lotId,
      acceptedQuantity: 6,
      createNcr: true
    });
    const issueId = partial.unwrap()!.issueId!;
    const before = await inHeldUnit();
    const complete = () =>
      completeIssueWithDisposition(integration, {
        nonConformanceId: issueId,
        disposition: "Scrap"
      });

    await expect(complete()).rejects.toMatchObject({ category: "forbidden" });
    expect(await inHeldUnit()).toBe(before);

    await scrapRules();
    expect(await complete()).toMatchObject({ closedNow: true });
    expect(await inHeldUnit()).toBe(before - 4);
  }, 60_000);

  test("lets only an approver reject an untracked lot, which writes its stock off", async () => {
    await approverOnlyRules(0);
    const lotId = await receiveHeldLot("rejected");
    const before = await inHeldUnit();
    const status = async () =>
      (
        await f.db
          .selectFrom("inspection")
          .select("status")
          .where("id", "=", lotId)
          .executeTakeFirstOrThrow()
      ).status;
    const reject = (actor: Actor) =>
      withTriggers(() =>
        rejectInspection(contextFor(actor), {
          id: lotId,
          reason: "Wrong part",
          createNcr: false,
          requireOpen: true
        })
      );

    expect(errorOf(await reject(userActor(people.operator)))?.category).toBe(
      "forbidden"
    );
    expect(errorOf(await reject(apiKeyActor()))?.category).toBe("forbidden");
    expect(await status()).toBe("Pending");
    expect(await inHeldUnit()).toBe(before);

    const approved = await reject(userActor(people.approver));
    expect(errorOf(approved)).toBeNull();
    expect(await status()).toBe("Failed");
    expect(await inHeldUnit()).toBe(before - 10);

    const listed = await scrapApproval.getScrapApprovals(client, f.companyId, {
      limit: 50,
      offset: 0
    });
    const records = listed.data?.filter(
      (row) => row.itemId === f.partId && row.quantity === 10
    );
    expect(records).toHaveLength(1);
    expect(records?.[0]).toMatchObject({
      jobId: null,
      // Ten parts at a unit cost of 10.
      estimatedValue: 100,
      createdBy: people.approver,
      approvedBy: people.approver,
      approvalStatus: "Approved"
    });
    expect(records?.[0]?.postedAt).toEqual(expect.any(String));
  }, 60_000);

  test("asks no approval to reject again a decided lot that held its stock", async () => {
    await approverOnlyRules(0);
    const lotId = await receiveHeldLot("decided");
    // A lot decided while its stock had left the unit: Reject again takes
    // nothing from it, so there is nothing to approve.
    await seed(f, (trx) =>
      trx
        .updateTable("inspection")
        .set({ status: "Failed" })
        .where("id", "=", lotId)
        .execute()
    );
    const before = await inHeldUnit();
    const again = await withTriggers(() =>
      rejectInspection(contextFor(userActor(people.operator)), {
        id: lotId,
        reason: "Wrong part",
        createNcr: false
      })
    );
    expect(errorOf(again)).toBeNull();
    expect(await inHeldUnit()).toBe(before);
  }, 60_000);

  test("refuses job quantity scrap that names another company's scrap reason", async () => {
    await approverOnlyRules(0);
    const other = await createCompany(f.db);
    const foreign = await other.db
      .insertInto("scrapReason")
      .values({
        name: `${other.prefix} foreign`,
        companyId: other.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const scrapRows = () =>
      f.db
        .selectFrom("productionQuantity")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("scrapReasonId", "=", foreign.id)
        .execute();
    const created = await createProductionQuantity(
      contextFor(userActor(people.approver)),
      {
        jobOperationId: job.operationId,
        type: "Scrap",
        scrapReasonId: foreign.id,
        quantity: 1
      }
    );
    expect(errorOf(created)?.category).toBe("notFound");

    const own = await createProductionQuantity(
      contextFor(userActor(people.approver)),
      {
        jobOperationId: job.operationId,
        type: "Scrap",
        scrapReasonId: await newScrapReason("own"),
        quantity: 1
      }
    );
    expect(errorOf(own)).toBeNull();
    // A correction that only swaps the reason values no new scrap, and
    // would still write the row as the system.
    const corrected = await updateProductionQuantity(
      contextFor(userActor(people.approver)),
      {
        id: own.unwrap()!.id,
        jobOperationId: job.operationId,
        type: "Scrap",
        scrapReasonId: foreign.id,
        quantity: 1
      }
    );
    expect(errorOf(corrected)?.category).toBe("notFound");
    expect(await scrapRows()).toEqual([]);
  }, 60_000);

  test("refuses to value scrap of another company's tracked entity", async () => {
    // A real entity, stored in a second company.
    const other = await createCompany(f.db);
    const stored = await other.db
      .insertInto("trackedEntity")
      .values({
        companyId: other.companyId,
        itemId: other.partId,
        quantity: 1,
        status: "Available",
        sourceDocument: "Item",
        sourceDocumentId: other.partId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const foreign = stored.id;
    await expect(
      scrapApproval.describeScrap(f.db, f.companyId, {
        type: "operation",
        jobOperationId: job.operationId,
        quantity: 1,
        trackedEntityId: foreign
      })
    ).rejects.toThrow("Tracked entity not found");
    await expect(
      scrapApproval.describeScrap(f.db, f.companyId, {
        type: "item",
        itemId: f.partId,
        quantity: 1,
        trackedEntityId: foreign
      })
    ).rejects.toThrow("Tracked entity not found");
  }, 60_000);

  test("refuses an approver when the tier lookup fails", async () => {
    await scrapRules(0, 500);
    // The operator approves only the lowest tier; scrap of 600 is above it.
    await f.db
      .updateTable("approvalRule")
      .set({ approverGroupIds: [people.operator] })
      .where("companyId", "=", f.companyId)
      .where("documentType", "=", "scrap")
      .where("lowerBoundAmount", "=", 0)
      .execute();
    // The service role with the tier lookup (the one single-row approval
    // rule read) failing, as a dropped connection would.
    const failedLookup = vi.fn(() =>
      Promise.resolve({
        data: null,
        error: { message: "Tier lookup failed" }
      })
    );
    const failingTierLookup = new Proxy(client, {
      get(target, prop, receiver) {
        if (prop !== "from") return Reflect.get(target, prop, receiver);
        return (table: string) => {
          const wrap = (builder: object): object =>
            new Proxy(builder, {
              get(inner, key) {
                if (key === "maybeSingle" && table === "approvalRule") {
                  return failedLookup;
                }
                const value = Reflect.get(inner, key);
                if (typeof value !== "function") return value;
                return (...args: unknown[]) => {
                  const result = value.apply(inner, args);
                  return result && typeof result.eq === "function"
                    ? wrap(result)
                    : result;
                };
              }
            });
          return wrap(target.from(table as "approvalRule"));
        };
      }
    });

    const authority = await scrapApproval.authorizeScrapApprover(
      failingTierLookup,
      {
        companyId: f.companyId,
        approverId: people.operator,
        recordedBy: people.approver,
        estimatedValue: 600
      }
    );
    // A successful lookup refuses this approver too: the refusal counts only
    // if the failure was injected.
    expect(failedLookup).toHaveBeenCalledTimes(1);
    expect(authority.error?.code).toBe("forbidden");
  });

  // With no rule there is nothing to value, so the correction is one write by
  // the caller, as it was before scrap rules.
  test("corrects scrap without reading the row first when no rule is on", async () => {
    await scrapRules();
    const row = {
      jobOperationId: job.operationId,
      type: "Scrap" as const,
      scrapReasonId: await newScrapReason("no rule"),
      quantity: 1
    };
    const user = userActor(people.operator);
    const created = await createProductionQuantity(contextFor(user), row);
    const requests: string[] = [];
    const watching = clientRefusing(({ method, path }) => {
      if (path === "productionQuantity") requests.push(method);
      return false;
    });
    const corrected = await updateProductionQuantity(
      contextFor(user, watching),
      { ...row, id: created.unwrap()!.id, quantity: 3 }
    );
    expect(errorOf(corrected)).toBeNull();
    expect(requests).toEqual(["PATCH"]);
  });

  test("refuses a scrap correction when the quantity changed after it was read", async () => {
    await approverOnlyRules(0);
    const scrapReasonId = await newScrapReason("correction");
    const created = await createProductionQuantity(
      contextFor(userActor(people.approver)),
      {
        jobOperationId: job.operationId,
        type: "Scrap",
        scrapReasonId,
        quantity: 1
      }
    );
    expect(errorOf(created)).toBeNull();
    const rowId = created.unwrap()!.id;
    const quantityOf = async () =>
      Number(
        (
          await f.db
            .selectFrom("productionQuantity")
            .select("quantity")
            .where("id", "=", rowId)
            .executeTakeFirstOrThrow()
        ).quantity
      );

    // Another correction lands between the read and the write: here, while
    // the approval is recorded.
    const trigger = `${f.prefix.replaceAll("-", "_")}_concurrent_correction`;
    await sql
      .raw(
        `CREATE FUNCTION "${trigger}"() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           UPDATE "productionQuantity" SET "quantity" = 5 WHERE "id" = '${rowId}';
           RETURN NEW;
         END $$;
         CREATE TRIGGER "${trigger}" AFTER INSERT ON "scrapRequest"
           FOR EACH ROW WHEN (NEW."companyId" = '${f.companyId}')
           EXECUTE FUNCTION "${trigger}"();`
      )
      .execute(f.db);
    try {
      const corrected = await updateProductionQuantity(
        contextFor(userActor(people.approver)),
        {
          id: rowId,
          jobOperationId: job.operationId,
          type: "Scrap",
          scrapReasonId,
          quantity: 3
        }
      );
      expect(errorOf(corrected)?.category).toBe("conflict");
      expect(await quantityOf()).toBe(5);
    } finally {
      await sql
        .raw(
          `DROP TRIGGER "${trigger}" ON "scrapRequest"; DROP FUNCTION "${trigger}"();`
        )
        .execute(f.db);
    }
  }, 60_000);
});
