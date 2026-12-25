// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { jobOperationBatchStatus } from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import { getScrappableParts } from "@carbon/database/scrappable-parts";
import { NotFoundError, ValidationError } from "@carbon/errors";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { employeesWithPin } from "../console.server";
import { companyHasFeature, companyHasFeatureOrThrow } from "../plan.server";
import {
  batchScrapApprovalToConfirm,
  madeUnitValue,
  materialUnitCost,
  offeredScrapApprovers,
  operationScrapUnitValue,
  resolveScrapPartLines,
  type ScrapValuationMaterial,
  scrapApproverRefusal,
  sumBatchScrap
} from "./scrap";
import {
  canApproveRequest,
  getApprovalRuleByAmount,
  getApproverUserIdsForRule
} from "./service";
import type {
  ScrapApprovalPrompt,
  ScrapDescription,
  ScrapSubject
} from "./types";

export {
  batchScrapPostedDespiteError,
  failedScrapPostingSettlement,
  scrapWriteFailure,
  stockScrapSettlement
} from "./scrap";

const logger = getLogger("ee", "scrap-approval");

// Scrap on the shop floor posts at once (count, backflush, replacement serial,
// journal), so an approval rule is met synchronously: the approver signs on the
// tablet with their console PIN, and the request is written already Approved.
// `scrapRequest` is the document it names. Every reader and writer takes the
// service role or the server's Kysely connection: `approvalRequest` has no
// API-role policy and `scrapRequest` takes no API-role writes.

/**
 * Whether any enabled scrap approval rule could apply. The cheap first check:
 * a company without one never pays for the estimate. Fails closed: a failed
 * plan read throws, as a failed rule read does, rather than reading as a plan
 * without approval rules.
 */
export async function hasScrapApprovalRules(
  serviceRole: SupabaseClient<Database>,
  companyId: string
): Promise<boolean> {
  if (
    !(await companyHasFeatureOrThrow(companyId, {
      feature: "APPROVAL_RULES"
    }))
  ) {
    return false;
  }

  return hasEnabledScrapRule(serviceRole, companyId);
}

/**
 * Whether the company has an enabled scrap rule, whatever its plan. This is
 * what the database's `prevent_direct_scrap_write` reads, so a server write
 * asks it to learn whether a Scrap row must go in as the system.
 */
export async function hasEnabledScrapRule(
  serviceRole: SupabaseClient<Database>,
  companyId: string
): Promise<boolean> {
  const rules = await serviceRole
    .from("approvalRule")
    .select("id")
    .eq("documentType", "scrap")
    .eq("companyId", companyId)
    .eq("enabled", true)
    .limit(1);

  // Fail closed: "no rules" would let every scrap through unapproved.
  if (rules.error) {
    logger.error("Failed to read scrap approval rules", {
      companyId,
      error: rules.error
    });
    throw new Error("Failed to read scrap approval rules");
  }

  return rules.data.length > 0;
}

async function unitCosts(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  itemIds: string[]
): Promise<Map<string, number>> {
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  return costMap(
    await db
      .selectFrom("itemCost")
      .select(["itemId", "costingMethod", "unitCost", "standardCost"])
      .where("companyId", "=", companyId)
      .where("itemId", "in", ids)
      .execute()
  );
}

function costMap(
  rows: {
    itemId: string;
    costingMethod: string | null;
    unitCost: unknown;
    standardCost: unknown;
  }[]
): Map<string, number> {
  return new Map(
    rows.map((row) => [
      row.itemId,
      materialUnitCost({
        costingMethod: row.costingMethod,
        unitCost: row.unitCost == null ? null : Number(row.unitCost),
        standardCost: row.standardCost == null ? null : Number(row.standardCost)
      })
    ])
  );
}

/**
 * Every material line of the jobs, each Make to Order line with its own make
 * method (`madeBy`, by line id), and the costs of their items: what the value
 * of a unit is read from (`operationScrapUnitValue`, `madeUnitValue`).
 */
async function jobValuation(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  jobIds: string[]
): Promise<{
  materials: ScrapValuationMaterial[];
  madeBy: Map<string, string>;
  costs: Map<string, number>;
}> {
  const jobMaterials = db
    .selectFrom("jobMaterial")
    .where("companyId", "=", companyId)
    .where("jobId", "in", jobIds);
  const [rows, methods, costRows] = await Promise.all([
    jobMaterials
      .select([
        "id",
        "itemId",
        "quantity",
        "jobMakeMethodId",
        "jobOperationId",
        "itemType",
        "estimatedQuantity",
        "methodType"
      ])
      .execute(),
    db
      .selectFrom("jobMakeMethod")
      .select(["id", "parentMaterialId"])
      .where("companyId", "=", companyId)
      .where("jobId", "in", jobIds)
      .where("parentMaterialId", "is not", null)
      .execute(),
    db
      .selectFrom("itemCost")
      .select(["itemId", "costingMethod", "unitCost", "standardCost"])
      .where("companyId", "=", companyId)
      .where("itemId", "in", jobMaterials.select("itemId"))
      .execute()
  ]);
  const methodOfLine = new Map(
    methods.map((method) => [method.parentMaterialId, method.id])
  );
  const madeBy = new Map<string, string>();
  const materials = rows.map((row) => {
    const made =
      row.methodType === "Make to Order" ? methodOfLine.get(row.id) : undefined;
    if (made) madeBy.set(row.id, made);
    return {
      itemId: row.itemId,
      quantity: Number(row.quantity),
      jobMakeMethodId: row.jobMakeMethodId,
      jobOperationId: row.jobOperationId,
      itemType: row.itemType,
      estimatedQuantity: Number(row.estimatedQuantity),
      madeByMethodId: made ?? null
    };
  });
  return { materials, madeBy, costs: costMap(costRows) };
}

/**
 * The material cost of one unit scrapped at each operation
 * (`operationScrapUnitValue`), read in five queries for any number of
 * operations.
 */
async function operationUnitValues(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  jobOperationIds: string[]
): Promise<
  Map<string, { jobId: string; itemId: string | null; unitValue: number }>
> {
  const operations = await db
    .selectFrom("jobOperation")
    .innerJoin(
      "jobMakeMethod",
      "jobMakeMethod.id",
      "jobOperation.jobMakeMethodId"
    )
    .select([
      "jobOperation.id",
      "jobOperation.jobId",
      "jobOperation.jobMakeMethodId",
      "jobOperation.order",
      "jobMakeMethod.itemId"
    ])
    .where("jobOperation.companyId", "=", companyId)
    .where("jobOperation.id", "in", jobOperationIds)
    .execute();
  if (operations.length === 0) return new Map();

  const makeMethodIds = [
    ...new Set(operations.map((operation) => operation.jobMakeMethodId))
  ];
  const [routing, { materials, costs }] = await Promise.all([
    db
      .selectFrom("jobOperation")
      .select(["id", "jobMakeMethodId", "order"])
      .where("companyId", "=", companyId)
      .where("jobMakeMethodId", "in", makeMethodIds)
      .execute(),
    jobValuation(db, companyId, [
      ...new Set(operations.map((operation) => operation.jobId))
    ])
  ]);
  const routingSteps = routing.map((step) => ({
    ...step,
    order: Number(step.order)
  }));

  return new Map(
    operations.map((operation) => {
      const unitValue = operationScrapUnitValue({
        operation: { ...operation, order: Number(operation.order) },
        routing: routingSteps,
        materials,
        costs
      });
      return [
        operation.id,
        { jobId: operation.jobId, itemId: operation.itemId, unitValue }
      ];
    })
  );
}

/**
 * The cost of one unit of a component: its item's cost, or for a made
 * subassembly or kit the lines of its own make method (`madeUnitValue`) when
 * they come to more. The scrap journal relieves the item's cost, so the value
 * never falls under it, an empty or unloaded method included.
 */
async function componentUnitValue(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  material: { id: string; jobId: string; itemId: string; methodType: string },
  itemId: string
): Promise<number> {
  // A unit of another item than the line's is not what the line's method makes.
  if (material.methodType === "Make to Order" && itemId === material.itemId) {
    const valuation = await jobValuation(db, companyId, [material.jobId]);
    const itemCost = valuation.costs.get(itemId) ?? 0;
    const method = valuation.madeBy.get(material.id);
    if (method) {
      return Math.max(
        itemCost,
        madeUnitValue({
          jobMakeMethodId: method,
          materials: valuation.materials,
          costs: valuation.costs
        })
      );
    }
    return itemCost;
  }
  return (await unitCosts(db, companyId, [itemId])).get(itemId) ?? 0;
}

/** Throws when a named tracked entity is not this company's. */
async function requireCompanyEntity(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  trackedEntityId: string | null | undefined
): Promise<void> {
  if (!trackedEntityId) return;
  const entity = await db
    .selectFrom("trackedEntity")
    .select("id")
    .where("id", "=", trackedEntityId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!entity) throw new NotFoundError({ message: "Tracked entity not found" });
}

/**
 * What a scrap would write off, before it posts: the record a
 * `scrapRequest` holds, with the estimated value an approval rule is matched
 * against.
 *
 * @throws A `NotFoundError` or `ValidationError` when the operation, material,
 * entity or item is not this company's, or the entity is of another item: the
 * caller passes it on as the reason. Any other throw is a failed read.
 */
export async function describeScrap(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  subject: Exclude<ScrapSubject, { type: "parts" }>
): Promise<ScrapDescription> {
  if (subject.type === "operation") {
    const [values] = await Promise.all([
      operationUnitValues(db, companyId, [subject.jobOperationId]),
      requireCompanyEntity(db, companyId, subject.trackedEntityId)
    ]);
    const operation = values.get(subject.jobOperationId);
    if (!operation)
      throw new NotFoundError({ message: "Job operation not found" });
    return {
      jobId: operation.jobId,
      jobOperationId: subject.jobOperationId,
      jobOperationBatchId: null,
      jobMaterialId: null,
      trackedEntityId: subject.trackedEntityId ?? null,
      itemId: operation.itemId,
      scrapReasonId: subject.scrapReasonId ?? null,
      notes: subject.notes ?? null,
      quantity: subject.quantity,
      estimatedValue: round(operation.unitValue * subject.quantity)
    };
  }

  if (subject.type === "material") {
    const [material, entity] = await Promise.all([
      db
        .selectFrom("jobMaterial")
        .select(["id", "jobId", "itemId", "jobOperationId", "methodType"])
        .where("id", "=", subject.jobMaterialId)
        .where("companyId", "=", companyId)
        .executeTakeFirst(),
      db
        .selectFrom("trackedEntity")
        .select(["id", "itemId", "quantity"])
        .where("id", "=", subject.trackedEntityId)
        .where("companyId", "=", companyId)
        .executeTakeFirst()
    ]);
    if (!material)
      throw new NotFoundError({ message: "Job material not found" });
    if (!entity)
      throw new NotFoundError({ message: "Tracked entity not found" });

    const itemId = entity.itemId ?? material.itemId;
    const quantity = Number(entity.quantity) || 0;
    const unitValue = await componentUnitValue(db, companyId, material, itemId);
    return {
      jobId: material.jobId,
      jobOperationId: material.jobOperationId,
      jobOperationBatchId: null,
      jobMaterialId: material.id,
      trackedEntityId: entity.id,
      itemId,
      scrapReasonId: subject.scrapReasonId ?? null,
      notes: subject.notes ?? null,
      quantity,
      estimatedValue: round(unitValue * quantity)
    };
  }

  if (subject.type === "item") {
    // The posting scraps the entity it is given: with no quantity, all of it.
    const entity = subject.trackedEntityId
      ? await db
          .selectFrom("trackedEntity")
          .select(["itemId", "quantity"])
          .where("id", "=", subject.trackedEntityId)
          .where("companyId", "=", companyId)
          .executeTakeFirst()
      : undefined;
    if (subject.trackedEntityId && !entity) {
      throw new NotFoundError({ message: "Tracked entity not found" });
    }
    // The posting values the item it is given and never compares the two, so
    // a cheap lot named with a costly item would be priced under its tier.
    if (entity?.itemId && entity.itemId !== subject.itemId) {
      throw new ValidationError({
        message: "Tracked entity is not of this item"
      });
    }
    const quantity =
      subject.quantity > 0 ? subject.quantity : Number(entity?.quantity) || 0;
    const costs = await unitCosts(db, companyId, [subject.itemId]);
    return stockScrap(costs, { ...subject, quantity });
  }

  const scrapped = subject.members.filter((member) => member.scrapQuantity > 0);
  const values = await operationUnitValues(
    db,
    companyId,
    scrapped.map((member) => member.jobOperationId)
  );
  if (values.size !== new Set(scrapped.map((m) => m.jobOperationId)).size) {
    throw new NotFoundError({ message: "Job operation not found" });
  }
  const total = sumBatchScrap(scrapped, values);
  return {
    jobId: total.jobId,
    jobOperationId: null,
    jobOperationBatchId: subject.jobOperationBatchId,
    jobMaterialId: null,
    trackedEntityId: null,
    itemId: total.itemId,
    scrapReasonId: null,
    notes: null,
    quantity: total.quantity,
    estimatedValue: round(total.value)
  };
}

/**
 * `describeScrap` for any subject, as the scraps an approval records: one for
 * a single scrap, one per line for the parts scrapped at an operation (each at
 * its item's cost times its quantity, against the parts the operation lists,
 * the read the scrapJobPart posting checks its lines with).
 *
 * @throws A `NotFoundError` or `ValidationError` as `describeScrap` does, and
 * for a line the operation does not list.
 */
export async function describeScraps(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  subject: ScrapSubject
): Promise<ScrapDescription[]> {
  if (subject.type !== "parts") {
    return [await describeScrap(db, companyId, subject)];
  }
  const operation = await getScrappableParts(db, {
    companyId,
    jobOperationId: subject.jobOperationId
  });
  if (!operation)
    throw new NotFoundError({ message: "Job operation not found" });
  const lines = resolveScrapPartLines(operation.materials, subject.lines);
  const costs = await unitCosts(
    db,
    companyId,
    lines.map((line) => line.itemId)
  );
  return lines.map((line) => ({
    jobId: operation.jobId,
    jobOperationId: subject.jobOperationId,
    jobOperationBatchId: null,
    jobMaterialId: line.materialId,
    trackedEntityId: line.trackedEntityId,
    itemId: line.itemId,
    scrapReasonId: subject.scrapReasonId ?? null,
    notes: subject.notes ?? null,
    quantity: line.quantity,
    estimatedValue: round((costs.get(line.itemId) ?? 0) * line.quantity)
  }));
}

type StockScrap = {
  itemId: string;
  quantity: number;
  trackedEntityId?: string | null;
  scrapReasonId?: string | null;
  notes?: string | null;
};

/** Stock scrapped with no job: the item's cost times the quantity. */
function stockScrap(
  costs: Map<string, number>,
  scrap: StockScrap
): ScrapDescription {
  const unitCost = costs.get(scrap.itemId);
  if (unitCost === undefined)
    throw new NotFoundError({ message: "Item not found" });
  return {
    jobId: null,
    jobOperationId: null,
    jobOperationBatchId: null,
    jobMaterialId: null,
    trackedEntityId: scrap.trackedEntityId ?? null,
    itemId: scrap.itemId,
    scrapReasonId: scrap.scrapReasonId ?? null,
    notes: scrap.notes ?? null,
    quantity: scrap.quantity,
    estimatedValue: round(unitCost * scrap.quantity)
  };
}

/**
 * Untracked stock of several items written off together, as completing an
 * issue writes off its Scrap rows: one description per item, at the item's
 * cost, read in one query. Throws when an item is not this company's.
 */
export async function describeStockScraps(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  scraps: Pick<StockScrap, "itemId" | "quantity" | "notes">[]
): Promise<ScrapDescription[]> {
  const scrapped = scraps.filter((scrap) => scrap.quantity > 0);
  const costs = await unitCosts(
    db,
    companyId,
    scrapped.map((scrap) => scrap.itemId)
  );
  return scrapped.map((scrap) => stockScrap(costs, scrap));
}

export type ScrapApprovalRequirement =
  | { required: false }
  | ({ required: true } & ScrapApprovalPrompt);

/**
 * Whether this scrap needs an approver, and who may give it. Authority flows
 * upward: the approvers of the matched tier and of every higher tier qualify,
 * as in `canApproveRequest`. Only active approvers with a console PIN are
 * offered, never the person recording the scrap (`offeredScrapApprovers`).
 */
export async function getScrapApprovalRequirement(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; recordedBy: string; estimatedValue: number }
): Promise<ScrapApprovalRequirement> {
  // Fail closed: a failed lookup, or a failed plan read inside it, must not
  // read as "no rule".
  const matched = await getApprovalRuleByAmount(
    serviceRole,
    "scrap",
    args.companyId,
    args.estimatedValue,
    { failClosed: true }
  );
  if (matched.error) {
    logger.error("Failed to match a scrap approval rule", {
      companyId: args.companyId,
      error: matched.error
    });
    throw new Error("Failed to read scrap approval rules");
  }
  if (!matched.data) return { required: false };

  const rules = await serviceRole
    .from("approvalRule")
    .select("approverGroupIds, defaultApproverId")
    .eq("documentType", "scrap")
    .eq("companyId", args.companyId)
    .eq("enabled", true)
    .gte("lowerBoundAmount", matched.data.lowerBoundAmount ?? 0);
  if (rules.error) {
    logger.error("Failed to read scrap approval rules", {
      companyId: args.companyId,
      error: rules.error
    });
    throw new Error("Failed to read scrap approval rules");
  }

  const expanded = await Promise.all(
    rules.data.map((rule) =>
      // An approver list missing a group's members would be read as "no
      // approver": the scrap is refused with a retry instead.
      getApproverUserIdsForRule(serviceRole, rule, { failClosed: true })
    )
  );
  // `approverGroupIds` mixes group ids and user ids; the employee read below
  // keeps only this company's people. The recorder stays in, so an empty
  // list can say they were the only approver.
  const candidateIds = [
    ...new Set([
      ...expanded.flat(),
      ...rules.data.flatMap((rule) => [
        ...(rule.approverGroupIds ?? []),
        ...(rule.defaultApproverId ? [rule.defaultApproverId] : [])
      ])
    ])
  ];

  // Over the server's connection: a group can hold every employee, more ids
  // than a PostgREST URL carries. Active people of this company, as the
  // `employees` view lists them.
  const [currency, people, withPin] = await Promise.all([
    baseCurrency(serviceRole, args.companyId),
    candidateIds.length > 0
      ? db
          .selectFrom("employee")
          .innerJoin("user", "user.id", "employee.id")
          .select(["employee.id", "user.fullName", "user.avatarUrl"])
          .where("employee.companyId", "=", args.companyId)
          .where("employee.active", "=", true)
          .where("user.active", "=", true)
          .where("employee.id", "in", candidateIds)
          .execute()
      : Promise.resolve([]),
    employeesWithPin(db, {
      companyId: args.companyId,
      employeeIds: candidateIds
    })
  ]);

  const offered = offeredScrapApprovers({
    activeIds: people.map((person) => person.id),
    withPin,
    recordedBy: args.recordedBy
  });
  const offeredIds = new Set(offered.approverIds);
  const approvers = people
    .filter((person) => offeredIds.has(person.id))
    .map((person) => ({
      id: person.id,
      name: person.fullName ?? "",
      avatarUrl: person.avatarUrl ?? null
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    required: true,
    estimatedValue: args.estimatedValue,
    ...currency,
    approvers,
    noApproverReason: offered.noApproverReason
  };
}

/** The company's base currency and its configured decimals, for showing the value. */
async function baseCurrency(
  serviceRole: SupabaseClient<Database>,
  companyId: string
): Promise<{ currencyCode: string; decimalPlaces: number }> {
  const company = await serviceRole
    .from("company")
    .select("baseCurrencyCode, companyGroupId")
    .eq("id", companyId)
    .maybeSingle();
  // Fail closed: the approver must not sign a value in the wrong currency.
  if (company.error) {
    logger.error("Failed to read the company base currency", {
      companyId,
      error: company.error
    });
    throw new Error("Failed to read the company base currency");
  }
  const currencyCode = company.data?.baseCurrencyCode ?? "USD";
  const currency = company.data?.companyGroupId
    ? await serviceRole
        .from("currency")
        .select("decimalPlaces")
        .eq("code", currencyCode)
        .eq("companyGroupId", company.data.companyGroupId)
        .maybeSingle()
    : null;
  if (currency?.error) {
    logger.error("Failed to read the base currency's decimal places", {
      companyId,
      currencyCode,
      error: currency.error
    });
    throw new Error("Failed to read the base currency's decimal places");
  }
  return { currencyCode, decimalPlaces: currency?.data?.decimalPlaces ?? 2 };
}

/**
 * The approver's authority for this scrap, after their PIN was checked. The
 * person recording the scrap never approves it at the tablet; `allowSelf` is
 * for the ERP, where an approver records scrap on their own authority. Throws
 * when the plan cannot be read, rather than reading the lowest tier.
 */
export async function authorizeScrapApprover(
  serviceRole: SupabaseClient<Database>,
  args: {
    companyId: string;
    approverId: string;
    recordedBy: string;
    estimatedValue: number;
    allowSelf?: boolean;
  }
): Promise<
  { error: null } | { error: { code: "self" | "forbidden"; message: string } }
> {
  const canApprove = await canApproveRequest(
    serviceRole,
    {
      amount: args.estimatedValue,
      documentType: "scrap",
      companyId: args.companyId
    },
    args.approverId,
    { failClosed: true }
  );
  return scrapApproverRefusal({
    approverId: args.approverId,
    recordedBy: args.recordedBy,
    canApprove,
    allowSelf: args.allowSelf ?? false
  });
}

/**
 * Records an approved scrap before it posts: the `scrapRequest` and its
 * Approved `approvalRequest`, in one transaction. The caller posts the scrap
 * next and then calls `markScrapApprovalPosted`, or `discardScrapApproval`
 * when the posting refused it. So every posted scrap that needed approval
 * has a record; a crash in between leaves a record with no `postedAt`.
 */
export async function recordScrapApproval(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    scrap: ScrapDescription;
    recordedBy: string;
    approvedBy: string;
    decisionNotes?: string;
  }
): Promise<{
  scrapRequestId: string;
  approvalRequestId: string;
  itemId: string | null;
}> {
  const { scrap, ...rest } = args;
  const [recorded] = await recordScrapApprovals(db, {
    ...rest,
    scraps: [scrap]
  });
  if (!recorded) throw new Error("The scrap approval was not recorded");
  return recorded;
}

/**
 * `recordScrapApproval` for several scraps one approver signed together: a
 * `scrapRequest` and an Approved `approvalRequest` each, in one transaction.
 * Each record names its item, so a write-off of several items can settle
 * them one by one.
 */
export async function recordScrapApprovals(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    scraps: ScrapDescription[];
    recordedBy: string;
    approvedBy: string;
    decisionNotes?: string;
  }
): Promise<
  { scrapRequestId: string; approvalRequestId: string; itemId: string | null }[]
> {
  if (args.scraps.length === 0) return [];
  const now = datetime.timestamp();
  return db.transaction().execute(async (trx) => {
    const scrapRequests = await trx
      .insertInto("scrapRequest")
      .values(
        args.scraps.map((scrap) => ({
          companyId: args.companyId,
          jobId: scrap.jobId,
          jobOperationId: scrap.jobOperationId,
          jobOperationBatchId: scrap.jobOperationBatchId,
          jobMaterialId: scrap.jobMaterialId,
          trackedEntityId: scrap.trackedEntityId,
          itemId: scrap.itemId,
          scrapReasonId: scrap.scrapReasonId,
          quantity: scrap.quantity,
          estimatedValue: scrap.estimatedValue,
          notes: scrap.notes,
          createdBy: args.recordedBy
        }))
      )
      .returning(["id", "estimatedValue", "itemId"])
      .execute();
    const itemIdOf = new Map(
      scrapRequests.map((scrapRequest) => [
        scrapRequest.id,
        scrapRequest.itemId
      ])
    );

    // Each request's amount comes from its own returned row, so the order
    // Postgres returns them in does not matter.
    const approvalRequests = await trx
      .insertInto("approvalRequest")
      .values(
        scrapRequests.map((scrapRequest) => ({
          documentType: "scrap" as const,
          documentId: scrapRequest.id,
          companyId: args.companyId,
          status: "Approved" as const,
          amount: scrapRequest.estimatedValue,
          requestedBy: args.recordedBy,
          requestedAt: now,
          decisionBy: args.approvedBy,
          decisionAt: now,
          decisionNotes: args.decisionNotes ?? null,
          createdBy: args.recordedBy
        }))
      )
      .returning(["id", "documentId"])
      .execute();

    return approvalRequests.map((approvalRequest) => ({
      scrapRequestId: approvalRequest.documentId,
      approvalRequestId: approvalRequest.id,
      itemId: itemIdOf.get(approvalRequest.documentId) ?? null
    }));
  });
}

export async function markScrapApprovalPosted(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; scrapRequestIds: string[]; userId: string }
): Promise<void> {
  if (args.scrapRequestIds.length === 0) return;
  const now = datetime.timestamp();
  await db
    .updateTable("scrapRequest")
    .set({ postedAt: now, updatedBy: args.userId, updatedAt: now })
    .where("id", "in", args.scrapRequestIds)
    .where("companyId", "=", args.companyId)
    // Posted once: a later mark (a resumed batch) keeps the first time.
    .where("postedAt", "is", null)
    .execute();
}

/** Removes the record of a scrap whose posting refused it: nothing was scrapped. */
export async function discardScrapApproval(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; scrapRequestIds: string[] }
): Promise<void> {
  if (args.scrapRequestIds.length === 0) return;
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("approvalRequest")
      .where("documentType", "=", "scrap")
      .where("documentId", "in", args.scrapRequestIds)
      .where("companyId", "=", args.companyId)
      .execute();
    await trx
      .deleteFrom("scrapRequest")
      .where("id", "in", args.scrapRequestIds)
      .where("companyId", "=", args.companyId)
      .where("postedAt", "is", null)
      .execute();
  });
}

/**
 * Whether a batch completion's scrap was recorded already, so the completion
 * posts it without asking (null: ask). Only a batch past phase 1 qualifies:
 * phase 1 recorded its scrap, and the resume records no other. That holds for
 * scrap recorded with no rule on, or under every tier, before a rule applied.
 * A record kept from a failed attempt on an Active batch never lets a scrap
 * through. `scrapRequestId` is the record to mark posted once the resume
 * succeeds (`batchScrapApprovalToConfirm`).
 */
export async function findBatchScrapApproval(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; jobOperationBatchId: string; quantity: number }
): Promise<{ scrapRequestId: string | null } | null> {
  const [batch, rows] = await Promise.all([
    db
      .selectFrom("jobOperationBatch")
      .select("status")
      .where("id", "=", args.jobOperationBatchId)
      .where("companyId", "=", args.companyId)
      .executeTakeFirst(),
    db
      .selectFrom("scrapRequest")
      .select(["id", "quantity", "postedAt"])
      .where("companyId", "=", args.companyId)
      .where("jobOperationBatchId", "=", args.jobOperationBatchId)
      .execute()
  ]);
  if (!jobOperationBatchStatus.is("recorded", batch?.status)) return null;
  return {
    scrapRequestId: batchScrapApprovalToConfirm(
      rows.map((row) => ({
        id: row.id,
        quantity: Number(row.quantity),
        posted: row.postedAt !== null
      })),
      args.quantity
    )
  };
}

/**
 * Every approved scrap of the company, newest first, for the ERP list. A row
 * with no `postedAt` was approved but its posting never confirmed (it failed
 * without a refusal, or is in flight).
 */
export async function getScrapApprovals(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  args: { limit: number; offset: number; jobId?: string | null }
) {
  // No rows without the feature: the page shows the upgrade overlay, so the
  // loader must not throw, and the records stay behind the entitlement.
  if (
    !(await companyHasFeature(companyId, {
      feature: "APPROVAL_RULES"
    }))
  ) {
    return { data: [], count: 0, error: null };
  }

  let query = serviceRole
    .from("scrapRequests")
    .select("*", { count: "exact" })
    .eq("companyId", companyId);
  if (args.jobId) query = query.eq("jobId", args.jobId);
  return query
    .order("createdAt", { ascending: false })
    .order("id", { ascending: true })
    .range(args.offset, args.offset + args.limit - 1);
}
