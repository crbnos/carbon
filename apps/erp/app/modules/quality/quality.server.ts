// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  rejectInspectionInput,
  rejectInspectionPermission
} from "@carbon/api/postings";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { getCompanyTimeZone } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { qualityDocumentStatus } from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { EPSILON, round } from "@carbon/database/precision";
import * as engine from "@carbon/database/quality";
import { approvalDecisionValidator } from "@carbon/ee/approvals";
import {
  cancelPendingApprovals,
  decideApprovalRequest
} from "@carbon/ee/approvals/document.server";
import {
  notifyIssueCreated,
  notifyIssueStatusChanged,
  notifyTaskStatusChanged
} from "@carbon/ee/notifications";
import {
  InternalError,
  isServiceError,
  NotFoundError,
  refusal,
  RuleError,
  ValidationError
} from "@carbon/errors";
import { isUnsafeStoragePath, storage } from "@carbon/files";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { filterEmpty, pluckUnique } from "@carbon/utils/arrays";
import { async } from "@carbon/utils/async";
import { datetime } from "@carbon/utils/datetime";
import { NOT_APPLIED_CODE } from "@carbon/utils/error-reason";
import { pick } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  isModelUploadPath,
  updateChangeNotice
} from "~/modules/items/items.service";
import {
  approveErpStockScraps,
  settleErpScrapApprovals
} from "~/modules/production/production.service";
import {
  deletePurchaseReturnOrder,
  insertPurchaseReturnOrder,
  setPurchaseReturnOrderLineTrackedEntities,
  upsertPurchaseReturnOrderLine
} from "~/modules/purchasing/purchasing.service";
import {
  issueNameNote,
  optionalTiptapDoc,
  requiredTiptapDoc
} from "~/modules/shared/shared.models";
import {
  isActiveCompanyEmployee,
  refuseKeyWithout,
  refuseUnlessOwned,
  updateSortOrder
} from "~/modules/shared/shared.service";
import { ERP_URL, path } from "~/utils/path";
import {
  disposition,
  inspectionDocumentParametersValidator,
  inspectionDocumentSamplingValidator,
  inspectionGaugeValidator,
  inspectionMeasurementValidator,
  inspectionSampleValidator,
  inspectionSaveAnchorsPayloadValidator,
  inspectionSaveBalloonsGeometryPayloadValidator,
  inspectionSaveBalloonsPayloadValidator,
  inspectionSaveFeaturesPayloadValidator,
  isIssueLocked,
  issueAssociationValidator,
  issueValidator,
  issueWorkflowRequiredActionIdsInput,
  nonConformanceAssociationType,
  nonConformanceStatuses,
  nonConformanceTaskStatus,
  riskRegisterValidator
} from "./quality.models";
import type {
  InspectionSaveBalloonsGeometryPayload,
  InspectionSaveFeaturesPayload
} from "./quality.service";
import * as service from "./quality.service";
import { gaugeCalibrationStatusFromDates } from "./quality.utils";

const logger = getLogger("erp", "quality");

// ---------------------------------------------------------------------------
// Operations (`defineServiceFn`): what the routes, the API and MCP all run
// ---------------------------------------------------------------------------

/** Custom field values, as `setCustomFields` reads them off a form. */
const customFieldValues = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);
// --- Issues -----------------------------------------------------------------

/**
 * Open an issue (non-conformance).
 *
 * @remarks
 * Every record the issue names (location, type, workflow, required actions,
 * items, customer, supplier, `trackedEntityIds`) must be the company's, or nothing is
 * created. The issue is inserted, the tracked entities are linked to it, and
 * an issue filed against a job operation links the lot that operation's make
 * method produced onto the item's disposition row. Each linked unit still in
 * stock goes onto its item's disposition row, so Scrap or Use As Is acts on
 * it. The issue's action and approval
 * tasks are then created; when that fails the issue is deleted again. The
 * company's integrations are told. With `changeOrderId` the new issue is
 * linked onto that change notice; a failed link comes back as `warning`.
 *
 * @mcp
 */
export const createIssue = defineServiceFn({
  input: issueValidator.extend({
    name: issueValidator.shape.name.describe(issueNameNote),
    customFields: customFieldValues.optional(),
    trackedEntityIds: z.array(z.string()).optional(),
    changeOrderId: z.string().optional()
  }),
  permission: Permissions.Quality.Issues.Create,

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const trackedEntityIds = [
      ...new Set((input.trackedEntityIds ?? []).filter(Boolean))
    ];

    // insertIssue writes through the service role, and every id below comes
    // from the caller — each lands in this company's issue as a reference
    // whose single-column FK accepts another company's row. One scoped read
    // per table; a miss refuses the whole create.
    const refusals = await Promise.all([
      service.refuseUnlessAllOwned(ctx, "location", [input.locationId]),
      service.refuseUnlessAllOwned(ctx, "nonConformanceType", [
        input.nonConformanceTypeId
      ]),
      service.refuseUnlessAllOwned(ctx, "nonConformanceWorkflow", [
        input.nonConformanceWorkflowId
      ]),
      service.refuseUnlessAllOwned(
        ctx,
        "nonConformanceRequiredAction",
        input.requiredActionIds ?? []
      ),
      service.refuseUnlessAllOwned(ctx, "item", input.items ?? []),
      service.refuseUnlessAllOwned(ctx, "customer", [input.customerId]),
      service.refuseUnlessAllOwned(ctx, "supplier", [input.supplierId]),
      service.refuseUnlessAllOwned(ctx, "trackedEntity", trackedEntityIds)
    ]);
    const refused = filterEmpty(refusals);
    if (refused.length > 0) {
      logger.error("Issue references records outside the company", {
        companyId,
        refusals: refused.map((refusal) => refusal.message)
      });
      return new NotFoundError({ message: "Failed to insert issue" });
    }

    const created = await service.insertIssue(serviceRole, {
      nonConformanceId: input.nonConformanceId || undefined,
      name: input.name,
      priority: input.priority,
      source: input.source,
      locationId: input.locationId,
      nonConformanceTypeId: input.nonConformanceTypeId,
      openDate: input.openDate,
      description: input.description,
      nonConformanceWorkflowId: input.nonConformanceWorkflowId,
      dueDate: input.dueDate,
      closeDate: input.closeDate,
      quantity: input.quantity,
      requiredActionIds: input.requiredActionIds,
      approvalRequirements: input.approvalRequirements,
      items: input.items,
      jobOperationId: input.jobOperationId,
      customerId: input.customerId,
      supplierId: input.supplierId,
      salesOrderLineId: input.salesOrderLineId,
      operationSupplierProcessId: input.operationSupplierProcessId,
      companyId,
      createdBy: userId,
      customFields: input.customFields
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to insert issue",
        cause: created.error
      });
    }
    const { id: issueId, nonConformanceId } = created.data;

    if (trackedEntityIds.length > 0) {
      const linked = await Result.tryPromise({
        try: () =>
          service.linkIssueTrackedEntities(ctx, {
            nonConformanceId: issueId,
            trackedEntityIds
          }),
        catch: (error) => error
      });
      if (linked.isErr()) {
        const removed = await service.deleteIssue(ctx, issueId);
        if (removed.error) {
          logger.error("Failed to remove an issue whose units did not link", {
            companyId,
            issueId,
            error: removed.error
          });
        }
        return new InternalError({
          message: "Failed to link the tracked entities to the issue",
          cause: linked.error
        });
      }
    }

    // An issue filed against a job operation: surface the tracked entity that
    // operation's make method produced onto a disposition row, so the MRB can
    // scrap / rework / use-as-is it at once.
    if (input.jobOperationId) {
      await service.linkJobOperationLot(ctx, {
        nonConformanceId: issueId,
        jobOperationId: input.jobOperationId,
        trackedEntityIds
      });
    }

    const tasks = await service.createIssueTasks(ctx, issueId);
    if (tasks.error) {
      await service.deleteIssue(ctx, issueId);
      return new InternalError({
        message: "Failed to create tasks",
        cause: tasks.error
      });
    }

    await service.notifyIssue(
      ctx,
      (integrations) =>
        notifyIssueCreated({ client, serviceRole }, integrations, {
          companyId,
          userId,
          carbonUrl: `${ERP_URL}${path.to.issue(issueId)}`,
          issue: {
            id: issueId,
            nonConformanceId,
            title: input.name,
            description: input.description ?? "",
            severity: input.priority
          }
        }),
      "Failed to send notifications"
    );

    // Created from a change notice's "Linked Issue" combobox: link the new
    // issue back onto it. The caller's client is RLS-scoped, so it only lands
    // if they can edit the change notice.
    let warning: string | null = null;
    if (input.changeOrderId) {
      const linked = await updateChangeNotice(client, {
        id: input.changeOrderId,
        companyId,
        nonConformanceId: issueId,
        updatedBy: userId
      });
      if (linked.error) {
        logger.error("Failed to link the issue to the change notice", {
          error: linked.error
        });
        warning = "Issue created but failed to link to change notice";
      }
    }

    return { id: issueId, nonConformanceId, warning };
  }
});

/**
 * Set one field on one or more issues.
 *
 * @remarks
 * Refused when any of the issues is closed. `requiredActionIds` and
 * `approvalRequirements` take a comma-separated list, which replaces the
 * issue's; the issue's tasks are then reconciled to it (MRB seeds the
 * Engineering and Quality reviewers, removing it deletes them). An empty
 * value clears any other field.
 *
 * @mcp
 */
export const updateIssueField = defineServiceFn({
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum([...service.issueArrayFields, ...service.issueValueFields]),
    // A list field takes a list, or the form's comma-separated text.
    value: z.union([z.string(), z.array(z.string())]).nullish()
  }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const issues = await client
      .from("nonConformance")
      .select("id, status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (issues.error) {
      return new InternalError({
        message: "Failed to update issue",
        cause: issues.error
      });
    }
    if (issues.data.some((issue) => isIssueLocked(issue.status))) {
      return new RuleError({ message: service.issueLocked });
    }

    const isArrayField =
      field === "requiredActionIds" || field === "approvalRequirements";
    const patch = service.issuePatch(field, value);
    if (patch instanceof ValidationError) return patch;
    const update = await client
      .from("nonConformance")
      .update({
        ...patch,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: "Failed to update issue",
        cause: update.error
      });
    }

    if (isArrayField) {
      // A silent reconcile failure leaves the column and the task list
      // disagreeing. Only the issues the scoped read found are this
      // company's. Bounded: each call takes a pooled connection, and a bulk
      // edit can name hundreds of issues.
      const reconciled = await async.map(
        issues.data,
        ({ id }) => service.createIssueTasks(ctx, id),
        { concurrency: 4 }
      );
      const failed = reconciled.find((r) => r.error)?.error;
      if (failed) {
        return new InternalError({
          message: "Failed to update issue tasks",
          cause: failed
        });
      }
    }
    return { ids };
  }
});

/**
 * Start an issue (In Progress) or reopen it (Registered).
 *
 * @remarks
 * Closing is `completeIssue`, which posts the dispositions. Reopening a
 * closed issue whose dispositions posted inventory transactions is refused:
 * reversing posted value takes a correcting entry. The company's integrations
 * are told.
 *
 * @mcp
 */
export const setIssueStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    status: z.enum(nonConformanceStatuses).exclude(["Closed"])
  }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { id, status }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const serviceRole = ctx.asSystem.supabase;

    // Read with the service role: itemLedger SELECT needs inventory or
    // accounting view, which a quality user may lack, so a caller read would
    // fail open.
    const current = await serviceRole
      .from("nonConformance")
      .select("status")
      .eq("id", id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to update issue status",
        cause: current.error
      });
    }
    if (!current.data) return new NotFoundError({ message: "Issue not found" });
    if (current.data.status === "Closed") {
      const posted = await serviceRole
        .from("itemLedger")
        .select("id")
        .eq("documentType", "Non-Conformance")
        .eq("documentId", id)
        .eq("companyId", companyId)
        .limit(1);
      if (posted.error) {
        return new InternalError({
          message: "Failed to update issue status",
          cause: posted.error
        });
      }
      if (posted.data.length > 0) {
        return new RuleError({
          message:
            "This NCR posted inventory transactions and can't be reopened. Create a correcting entry instead."
        });
      }
    }

    const update = await service.updateIssueStatus(ctx.asCaller.supabase, {
      id,
      companyId,
      status,
      assignee: undefined,
      closeDate: null,
      updatedBy: userId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update issue status",
        cause: update.error
      });
    }
    if (update.data.length === 0)
      return new NotFoundError({ message: "Issue not found" });

    await service.notifyIssue(
      ctx,
      (integrations) =>
        notifyIssueStatusChanged(
          { client: ctx.asCaller.supabase },
          integrations,
          {
            companyId,
            userId,
            carbonUrl: `${ERP_URL}${path.to.issue(id)}`,
            issue: { id, status, nonConformanceId: id, title: "" }
          }
        ),
      "Failed to send notifications"
    );
    return { id, status };
  }
});

/**
 * Complete an issue: post its dispositions and close it.
 *
 * @remarks
 * Every disposition row must be decided (not Pending), and the issue cannot
 * close while a linked supplier return is open. In one transaction the issue
 * is Closed with its close date stamped, the inventory value the dispositions
 * move (scrap and return write-offs, the restore of an inspection lot used as
 * is) posts through `post-nonconformance`, and the units change status; a
 * failure leaves the issue open. An NCR with a Partial receipt lot beside
 * another lot is refused, and so is a Partial untracked lot's NCR with no
 * disposition row for the lot's item. When a scrap approval rule applies to
 * the estimated value of the stock its Scrap rows write off (a Partial lot's
 * held remainder included), only a user who can approve at that tier
 * completes it, and an API key is refused; the approval is recorded with the
 * write-off. The company's integrations are told.
 *
 * @mcp
 */
export const completeIssue = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { id }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const scrap = service.issueScrapApproval(ctx);
    const result = await service.closeIssue(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        nonConformanceId: id,
        companyId,
        userId,
        scrapApproval: scrap.hook
      }
    );
    const scrapRefused = scrap.refusal();
    if (scrapRefused) return scrapRefused;
    if (result.error) {
      return new RuleError({
        message: result.error.message ?? "Failed to close NCR",
        cause: result.error
      });
    }

    await service.notifyIssue(
      ctx,
      (integrations) =>
        notifyIssueStatusChanged(
          { client: ctx.asCaller.supabase },
          integrations,
          {
            companyId,
            userId,
            carbonUrl: `${ERP_URL}${path.to.issue(id)}`,
            issue: { id, status: "Closed", nonConformanceId: id, title: "" }
          }
        ),
      "Failed to send close notifications"
    );
    return { id, warning: result.data.warning };
  }
});

const issueTaskType = z.enum(["investigation", "action", "approval", "review"]);

/**
 * Set the status of an issue's task: an action, approval or review.
 *
 * @remarks
 * Completing it stamps today (in the company's timezone) as its completed
 * date. The task is assigned to `assignee`, or to the caller when none is
 * given. The company's integrations are told.
 *
 * @mcp
 */
export const setIssueTaskStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    status: z.enum(nonConformanceTaskStatus),
    type: issueTaskType,
    assignee: z.string().nullish()
  }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { id, status, type, assignee }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const update = await service.updateIssueTaskStatus(ctx.asCaller.supabase, {
      id,
      status,
      type,
      assignee,
      userId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update status",
        cause: update.error
      });
    }

    const issueId = update.data?.nonConformanceId;
    if (issueId) {
      await service.notifyIssue(
        ctx,
        (integrations) =>
          notifyTaskStatusChanged(
            { client: ctx.asCaller.supabase },
            integrations,
            {
              companyId,
              userId,
              carbonUrl: `${ERP_URL}${path.to.issue(issueId)}`,
              task: { id, status, issueId, title: "", type }
            }
          ),
        "Failed to sync task to Slack"
      );
    }
    return { id, status };
  }
});

/**
 * Assign an issue's action task to one of the issue's suppliers, or clear it.
 *
 * @remarks
 * The supplier must be the company's. An empty `supplierId` clears it.
 *
 * @mcp
 */
export const setIssueTaskSupplier = defineServiceFn({
  input: z.object({ id: z.string(), supplierId: z.string().nullish() }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { id, supplierId }) {
    if (supplierId) {
      const owned = await refuseUnlessOwned(ctx, "supplier", {
        id: supplierId
      });
      if (owned) return owned;
    }
    const result = await ctx.asCaller.supabase
      .from("nonConformanceActionTask")
      .update({ supplierId: supplierId || null, updatedBy: ctx.auditUserId })
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .select("id")
      .maybeSingle();
    if (result.error) {
      return new InternalError({
        message: "Failed to update task supplier",
        cause: result.error
      });
    }
    if (!result.data) return new NotFoundError({ message: "Task not found" });
    return { id };
  }
});

/**
 * Set or clear the due date of an issue's action task.
 *
 * @mcp
 */
export const setIssueActionDueDate = defineServiceFn({
  input: z.object({ id: z.string(), dueDate: z.string().nullish() }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { id, dueDate }) {
    const { error } = await requireAffected(
      ctx.asCaller.supabase
        .from("nonConformanceActionTask")
        .update({ dueDate: dueDate || null })
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (error)
      return new InternalError({ message: error.message, cause: error });
    return { id };
  }
});

/**
 * Reorder an issue's action tasks: `updates` maps each task id to its new
 * position.
 *
 * @mcp
 */
export const reorderIssueActionTasks = defineServiceFn({
  input: z.object({ updates: z.record(z.string(), z.number()) }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { updates }) {
    const ids = Object.keys(updates);
    if (ids.length === 0) return { ids };
    const tasks = await ctx.asCaller.supabase
      .from("nonConformanceActionTask")
      .select("nonConformanceId")
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (tasks.error) {
      return new InternalError({
        message: "Failed to update sort order",
        cause: tasks.error
      });
    }
    const [nonConformanceId, ...others] = pluckUnique(
      tasks.data,
      (task) => task.nonConformanceId
    );
    if (
      !nonConformanceId ||
      others.length > 0 ||
      tasks.data.length !== ids.length
    ) {
      return new RuleError({ message: "The tasks must belong to one issue" });
    }

    await updateSortOrder(ctx.asSystem.pg, {
      table: "nonConformanceActionTask",
      column: "sortOrder",
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      parent: { column: "nonConformanceId", id: nonConformanceId },
      updates: Object.entries(updates).map(([id, sortOrder]) => ({
        id,
        sortOrder
      }))
    });
    return { ids };
  }
});

/**
 * Set a disposition row's disposition or quantity on an issue.
 *
 * @remarks
 * Refused when the issue is closed. `disposition` must be one the picker
 * offers. `quantity` must be zero or more, and is a compare-and-set on
 * `expectedQuantity` (the quantity the caller last saw): a stale value
 * changes nothing. A row with tracked-entity links (its quantity is their
 * sum), or on an issue opened from an inspection, refuses a quantity.
 *
 * @mcp
 */
export const updateIssueItemField = defineServiceFn({
  input: z.discriminatedUnion("field", [
    z.object({
      id: z.string(),
      field: z.literal("disposition"),
      value: z.enum(disposition)
    }),
    z.object({
      id: z.string(),
      field: z.literal("quantity"),
      value: z.number().min(0, "Quantity must be zero or more"),
      expectedQuantity: z.number()
    })
  ]),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const parent = await client
      .from("nonConformanceItem")
      .select("nonConformance(status)")
      .eq("id", input.id)
      .eq("companyId", companyId)
      .single();
    // Without this, an update against a missing row matches nothing and
    // still reports success.
    if (parent.error || !parent.data) {
      return new NotFoundError({ message: "Issue item not found" });
    }
    if (isIssueLocked(parent.data.nonConformance?.status)) {
      return new RuleError({ message: service.issueLocked });
    }

    if (input.field === "quantity") {
      const result = await service.updateIssueItemQuantity(ctx.asSystem.pg, {
        id: input.id,
        companyId,
        userId: ctx.auditUserId,
        quantity: input.value,
        expectedQuantity: input.expectedQuantity
      });
      if (result.error) return new RuleError({ message: result.error.message });
      return { id: input.id };
    }

    const update = await requireAffected(
      client
        .from("nonConformanceItem")
        .update({
          disposition: input.value,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
        .eq("id", input.id)
        .eq("companyId", companyId)
        .select("id")
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update issue item",
        cause: update.error
      });
    }
    return { id: input.id };
  }
});
const associatedRecordTable = {
  items: "item",
  customers: "customer",
  suppliers: "supplier",
  trackedEntities: "trackedEntity"
} as const;

/**
 * Associate a record with an issue: an item, customer, supplier, tracked
 * entity or inspection, or a line of a job (operation), purchase order, sales
 * order, shipment, receipt or return order.
 *
 * @remarks
 * Refused when the issue is closed. A line association needs `lineId`, the
 * line on the document `id`. A job operation also adds the job's item and the
 * tracked entities its make method produced. An inspection links the whole
 * lot (its samples, and every entity of its receipt line) and seeds the
 * item's disposition row with it, under the issue lock.
 *
 * @mcp
 */
export const createIssueAssociation = defineServiceFn({
  input: issueAssociationValidator.safeExtend({ nonConformanceId: z.string() }),
  permission: Permissions.Quality.Issues.Edit,

  async run(ctx, { nonConformanceId, type, id, lineId, quantity }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const failed = (noun: string, cause?: unknown) => {
      logger.error("Failed to create association", { error: cause });
      return new InternalError({
        message: `Failed to create issue ${noun}`,
        cause: cause
      });
    };

    const issue = await client
      .from("nonConformance")
      .select("status")
      .eq("id", nonConformanceId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (issue.error) return failed("association", issue.error);
    if (!issue.data) return new NotFoundError({ message: "Issue not found" });
    if (isIssueLocked(issue.data.status)) {
      return new RuleError({ message: service.issueLocked });
    }

    // These link tables' foreign keys take any company's row.
    if (Object.hasOwn(associatedRecordTable, type)) {
      const linked =
        associatedRecordTable[type as keyof typeof associatedRecordTable];
      const owned = await refuseUnlessOwned(ctx, linked, { id });
      if (owned) return owned;
    }

    const audit = { nonConformanceId, companyId, createdBy: userId };

    switch (type) {
      case "items": {
        const { error } = await client
          .from("nonConformanceItem")
          .insert({ ...audit, itemId: id, quantity: quantity ?? 0 });
        if (error) return failed("item", error);
        break;
      }
      case "customers": {
        const { error } = await client
          .from("nonConformanceCustomer")
          .insert({ ...audit, customerId: id });
        if (error) return failed("customer", error);
        break;
      }
      case "suppliers": {
        const { error } = await client
          .from("nonConformanceSupplier")
          .insert({ ...audit, supplierId: id });
        if (error) return failed("supplier", error);
        break;
      }
      case "trackedEntities": {
        const { error } = await client
          .from("nonConformanceTrackedEntity")
          .insert({ ...audit, trackedEntityId: id });
        if (error) return failed("tracked entity");
        break;
      }
      case "inspections": {
        const linked = await service.linkInspectionToIssue(ctx, {
          nonConformanceId,
          inspectionId: id
        });
        if (!linked.ok) {
          return linked.refusal
            ? new RuleError({ message: linked.refusal })
            : failed("inbound inspection");
        }
        break;
      }
      case "jobOperations": {
        const refusal = await service.attachJobOperationToIssue(ctx, {
          nonConformanceId,
          jobId: id,
          jobOperationId: lineId!
        });
        if (refusal) return refusal;
        break;
      }
      default: {
        const { table, readable, noun } = service.associationHeaders[type];
        let headerQuery = client
          .from(table as "purchaseOrder")
          .select(`id, ${readable}`)
          .eq("id", id);
        // The return orders were the only headers the route scoped; RLS
        // scopes the rest.
        if (table === "salesReturnOrder" || table === "purchaseReturnOrder") {
          headerQuery = headerQuery.eq("companyId", companyId);
        }
        const header = await headerQuery.single();
        if (header.error) return failed(noun, header.error);
        const row = header.data as unknown as Record<string, string | null>;

        const insert = await service.insertLineAssociation(ctx, type, {
          ...audit,
          lineId: lineId!,
          headerId: row.id!,
          readableId: row[readable] ?? null
        });
        if (insert.error) return failed(noun, insert.error);
      }
    }

    return { nonConformanceId, type, id };
  }
});

/**
 * Draft a supplier return from an issue's Return to Supplier rows.
 *
 * @remarks
 * Refused for a closed issue and one with no Return to Supplier row. The
 * supplier is `supplierId`, else the issue's only supplier, else the only
 * supplier of its associated receipts; a tracked entity received from
 * another supplier refuses. Idempotent: quantities a linked return that is
 * not cancelled already covers are left out, and with nothing uncovered no
 * return is drafted (`created` false, `purchaseReturnOrderId` the newest
 * open linked return, if any). Each line is priced from the PO line of the
 * receipt it came in on. Each association row records the quantity it
 * covers, which closing the issue subtracts from its write-off. A failure
 * part-way deletes the draft again.
 *
 * @mcp
 */
export const draftIssueSupplierReturn = defineServiceFn({
  input: z.object({
    nonConformanceId: z.string(),
    supplierId: z.string().nullish()
  }),
  permission: Permissions.Purchasing.Returns.Create,

  async run(ctx, { nonConformanceId: id, supplierId: explicitSupplierId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const [issue, itemRows, issueSuppliers, receiptLineAssociations, existing] =
      await Promise.all([
        client
          .from("nonConformance")
          .select("id, nonConformanceId, status, locationId")
          .eq("id", id)
          .eq("companyId", companyId)
          .single(),
        client
          .from("nonConformanceItem")
          .select(
            "id, itemId, quantity, disposition, links:nonConformanceItemTrackedEntity(trackedEntityId, quantity, trackedEntity(id, status, attributes))"
          )
          .eq("nonConformanceId", id)
          .eq("companyId", companyId)
          .order("createdAt", { ascending: true }),
        client
          .from("nonConformanceSupplier")
          .select("supplierId")
          .eq("nonConformanceId", id)
          .eq("companyId", companyId),
        client
          .from("nonConformanceReceiptLine")
          .select("receiptLineId, receiptId")
          .eq("nonConformanceId", id)
          .eq("companyId", companyId),
        client
          .from("nonConformancePurchaseReturnOrderLine")
          .select(
            "quantity, purchaseReturnOrderId, purchaseReturnOrderLine(itemId, purchaseReturnOrder(id, status))"
          )
          .eq("nonConformanceId", id)
          .eq("companyId", companyId)
      ]);

    if (issue.error) {
      return new NotFoundError({
        message: "Failed to load issue",
        cause: issue.error
      });
    }
    if (issue.data.status === "Closed") {
      return new RuleError({ message: "Issue is already closed" });
    }

    const returnRows = (itemRows.data ?? []).filter(
      (row) => row.disposition === "Return to Supplier"
    );
    if (returnRows.length === 0) {
      return new RuleError({
        message: "No disposition rows are set to Return to Supplier"
      });
    }

    // Supplier: explicit choice → the single associated supplier → the
    // single supplier of the associated receipt lines' receipts.
    if (explicitSupplierId) {
      const supplier = await client
        .from("supplier")
        .select("id")
        .eq("id", explicitSupplierId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (!supplier.data)
        return new NotFoundError({ message: "Supplier not found" });
    }
    let supplierId = explicitSupplierId ?? null;
    if (!supplierId) {
      const associated = [
        ...new Set((issueSuppliers.data ?? []).map((s) => s.supplierId))
      ];
      if (associated.length === 1) {
        supplierId = associated[0];
      } else if (associated.length === 0) {
        const receiptIds = [
          ...new Set(
            (receiptLineAssociations.data ?? [])
              .map((r) => r.receiptId)
              .filter(Boolean) as string[]
          )
        ];
        if (receiptIds.length > 0) {
          const receipts = await client
            .from("receipt")
            .select("id, supplierId")
            .in("id", receiptIds)
            .eq("companyId", companyId);
          const derived = [
            ...new Set(
              (receipts.data ?? []).map((r) => r.supplierId).filter(Boolean)
            )
          ];
          if (derived.length === 1) supplierId = derived[0];
        }
      }
    }
    if (!supplierId) {
      return new RuleError({
        message: "Could not resolve a single supplier — select one explicitly"
      });
    }

    // Tracked-entity provenance against the resolved supplier. Provenance is
    // the Receipt attribute (written by receipt tracking) resolved to that
    // receipt's supplier — nothing writes a Supplier attribute directly.
    const provenanceReceiptIds = [
      ...new Set(
        returnRows.flatMap((row) =>
          (row.links ?? [])
            .map(
              (link) =>
                (
                  (link.trackedEntity?.attributes ?? {}) as Record<
                    string,
                    unknown
                  >
                ).Receipt
            )
            .filter((value): value is string => typeof value === "string")
        )
      )
    ];
    if (provenanceReceiptIds.length > 0) {
      const provenanceReceipts = await client
        .from("receipt")
        .select("id, supplierId")
        .in("id", provenanceReceiptIds)
        .eq("companyId", companyId);
      const foreign = (provenanceReceipts.data ?? []).find(
        (receipt) => receipt.supplierId && receipt.supplierId !== supplierId
      );
      if (foreign) {
        return new RuleError({
          message:
            "A tracked entity on this issue was received from a different supplier"
        });
      }
    }

    // Idempotent coverage: quantities already owned by linked returns that are
    // not cancelled are left out, allocated per item across rows in createdAt
    // order.
    type CoverageRow = {
      quantity: number | null;
      purchaseReturnOrderId: string | null;
      purchaseReturnOrderLine: {
        itemId: string | null;
        purchaseReturnOrder: { id: string; status: string | null } | null;
      } | null;
    };
    const nonCancelled = ((existing.data ?? []) as CoverageRow[]).filter(
      (row) =>
        row.purchaseReturnOrderLine?.purchaseReturnOrder?.status !== "Cancelled"
    );
    const coverageByItem = new Map<string, number>();
    for (const row of nonCancelled) {
      const itemId = row.purchaseReturnOrderLine?.itemId;
      if (!itemId) continue;
      coverageByItem.set(
        itemId,
        (coverageByItem.get(itemId) ?? 0) + Number(row.quantity ?? 0)
      );
    }
    const coveredEntityIds = new Set<string>();
    const linkedReturnIds = [
      ...new Set(
        nonCancelled
          .map((r) => r.purchaseReturnOrderId)
          .filter(Boolean) as string[]
      )
    ];
    if (linkedReturnIds.length > 0) {
      const lines = await client
        .from("purchaseReturnOrderLine")
        .select("id")
        .in("purchaseReturnOrderId", linkedReturnIds)
        .eq("companyId", companyId);
      const lineIds = (lines.data ?? []).map((l) => l.id);
      if (lineIds.length > 0) {
        const picks = await client
          .from("purchaseReturnOrderLineTrackedEntity")
          .select("trackedEntityId")
          .in("purchaseReturnOrderLineId", lineIds)
          .eq("companyId", companyId);
        for (const p of picks.data ?? []) {
          coveredEntityIds.add(p.trackedEntityId);
        }
      }
    }

    const uncoveredRows: {
      row: (typeof returnRows)[number];
      quantity: number;
      entityIds: string[];
    }[] = [];
    for (const row of returnRows) {
      const coverage = coverageByItem.get(row.itemId) ?? 0;
      const rowQuantity = Number(row.quantity ?? 0);
      const offset = Math.min(rowQuantity, coverage);
      if (offset > 0) coverageByItem.set(row.itemId, coverage - offset);
      const uncovered = rowQuantity - offset;
      if (uncovered <= 0) continue;
      uncoveredRows.push({
        row,
        quantity: uncovered,
        entityIds: (row.links ?? [])
          .map((l) => l.trackedEntityId)
          .filter((entityId) => entityId && !coveredEntityIds.has(entityId))
      });
    }

    if (uncoveredRows.length === 0) {
      const openExisting = nonCancelled.find((r) =>
        ["Draft", "To Ship"].includes(
          r.purchaseReturnOrderLine?.purchaseReturnOrder?.status ?? ""
        )
      );
      return {
        created: false,
        purchaseReturnOrderId:
          openExisting?.purchaseReturnOrderLine?.purchaseReturnOrder?.id ?? null
      };
    }

    // Commercial linkage: receipt lines from this supplier for the uncovered
    // items (physical lineage) and their PO-line pricing.
    const receiptLineIds = [
      ...new Set(
        (receiptLineAssociations.data ?? [])
          .map((r) => r.receiptLineId)
          .filter(Boolean) as string[]
      )
    ];
    // Ordered by receivedQuantity desc, so each item anchors to the receipt
    // line with the most received quantity — the cap-governing link.
    const receiptLineByItem = new Map<
      string,
      { id: string; lineId: string | null }
    >();
    if (receiptLineIds.length > 0) {
      const receiptLines = await client
        .from("receiptLine")
        .select(
          "id, itemId, lineId, receivedQuantity, receipt!inner(supplierId)"
        )
        .in("id", receiptLineIds)
        .eq("companyId", companyId)
        .eq("receipt.supplierId", supplierId)
        .order("receivedQuantity", { ascending: false });
      for (const line of receiptLines.data ?? []) {
        if (line.itemId && !receiptLineByItem.has(line.itemId)) {
          receiptLineByItem.set(line.itemId, {
            id: line.id,
            lineId: line.lineId
          });
        }
      }
    }
    const poLineIds = [
      ...new Set(
        [...receiptLineByItem.values()]
          .map((l) => l.lineId)
          .filter(Boolean) as string[]
      )
    ];
    const poLineById = new Map<
      string,
      { unitPrice: number; conversionFactor: number }
    >();
    if (poLineIds.length > 0) {
      const poLines = await client
        .from("purchaseOrderLine")
        .select("id, supplierUnitPrice, conversionFactor")
        .in("id", poLineIds)
        .eq("companyId", companyId);
      for (const line of poLines.data ?? []) {
        poLineById.set(line.id, {
          // supplier currency — the return + credit memo are priced in it
          unitPrice: Number(line.supplierUnitPrice ?? 0),
          conversionFactor: Number(line.conversionFactor ?? 1)
        });
      }
    }

    // The draft return, its lines and picks, then the per-quantity ownership
    // rows.
    const serviceRole = ctx.asSystem.supabase;
    const orderDate = datetime
      .today(await getCompanyTimeZone(client, companyId))
      .toString();
    const returnOrder = await insertPurchaseReturnOrder(client, {
      supplierId,
      companyId,
      companyGroupId: ctx.company.groupId,
      createdBy: userId,
      orderDate,
      locationId: issue.data.locationId ?? undefined
    });
    if (returnOrder.error || !returnOrder.data) {
      return new InternalError({
        message: "Failed to create supplier return",
        cause: returnOrder.error
      });
    }
    const purchaseReturnOrderId = returnOrder.data.id;
    const purchaseReturnOrderReadableId =
      returnOrder.data.purchaseReturnOrderId;

    // Compensating rollback for the chained writes below (they cannot share
    // one transaction because insertPurchaseReturnOrder allocates a sequence
    // via RPC). Deleting the order cascades to its lines, picks and coverage
    // rows. The delete's OWN result is checked: an orphan draft that survives
    // a failed rollback must be reported loudly, because its coverage rows
    // would make every later call under-draft.
    const rollback = async (message: string, cause: unknown) => {
      const deleted = await deletePurchaseReturnOrder(
        serviceRole,
        purchaseReturnOrderId
      );
      const suffix = deleted.error
        ? ` The draft return ${purchaseReturnOrderReadableId} could not be removed — delete it manually before retrying.`
        : "";
      return new InternalError({
        message: `${message}${suffix}`,
        cause: cause
      });
    };

    // Every line and its picks FIRST; the coverage rows LAST, in one batch,
    // once every line landed. A mid-loop failure whose compensating delete
    // also fails leaves a plain orphan draft, never coverage rows for a
    // half-built return — the idempotent re-run reads coverage to decide what
    // is already drafted, so premature coverage would under-draft forever.
    const createdLines: { lineId: string; quantity: number }[] = [];
    for (const { row, quantity, entityIds } of uncoveredRows) {
      const receiptLine = receiptLineByItem.get(row.itemId);
      const poLine = receiptLine?.lineId
        ? poLineById.get(receiptLine.lineId)
        : null;
      const unitPrice = poLine
        ? poLine.unitPrice / (poLine.conversionFactor || 1)
        : 0;

      const line = await upsertPurchaseReturnOrderLine(client, {
        purchaseReturnOrderId,
        itemId: row.itemId,
        quantity,
        unitPrice,
        receiptLineId: receiptLine?.id,
        purchaseOrderLineId: receiptLine?.lineId ?? undefined,
        companyId,
        createdBy: userId
      });
      if (line.error || !line.data) {
        return rollback("Failed to create return line", line.error);
      }

      if (entityIds.length > 0) {
        const picks = await setPurchaseReturnOrderLineTrackedEntities(
          client,
          line.data.id,
          companyId,
          entityIds,
          userId
        );
        if (picks.error) {
          return rollback("Failed to assign tracked entities", picks.error);
        }
      }
      createdLines.push({ lineId: line.data.id, quantity });
    }

    // Written with the service role by design: the bridge runs under
    // purchasing create, and this quality-side link is a system record of it.
    const associations = await serviceRole
      .from("nonConformancePurchaseReturnOrderLine")
      .insert(
        createdLines.map(({ lineId, quantity }) => ({
          nonConformanceId: id,
          purchaseReturnOrderLineId: lineId,
          purchaseReturnOrderId,
          purchaseReturnOrderReadableId,
          quantity,
          companyId,
          createdBy: userId
        }))
      );
    if (associations.error) {
      return rollback("Failed to link the supplier return", associations.error);
    }

    return { created: true, purchaseReturnOrderId };
  }
});

// --- Inspections --------------------------------------------------------------

/**
 * Create an inspection of specific tracked entities.
 *
 * @remarks
 * Every tracked entity must be of one item, Available or On Hold, and in no
 * other open inspection. The lot's size is the number of serials, or the
 * quantity the batches hold; its sampling comes from the inspection plan
 * (`inspectionDocumentId`), else every unit is inspected. Available entities
 * go On Hold until a sample verdict or the lot's disposition releases them
 * (Accept → Available) or rejects them (Reject → Rejected). The work center
 * and assignee say where and by whom it is done; the shop floor lists open
 * inspections by work center.
 *
 * @param trackedEntityIds - The serials or batches to inspect, all of one item.
 * @param inspectionDocumentId - The inspection plan to measure against.
 * @param workCenterId - Where the inspection is done.
 * @param assignee - The user who does it.
 *
 * @mcp
 */
export const createManualInspection = defineServiceFn({
  input: z.object({
    trackedEntityIds: z.array(z.string().min(1)).min(1),
    inspectionDocumentId: z.string().nullish(),
    workCenterId: z.string().nullish(),
    assignee: z.string().nullish(),
    notes: z.string().trim().max(2000).nullish()
  }),
  permission: Permissions.Quality.Inspections.Create,

  async run(ctx, input) {
    const created = await engine.createManualInspection(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (created.error) {
      return new RuleError({
        message: created.error.message,
        cause: created.error
      });
    }
    return { id: created.data.id, inspectionId: created.data.inspectionId };
  }
});

/**
 * Delete a manual inspection that recorded nothing.
 *
 * @remarks
 * Refused once the inspection has a sample verdict, a reading, a gauge, a
 * disposition or a linked issue: cancel it instead. Its tracked entities
 * return to the status they had before the inspection.
 *
 * @mcp destructive
 */
export const deleteManualInspection = defineServiceFn({
  input: z.object({ inspectionId: z.string().min(1) }),
  permission: Permissions.Quality.Inspections.Full,

  async run(ctx, { inspectionId }) {
    const deleted = await engine.deleteManualInspection(ctx.asSystem.pg, {
      inspectionId,
      companyId: ctx.company.id
    });
    if (deleted.error) {
      return new RuleError({
        message: deleted.error.message,
        cause: deleted.error
      });
    }
    return { id: deleted.data.id };
  }
});

/**
 * Cancel an open manual inspection.
 *
 * @remarks
 * The inspection becomes Cancelled: it leaves the shop floor queue with no
 * verdict, and what it recorded stays as history. Its held tracked entities
 * return to the status they had before the inspection. Receipt and Job
 * Operation lots cannot be cancelled.
 *
 * @mcp
 */
export const cancelManualInspection = defineServiceFn({
  input: z.object({ inspectionId: z.string().min(1) }),
  permission: Permissions.Quality.Inspections.Edit,

  async run(ctx, { inspectionId }) {
    const cancelled = await engine.cancelManualInspection(ctx.asSystem.pg, {
      inspectionId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (cancelled.error) {
      return new RuleError({
        message: cancelled.error.message,
        cause: cancelled.error
      });
    }
    return { id: cancelled.data.id };
  }
});

/**
 * Reject a receipt or manual inspection lot, and open an issue for it.
 *
 * @remarks
 * Every tracked entity of the lot becomes Rejected and the lot Failed (ISO
 * 9001:2015 §8.7). Only a Receipt or Manual lot: a Job Operation lot is
 * rejected from the shop floor. A non-tracked Inventory lot's value is written off through
 * `post-nonconformance` in the decision's transaction; when the write-off
 * fails the lot is not rejected. With `createNcr` false that is all
 * (`issueId` null). Otherwise an issue opens, of `nonConformanceTypeId`, else a
 * supplier or receiving issue type, else the first, at the receipt line's location, else the caller's default
 * location: its item's disposition row takes the lot quantity and Scrap, the
 * lot's entities and receipt line are linked to it, and its tasks are
 * created. The failed features, with their measured values against spec, and
 * the `reason` go in its description. A failure after the issue was inserted
 * deletes it again; the lot stays rejected. A repeated Reject on a Failed lot
 * posts nothing new and keeps the lot's NCR; it can still open a missing one.
 * When a scrap approval rule applies to the estimated value of the write-off
 * (the lot's quantity at the item's cost), only a user who can approve at
 * that tier rejects the lot, and an API key is refused; the approval is
 * recorded with the write-off. The shop floor asks an approver's PIN first.
 *
 * @param reason - Why the lot is rejected. Required when no characteristic
 * reached its rejection number and no sample failed (a suspected counterfeit,
 * the wrong part, transit damage); stored as the lot's notes.
 * @param requireOpen - Refuse a lot that is already dispositioned. Left off,
 * rejecting a rejected lot again retries its write-off.
 *
 * @mcp
 */
export const rejectInspection = defineServiceFn({
  // Shared with the `reject-inspection` posting MES sends.
  input: rejectInspectionInput,
  permission: rejectInspectionPermission,

  async run(ctx, { id, nonConformanceTypeId, createNcr, reason, requireOpen }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // An untracked lot's write-off meets the scrap approval rules before the
    // lot is decided: a refusal leaves it open. The shop floor, which posts
    // as the system, asked an approver's PIN already.
    const estimate = await Result.tryPromise({
      try: () =>
        engine.rejectWriteOffEstimate(ctx.asSystem.pg, { id, companyId }),
      catch: (cause) =>
        new InternalError({
          message: "Could not check whether this scrap needs approval",
          cause
        })
    });
    if (estimate.isErr()) return estimate.error;
    const approval = estimate.value
      ? await approveErpStockScraps(ctx, [
          {
            itemId: estimate.value.itemId,
            quantity: estimate.value.quantity,
            notes: `${estimate.value.readableId} rejected`
          }
        ])
      : { scrapRequests: [] };
    if (isServiceError(approval)) return approval;
    const scrapRequestIds = approval.scrapRequests.map(
      (request) => request.scrapRequestId
    );

    // A failure once this is set is the commit's own: it may have written.
    let decidedInTransaction = false;
    const rejected = await ctx.transaction(async (tx) => {
      const decided = await engine.dispositionInspection(tx.asSystem.pg, {
        id,
        decision: "Reject",
        reason: reason || undefined,
        companyId,
        dispositionedBy: userId,
        // A Job Operation lot's reject carries its production outcome, which
        // only the shop floor posts.
        requireSource: ["Receipt", "Manual"],
        requireOpen
      });
      if (decided.error) {
        return new RuleError({
          message: decided.error.message || "Failed to reject lot",
          cause: decided.error
        });
      }

      const writeOff = decided.data?.writeOff;
      if (writeOff) {
        const posted = await run(tx, "post-nonconformance", () =>
          service.postNonconformance(tx, {
            documentType: "Inbound Inspection",
            documentId: id,
            description: "Inbound inspection lot rejected",
            movements: writeOff.stripes.map((stripe) => ({
              itemId: writeOff.itemId,
              locationId: writeOff.locationId,
              storageUnitId: writeOff.storageUnitId,
              trackedEntityId: null,
              projectId: stripe.projectId,
              quantity: stripe.quantity
            }))
          })
        );
        if (isServiceError(posted)) {
          return refusal(posted.category, {
            message: `The lot was not rejected: its inventory write-off could not post. ${posted.message}`,
            cause: posted
          });
        }
      }
      decidedInTransaction = true;
      return decided.data;
    });
    // A refused decision, or a throw in the body, rolled back.
    await settleErpScrapApprovals(
      ctx,
      scrapRequestIds,
      rejected.isErr()
        ? decidedInTransaction
          ? { error: rejected.error.cause }
          : "refused"
        : rejected.value?.writeOff
          ? "written"
          : "refused"
    );
    if (rejected.isErr()) return rejected.error;

    if (!createNcr) return { id, issueId: null };

    const existingNcr = () =>
      service.getInspectionNcrLink(ctx.asSystem.pg, companyId, id);
    const linked = await existingNcr();
    if (linked) return { id, issueId: linked.nonConformanceId };

    const opened = await service.openInspectionNcr(ctx, {
      id,
      nonConformanceTypeId,
      reason,
      title: "Rejected lot",
      outcome: "Lot rejected",
      quantity: null,
      trackedEntityIds: null
    });
    if (isServiceError(opened)) {
      const raced = opened.category === "conflict" && (await existingNcr());
      if (raced) return { id, issueId: raced.nonConformanceId };
      return opened;
    }
    return { id, issueId: opened.issueId, ncrOpened: true };
  }
});
/**
 * Close a receipt inspection lot as Partial: part of it passed, part failed.
 *
 * @remarks
 * Only a Receipt lot. For an untracked (Inventory) part, `acceptedQuantity`
 * is required (more than 0, less than the lot size) and so is an NCR: the rest
 * of the lot stays held, in the location's rejected storage unit when one is
 * set, until that NCR closes. For a serial part every unit that did not fail
 * is accepted, as on Accept, and the failed units move to the rejected
 * storage unit. A batch or non-inventory lot is accepted or rejected as a
 * whole. An NCR opens for the failed part when one is required or `createNcr`
 * is true, and its prerequisites are checked before the lot closes. The
 * accepted part can then be put away. A Partial lot refuses a second decision;
 * a Partial lot whose NCR failed to open gets the NCR when it is marked
 * partial again, and nothing else changes, unless its receipt was voided.
 *
 * @mcp
 */
export const partialInspection = defineServiceFn({
  input: z.object({
    id: z.string(),
    acceptedQuantity: z.number().min(0).nullish(),
    nonConformanceTypeId: z.string().nullish(),
    createNcr: z.boolean().default(true),
    reason: z.string().trim().max(2000).nullish()
  }),
  permission: Permissions.Quality.Inspections.Edit,

  async run(
    ctx,
    { id, acceptedQuantity, nonConformanceTypeId, createNcr, reason }
  ) {
    const companyId = ctx.company.id;

    // Check the NCR can open BEFORE the lot closes: an untracked remainder is
    // released only by its NCR, so without one it would stay held for good.
    const lot = await ctx.asSystem.supabase
      .from("inspection")
      .select(
        "lotSize, status, sourceDocument, sourceDocumentId, acceptedQuantity, item(itemTrackingType), nonConformanceInspection(id)"
      )
      .eq("id", id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (lot.error) {
      return new InternalError({
        message: "Failed to read the inspection",
        cause: lot.error
      });
    }
    if (!lot.data) {
      return new NotFoundError({ message: "Inspection not found" });
    }
    const trackingType = lot.data.item?.itemTrackingType;
    const untracked = trackingType === "Inventory";
    const tracked = trackingType === "Serial" || trackingType === "Batch";
    const lotSize = Number(lot.data.lotSize);
    const partialWithoutNcr =
      lot.data.sourceDocument === "Receipt" &&
      lot.data.status === "Partial" &&
      (lot.data.nonConformanceInspection ?? []).length === 0;

    let ncrMissing =
      partialWithoutNcr &&
      untracked &&
      lot.data.acceptedQuantity !== null &&
      lotSize - Number(lot.data.acceptedQuantity) > EPSILON;
    if (partialWithoutNcr && tracked && createNcr) {
      const failed = await ctx.asSystem.supabase
        .from("inspectionSample")
        .select("id")
        .eq("inspectionId", id)
        .eq("companyId", companyId)
        .eq("status", "Failed")
        .not("trackedEntityId", "is", null)
        .limit(1);
      if (failed.error) {
        return new InternalError({
          message: "Failed to read the lot's failed units",
          cause: failed.error
        });
      }
      ncrMissing = (failed.data ?? []).length > 0;
    }
    if (ncrMissing) {
      const receipt = await ctx.asSystem.supabase
        .from("receipt")
        .select("status")
        .eq("id", lot.data.sourceDocumentId ?? "")
        .eq("companyId", companyId)
        .maybeSingle();
      if (receipt.error) {
        return new InternalError({
          message: "Failed to read the lot's receipt",
          cause: receipt.error
        });
      }
      if (receipt.data?.status === "Voided") {
        return new RuleError({ message: "This lot's receipt was voided." });
      }
    }

    const lotIsOpen =
      lot.data.status === "Pending" || lot.data.status === "In Progress";
    if (
      (untracked &&
        (ncrMissing ||
          (acceptedQuantity !== null &&
            acceptedQuantity !== undefined &&
            acceptedQuantity < lotSize))) ||
      (tracked && createNcr && (ncrMissing || lotIsOpen))
    ) {
      const missing = await service.inspectionNcrPrerequisite(ctx, {
        id,
        nonConformanceTypeId
      });
      if (missing) return new RuleError({ message: missing });
    }

    let rejectedQuantity: number | null;
    if (ncrMissing) {
      rejectedQuantity = untracked
        ? round(lotSize - Number(lot.data.acceptedQuantity))
        : null;
    } else {
      const partial = await engine.dispositionInspection(ctx.asSystem.pg, {
        id,
        decision: "Partial",
        reason: reason || undefined,
        acceptedQuantity: acceptedQuantity ?? undefined,
        companyId,
        dispositionedBy: ctx.auditUserId,
        requireSource: "Receipt"
      });
      if (partial.error || !partial.data) {
        if (lotIsOpen) {
          const now = await ctx.asSystem.pg
            .selectFrom("inspection")
            .select("status")
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .executeTakeFirst();
          if (now?.status === "Partial") {
            const link = await service.getInspectionNcrLink(
              ctx.asSystem.pg,
              companyId,
              id
            );
            return { id, issueId: link?.nonConformanceId ?? null };
          }
        }
        return new RuleError({
          message: partial.error?.message ?? "Failed to mark the lot partial",
          cause: partial.error
        });
      }
      rejectedQuantity = partial.data.rejectedQuantity;
    }

    // A tracked lot gets an NCR only when asked, for its failed units.
    const ncrRequired = rejectedQuantity !== null && rejectedQuantity > 0;
    if (!ncrRequired && !createNcr) return { id, issueId: null };

    let trackedEntityIds: string[] | null = null;
    let quantity = rejectedQuantity;
    if (rejectedQuantity === null) {
      const failed = await ctx.asSystem.supabase
        .from("inspectionSample")
        .select("trackedEntityId, trackedEntity(quantity)")
        .eq("inspectionId", id)
        .eq("companyId", companyId)
        .eq("status", "Failed")
        .not("trackedEntityId", "is", null);
      if (failed.error) {
        return new InternalError({
          message: "Lot marked partial, but failed to read its failed units",
          cause: failed.error
        });
      }
      const failedRows = failed.data ?? [];
      trackedEntityIds = failedRows
        .map((row) => row.trackedEntityId)
        .filter((entityId): entityId is string => !!entityId);
      if (trackedEntityIds.length === 0) return { id, issueId: null };
      quantity = failedRows.reduce(
        (sum, row) => sum + Number(row.trackedEntity?.quantity ?? 1),
        0
      );
    }

    const opened = await service.openInspectionNcr(ctx, {
      id,
      nonConformanceTypeId,
      reason,
      title: "Partly rejected lot",
      outcome: "Lot marked partial",
      quantity,
      trackedEntityIds
    });
    if (isServiceError(opened)) {
      if (opened.category === "conflict") {
        const link = await service.getInspectionNcrLink(
          ctx.asSystem.pg,
          companyId,
          id
        );
        if (link) return { id, issueId: link.nonConformanceId };
      }
      return ncrMissing
        ? opened
        : refusal(opened.category, {
            message:
              "Lot marked partial, but its NCR did not open. Use Open NCR.",
            cause: opened
          });
    }
    return { id, issueId: opened.issueId, ncrOpened: true };
  }
});

/**
 * Accept a receipt or manual inspection lot: its tracked entities become
 * Available and the lot Passed. A Job Operation lot is accepted from the shop
 * floor, with its production outcome.
 */
export const acceptInspection = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Quality.Inspections.Edit,

  async run(ctx, { id }) {
    const accepted = await engine.dispositionInspection(ctx.asSystem.pg, {
      id,
      decision: "Accept",
      companyId: ctx.company.id,
      dispositionedBy: ctx.auditUserId,
      requireSource: ["Receipt", "Manual"]
    });
    if (accepted.error) {
      return new RuleError({
        message: accepted.error.message,
        cause: accepted.error
      });
    }
    return { id: accepted.data.id };
  }
});

/** Record a sample of an open lot, with its verdict or as Pending. */
export const recordInspectionSample = defineServiceFn({
  input: inspectionSampleValidator,
  permission: Permissions.Quality.Inspections.Edit,

  async run(ctx, input) {
    const saved = await engine.upsertInspectionSample(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      inspectedBy: ctx.auditUserId
    });
    if (saved.error) {
      return new RuleError({
        message: saved.error.message,
        cause: saved.error
      });
    }
    return saved.data;
  }
});

/** Record one reading of a feature on a sample of an open lot. */
export const recordInspectionMeasurement = defineServiceFn({
  input: inspectionMeasurementValidator,
  permission: Permissions.Quality.Inspections.Edit,

  async run(ctx, input) {
    const saved = await engine.upsertInspectionMeasurement(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (saved.error) {
      return new RuleError({
        message: saved.error.message,
        cause: saved.error
      });
    }
    return saved.data;
  }
});

/** Record the gauge used for one feature of a lot; no `gaugeId` clears it. */
export const setInspectionGauge = defineServiceFn({
  input: inspectionGaugeValidator,
  permission: Permissions.Quality.Inspections.Edit,

  async run(ctx, { inspectionId, inspectionFeatureId, gaugeId }) {
    const saved = await engine.recordInspectionGauge(ctx.asSystem.pg, {
      inspectionId,
      inspectionFeatureId,
      gaugeId: gaugeId || null,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (saved.error) {
      return new RuleError({
        message: saved.error.message,
        cause: saved.error
      });
    }
    return saved.data;
  }
});

/**
 * Swap the inspection plan an open lot follows, while it has no readings; no
 * plan returns it to manual Pass/Fail.
 */
export const setInspectionDocument = defineServiceFn({
  input: z.object({
    inspectionId: z.string().min(1),
    inspectionDocumentId: z.string().nullish()
  }),
  permission: Permissions.Quality.Inspections.Edit,

  async run(ctx, { inspectionId, inspectionDocumentId }) {
    const changed = await engine.changeInspectionDocument(ctx.asSystem.pg, {
      inspectionId,
      inspectionDocumentId: inspectionDocumentId ?? null,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (changed.error) {
      return new RuleError({
        message: changed.error.message,
        cause: changed.error
      });
    }
    return changed.data;
  }
});

// --- Inspection documents ---------------------------------------------------------

const emptyInspectionSave = { create: [], update: [], delete: [] };
/**
 * Save an inspection plan's characteristics and balloons in one transaction.
 *
 * @remarks
 * `features` and `balloons` are create / update / delete sets. `balloons` may
 * be the legacy shape (balloons carrying their characteristic), which needs
 * `anchors` and is translated into features and balloon geometry; `anchors`
 * alone is translated the same way. Persisted balloon ids sent where a
 * characteristic id belongs are mapped to their characteristic. The default
 * sampling rule (`samplingDefault`) is saved first: a failure after the
 * features were created would leave the editor holding temporary ids, and
 * its retry would create them twice. `parameters`, when sent, is the plan's
 * whole parameter list in order: rows not in it are deleted. Returns the
 * saved rows and the maps from temporary to persisted ids.
 *
 * @mcp
 */
export const saveInspectionDocument = defineServiceFn({
  input: z.object({
    inspectionDocumentId: z.string(),
    pdfUrl: z.string().optional(),
    pageCount: z.number().optional(),
    defaultPageWidth: z.number().optional(),
    defaultPageHeight: z.number().optional(),
    features: inspectionSaveFeaturesPayloadValidator.optional(),
    balloons: z
      .union([
        inspectionSaveBalloonsGeometryPayloadValidator,
        inspectionSaveBalloonsPayloadValidator
      ])
      .optional(),
    anchors: inspectionSaveAnchorsPayloadValidator.optional(),
    samplingDefault: inspectionDocumentSamplingValidator.optional(),
    parameters: inspectionDocumentParametersValidator.optional()
  }),
  permission: Permissions.Quality.InspectionPlans.Edit,

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const id = input.inspectionDocumentId;

    // The drawing is read back through the private bucket, so it must be a
    // file in this company's folder (the editor sends its preview URL).
    const drawingPath = input.pdfUrl?.replace(
      /^\/file\/preview\/private\//,
      ""
    );
    if (
      drawingPath &&
      (!drawingPath.startsWith(`${companyId}/`) ||
        isUnsafeStoragePath(drawingPath))
    ) {
      return new ValidationError({
        message: "The drawing must be a file in this company's storage"
      });
    }

    let features: InspectionSaveFeaturesPayload =
      input.features ?? emptyInspectionSave;
    let balloons: InspectionSaveBalloonsGeometryPayload = emptyInspectionSave;
    const geometry = input.balloons
      ? inspectionSaveBalloonsGeometryPayloadValidator.safeParse(input.balloons)
      : null;
    if (geometry?.success) {
      balloons = geometry.data;
    } else if (input.balloons || input.anchors) {
      if (input.balloons && !input.anchors) {
        return new ValidationError({
          message: "Legacy balloons payload requires anchors"
        });
      }
      const translated = service.translateLegacyInspectionSavePayload(
        input.anchors!,
        input.balloons
          ? inspectionSaveBalloonsPayloadValidator.parse(input.balloons)
          : emptyInspectionSave
      );
      features = service.mergeInspectionFeaturesPayload(
        features,
        translated.features
      );
      balloons = service.mergeInspectionBalloonsPayload(
        balloons,
        translated.balloons
      );
    }

    // Checked once the input is known to be valid. The sampling and parameter
    // writes refuse a locked version themselves, and the RPC refuses one under
    // the plan's row lock; this read refuses it before anything is written.
    const locked = await service.inspectionDocumentLockRefusal(ctx, id);
    if (locked) return locked;

    features = await service.resolveInspectionFeaturePayloadIds(
      client,
      id,
      companyId,
      features
    );

    if (input.samplingDefault) {
      const sampling = await service.updateInspectionDocumentSampling(client, {
        ...input.samplingDefault,
        inspectionDocumentId: id,
        companyId,
        userId: ctx.auditUserId
      });
      if (sampling.error?.code === NOT_APPLIED_CODE) {
        return service.inspectionDocumentWriteRefusal(ctx, id);
      }
      if (sampling.error) {
        return new InternalError({
          message: "Failed to save default sampling",
          cause: sampling.error
        });
      }
    }

    // The whole list, so the editor's retry after a later failure writes it
    // again unchanged.
    let parameters: Awaited<
      ReturnType<typeof service.replaceInspectionDocumentParameters>
    > | null = null;
    if (input.parameters) {
      const submitted = input.parameters;
      const replaced = await Result.tryPromise({
        try: () =>
          service.replaceInspectionDocumentParameters(ctx.asSystem.pg, {
            inspectionDocumentId: id,
            companyId,
            userId: ctx.auditUserId,
            parameters: submitted
          }),
        catch: (cause) =>
          new InternalError({ message: "Failed to save parameters", cause })
      });
      if (replaced.isErr()) return replaced.error;
      parameters = replaced.value;
      if (!parameters) return service.inspectionDocumentWriteRefusal(ctx, id);
    }

    const saved = await service.saveInspectionDocumentAtomic(client, {
      inspectionDocumentId: id,
      companyId,
      userId: ctx.auditUserId,
      pdfUrl: input.pdfUrl,
      pageCount: input.pageCount,
      defaultPageWidth: input.defaultPageWidth,
      defaultPageHeight: input.defaultPageHeight,
      features,
      balloons
    });
    if (saved.error || !saved.data) {
      return new RuleError({
        message: service.rpcErrorMessage(
          saved.error,
          "Failed to save inspection plan"
        ),
        cause: saved.error
      });
    }
    return {
      ...(saved.data as {
        success: boolean;
        featureIdMap: Record<string, string>;
        balloonAnchorIdMap: Record<string, string>;
        features: Array<Record<string, unknown>>;
        anchors: Array<Record<string, unknown>>;
        balloons: Array<Record<string, unknown>>;
      }),
      parameters
    };
  }
});

/**
 * Set an inspection plan's name; an empty one clears it.
 *
 * @mcp
 */
export const setInspectionDocumentName = defineServiceFn({
  input: z.object({ id: z.string(), name: z.string().nullish() }),
  permission: Permissions.Quality.InspectionPlans.Edit,

  async run(ctx, { id, name }) {
    // Only a Draft version is editable.
    const updated = await ctx.asCaller.supabase
      .from("inspectionDocument")
      .update({
        name: name?.trim() || null,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .eq("status", "Draft")
      .select("id");
    if (updated.error) {
      return new InternalError({
        message: "Failed to update the inspection name",
        cause: updated.error
      });
    }
    if (updated.data.length === 0) {
      return service.inspectionDocumentWriteRefusal(ctx, id);
    }
    return { id };
  }
});

/**
 * Set an inspection plan's work instructions: the rich text the inspector
 * reads on every lot of the plan.
 *
 * @param workInstruction - Markdown or a Tiptap document; `{}` or an empty
 * string clears it.
 *
 * @mcp
 */
export const setInspectionDocumentWorkInstruction = defineServiceFn({
  input: z.object({ id: z.string(), workInstruction: optionalTiptapDoc }),
  permission: Permissions.Quality.InspectionPlans.Edit,

  async run(ctx, { id, workInstruction }) {
    // Only a Draft version is editable.
    const updated = await ctx.asCaller.supabase
      .from("inspectionDocument")
      .update({
        workInstruction: workInstruction ?? null,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .eq("status", "Draft")
      .select("id");
    if (updated.error) {
      return new InternalError({
        message: "Failed to update the work instructions",
        cause: updated.error
      });
    }
    if (updated.data.length === 0) {
      return service.inspectionDocumentWriteRefusal(ctx, id);
    }
    return { id };
  }
});

/**
 * Attach a CAD model to an inspection plan that has no drawing.
 *
 * @remarks
 * Stage the file first (`items_createModelUploadUrl`), then pass its
 * `modelId` and `path`. Records the model upload, which starts its
 * processing, and points the plan at it, so the editor and every lot show the
 * model where a PDF drawing would be. Refused when the plan already has a PDF
 * drawing or a model.
 *
 * @param modelId - The staged model's id (the file name without extension).
 * @param path - Where the model was staged in `temp-staging`.
 *
 * @mcp
 */
export const attachInspectionDocumentModel = defineServiceFn({
  input: z.object({
    id: z.string(),
    modelId: z.string().min(1),
    path: z.string().min(1),
    name: z.string().min(1),
    size: z.number().nonnegative()
  }),
  permission: Permissions.Quality.InspectionPlans.Edit,

  async run(ctx, { id, modelId, path, name, size }) {
    // The path comes from the caller: it must be the one minted for this
    // model, inside this tenant's storage prefix.
    if (!isModelUploadPath(ctx.company.id, modelId, path)) {
      return new RuleError({
        message: "Failed to record the model",
        cause: {
          message: "Invalid model path"
        }
      });
    }

    // A quality user need not hold parts permissions, and the model belongs to
    // the plan, not to a part: it is recorded as the system, linked to nothing,
    // in the transaction that claims the plan.
    const attaching = await Result.tryPromise({
      try: () =>
        service.attachModelToInspectionDocument(ctx.asSystem.pg, {
          id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          modelId,
          path,
          name,
          size
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to attach the model", cause })
    });
    if (attaching.isErr()) return attaching.error;
    const attached = attaching.value;
    if (!attached.ok) {
      switch (attached.reason) {
        case "notFound":
          return new NotFoundError({
            message: "The inspection plan could not be found"
          });
        case "locked":
          return new RuleError({
            message: `This inspection plan version is ${attached.status}. Make a new version to change it.`
          });
        case "hasDrawing":
          return new RuleError({
            message: "This inspection plan already has a drawing or a model"
          });
      }
    }
    return { id, modelUploadId: modelId };
  }
});

// --- Quality documents --------------------------------------------------------

/**
 * Set one field on one or more quality documents.
 *
 * @remarks
 * `name` and `content` are written as given; `tags` takes the full list.
 * `status` Active publishes a Draft or Archived document, unless an approval
 * rule applies: then each one opens an approval request (its approvers are
 * notified) and waits in Draft — an Archived one moves back to Draft — until
 * it is approved. `status` Archived or Draft withdraws a pending request
 * first; sending one back to Draft is a withdrawal only its requester or an
 * approver may make.
 *
 * @mcp
 */
export const updateQualityDocumentField = defineServiceFn({
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum(["name", "content", "status", "tags"]),
    value: z.union([z.string(), z.array(z.string())]).nullish()
  }),
  permission: Permissions.Quality.QualityDocuments.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const audit = {
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    };
    const written = (result: { error: unknown }) =>
      result.error
        ? new InternalError({
            message: "Failed to update the document",
            cause: result.error
          })
        : { ids };

    if (field === "tags") {
      const tags = value == null ? [] : Array.isArray(value) ? value : [value];
      return written(
        await client
          .from("qualityDocument")
          .update({ tags, ...audit })
          .in("id", ids)
          .eq("companyId", companyId)
      );
    }

    if (typeof value !== "string") {
      return new ValidationError({ message: "Invalid form data" });
    }

    if (field === "name" || field === "content") {
      return written(
        await client
          .from("qualityDocument")
          .update({
            ...(field === "name" ? { name: value } : { content: value }),
            ...audit
          })
          .in("id", ids)
          .eq("companyId", companyId)
      );
    }

    const status = value as (typeof qualityDocumentStatus.states)[number];
    if (!qualityDocumentStatus.states.includes(status)) {
      return new ValidationError({ message: "Invalid status" });
    }
    // These documents drive service-role approval writes below — this
    // company's documents only.
    const documents = await client
      .from("qualityDocument")
      .select("id, status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (documents.error) {
      return new InternalError({
        message: "Failed to load the documents",
        cause: documents.error
      });
    }

    if (status === "Active") {
      return service.activateQualityDocuments(ctx, ids, documents.data);
    }

    if (documents.data.length > 0) {
      const cancelled = await cancelPendingApprovals(ctx.asSystem.supabase, {
        documentType: "qualityDocument",
        documentIds: documents.data.map((doc) => doc.id),
        companyId,
        userId: ctx.auditUserId,
        onlyRequesterOrApprover: status === "Draft"
      });
      if (cancelled.error) {
        return new RuleError({
          message: cancelled.error.message,
          cause: cancelled.error
        });
      }
    }
    return written(
      await client
        .from("qualityDocument")
        .update({ status, ...audit })
        .in("id", ids)
        .eq("companyId", companyId)
        .in("status", qualityDocumentStatus.from(status))
    );
  }
});
/**
 * Approve or reject a quality document's pending approval request.
 *
 * @remarks
 * Only an approver under the document's rule may decide. Approving makes the
 * document Active; rejecting leaves it in Draft. The requester is notified
 * when someone else decided.
 *
 * @mcp
 */
export const decideQualityDocumentApproval = defineServiceFn({
  input: approvalDecisionValidator.extend({ qualityDocumentId: z.string() }),
  permission: Permissions.Quality.QualityDocuments.Edit,

  async run(ctx, { qualityDocumentId, approvalRequestId, decision, notes }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const owned = await refuseUnlessOwned(ctx, "qualityDocument", {
      id: qualityDocumentId
    });
    if (owned) return owned;

    const result = await decideApprovalRequest(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        documentType: "qualityDocument",
        documentId: qualityDocumentId,
        companyId,
        userId,
        approvalRequestId,
        decision,
        notes
      }
    );
    if (result.error) {
      return refusal(
        result.error.code === "not-found"
          ? "notFound"
          : result.error.code === "forbidden"
            ? "forbidden"
            : "internal",
        { message: result.error.message }
      );
    }

    if (result.requestedBy !== userId) {
      const notified = await Result.tryPromise({
        try: () =>
          trigger("notify", {
            event:
              decision === "Approved"
                ? NotificationEvent.ApprovalApproved
                : NotificationEvent.ApprovalRejected,
            companyId,
            documentId: qualityDocumentId,
            documentType: "qualityDocument",
            recipient: { type: "user", userId: result.requestedBy },
            from: userId
          }),
        catch: (error) => error
      });
      if (notified.isErr()) {
        logger.error("Failed to trigger approval decision notification", {
          companyId,
          documentId: qualityDocumentId,
          error: notified.error
        });
      }
    }
    return { qualityDocumentId, decision };
  }
});
/**
 * Load Carbon's template quality documents (the QMS procedures) into a
 * company that has none, with the company's name filled in.
 *
 * @remarks
 * Refused once the company has any quality document.
 *
 * @mcp
 */
export const seedQualityDocuments = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Quality.QualityDocuments.Create,

  async run(ctx) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const [current, company] = await Promise.all([
      client.from("qualityDocument").select("id").eq("companyId", companyId),
      client.from("company").select("name").eq("id", companyId).single()
    ]);
    if (current.error) {
      return new InternalError({
        message: current.error.message,
        cause: current.error
      });
    }
    if (current.data.length > 0) {
      return new RuleError({ message: "Documents already exist" });
    }
    if (company.error || !company.data) {
      return new NotFoundError({ message: "Company not found" });
    }

    // Loaded here, not at import: the templates are a large literal that
    // only this operation reads.
    const { default: documents } =
      await import("./quality-document-templates.json");
    const inserted = await client.from("qualityDocument").insert(
      documents.map((document) => ({
        ...document,
        content: service.interpolateTemplate(document.content, {
          company: company.data
        }) as typeof document.content,
        companyId,
        createdBy: ctx.auditUserId
      }))
    );
    if (inserted.error) {
      return new InternalError({
        message: inserted.error.message,
        cause: inserted.error
      });
    }
    return { count: documents.length };
  }
});

// --- Issue workflows ----------------------------------------------------------

/**
 * Rename one or more issue workflows.
 *
 * @remarks
 * Gated on production update, as the route was (nothing in the app posts
 * here). Not published.
 */
export const updateIssueWorkflowField = defineServiceFn({
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum(["name"]),
    value: z.string()
  }),
  permission: Permissions.Quality.IssueWorkflows.Edit,

  async run(ctx, { ids, field, value }) {
    const { error } = await ctx.asCaller.supabase
      .from("nonConformanceWorkflow")
      .update({
        [field]: value,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (error) {
      return new InternalError({
        message: "Failed to update the workflow",
        cause: error
      });
    }
    return { ids };
  }
});

// --- Risks ----------------------------------------------------------------------

const riskInput = riskRegisterValidator
  .omit({ id: true, notes: true, severity: true, likelihood: true })
  .extend({
    notes: optionalTiptapDoc,
    // The form's ratings; the table checks the same range.
    severity: z.number().int().min(1).max(5),
    likelihood: z.number().int().min(1).max(5)
  });
/**
 * Record a risk or an opportunity.
 *
 * @remarks
 * As the New Risk form does. Any employee of the company may (the register's
 * row-level security); an API key needs Create on quality.risks. It is assigned to
 * `assignee`, which must be an active employee of the company, or to the
 * caller; a named assignee is notified. The item and the record `sourceId`
 * names must be the company's. Returns the new risk's id.
 *
 * @param notes - The notes: Markdown, or a Tiptap document.
 * @param severity - 1 (lowest) to 5.
 * @param likelihood - 1 (lowest) to 5.
 * @param sourceId - The record the risk is about, of the kind `source` names (an item, job, customer, supplier, work center or quote line); none for General.
 * @param itemId - The item, when `source` is Item or Job.
 *
 * @mcp
 */
export const createRisk = defineServiceFn({
  input: riskInput,
  // Any employee may record a risk, so the gate is company membership.
  permission: "employee",

  async run(ctx, input) {
    const refusedKey = refuseKeyWithout(ctx, Permissions.Quality.Risks.Create);
    if (refusedKey) return refusedKey;
    // The form picks from the company's employees; the column takes any user.
    if (
      input.assignee &&
      !(await isActiveCompanyEmployee(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.assignee
      ))
    ) {
      return new RuleError({ message: "Choose an employee of this company" });
    }
    const referenceRefused = await service.riskReferenceRefusal(ctx, input);
    if (referenceRefused) return referenceRefused;
    const result = await service.upsertRisk(ctx.asCaller.supabase, {
      ...input,
      notes: input.notes ?? {},
      assignee: input.assignee ?? ctx.auditUserId,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to create risk",
        cause: result.error
      });
    }
    if (input.assignee) {
      await service.notifyRiskAssignee(ctx, result.data.id, input.assignee);
    }
    return { id: result.data.id };
  }
});

/**
 * Change a risk or an opportunity.
 *
 * @remarks
 * As the risk's edit form does. A new assignee must be an active employee of
 * the company, and is notified; an unchanged assignee is kept as it is. A
 * changed item or source record must be the company's. Notes left out keep
 * their value.
 *
 * @param notes - The notes: Markdown, or a Tiptap document.
 *
 * @mcp
 */
export const updateRisk = defineServiceFn({
  input: riskInput.extend({ id: z.string() }),
  permission: Permissions.Quality.Risks.Edit,

  async run(ctx, { id, assignee, notes, ...input }) {
    const client = ctx.asCaller.supabase;
    const previous = unwrap(ctx, await service.getRisk(client, id));
    if (isServiceError(previous)) return previous;
    if (!previous)
      return new NotFoundError({ message: "The risk could not be found" });
    const posted = assignee || null;
    const assigneeChanged = posted !== (previous.assignee ?? null);
    const newAssignee = assigneeChanged ? posted : null;
    // The form posts the saved assignee on every edit, so only a change is
    // checked and written: a risk whose assignee has left still saves, and
    // the save never puts back an assignee another save changed since the read.
    if (
      newAssignee &&
      !(await isActiveCompanyEmployee(client, ctx.company.id, newAssignee))
    ) {
      return new RuleError({ message: "Choose an employee of this company" });
    }
    // Only a changed reference is checked, as the assignee is.
    const sourceChanged =
      input.source !== previous.source ||
      (input.sourceId ?? null) !== previous.sourceId;
    const referenceRefused = await service.riskReferenceRefusal(ctx, {
      itemId:
        (input.itemId ?? null) !== previous.itemId ? input.itemId : undefined,
      source: input.source,
      sourceId: sourceChanged ? input.sourceId : undefined
    });
    if (referenceRefused) return referenceRefused;
    const result = await service.upsertRisk(client, {
      ...input,
      // A key left out is not written; `sanitize` would write undefined as
      // null.
      ...(notes !== undefined ? { notes } : {}),
      ...(assigneeChanged ? { assignee: posted } : {}),
      id,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to update risk",
        cause: result.error
      });
    }
    if (newAssignee) {
      await service.notifyRiskAssignee(ctx, id, newAssignee);
    }
    return { id };
  }
});

// --- Supplier corrective action (SCAR) share link -----------------------------------
/**
 * The supplier sets the status of one of their SCAR action tasks, from the
 * share link.
 */
export const setScarTaskStatus = defineServiceFn({
  input: z.object({
    externalLinkId: z.string(),
    taskId: z.string(),
    status: z.enum(nonConformanceTaskStatus)
  }),
  permission: "system",

  async run(ctx, { externalLinkId, taskId, status }) {
    const task = await service.scarTask(ctx, { externalLinkId, taskId });
    if (typeof task !== "string") return task;
    const update = await service.updateIssueTaskStatus(ctx.asSystem.supabase, {
      id: taskId,
      status,
      type: "action"
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update task status",
        cause: update.error
      });
    }
    return { taskId, status };
  }
});

/**
 * The supplier writes the notes of one of their SCAR action tasks, from the
 * share link.
 */
export const updateScarTaskNotes = defineServiceFn({
  input: z.object({
    externalLinkId: z.string(),
    taskId: z.string(),
    notes: z.record(z.string(), z.unknown())
  }),
  permission: "system",

  async run(ctx, { externalLinkId, taskId, notes }) {
    const task = await service.scarTask(ctx, { externalLinkId, taskId });
    if (typeof task !== "string") return task;
    const update = await service.updateIssueTaskContent(ctx.asSystem.supabase, {
      id: taskId,
      content: notes,
      type: "action"
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update content",
        cause: update.error
      });
    }
    return { taskId };
  }
});
/**
 * Set a gauge's status to Active.
 *
 * @remarks
 * Fails when no gauge has `gaugeId`.
 *
 * @mcp
 */
export const activateGauge = defineServiceFn({
  input: z.looseObject({ gaugeId: z.string() }),
  // The route gated on delete; the write runs under the update policy.
  permission: Permissions.Quality.Gauges.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.activateGauge(ctx.asCaller.supabase, input.gaugeId)
    );
  }
});

/**
 * Set a gauge's status to Inactive.
 *
 * @remarks
 * Fails when no gauge has `gaugeId`.
 *
 * @mcp
 */
export const deactivateGauge = defineServiceFn({
  input: z.looseObject({ gaugeId: z.string() }),
  // The route gated on delete; the write runs under the update policy.
  permission: Permissions.Quality.Gauges.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deactivateGauge(ctx.asCaller.supabase, input.gaugeId)
    );
  }
});

/**
 * Delete a gauge.
 *
 * @remarks
 * Fails when no gauge has `gaugeId`.
 *
 * @mcp destructive
 */
export const deleteGauge = defineServiceFn({
  input: z.looseObject({ gaugeId: z.string() }),
  permission: Permissions.Quality.Gauges.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGauge(ctx.asCaller.supabase, input.gaugeId)
    );
  }
});

/**
 * Delete one calibration record of a gauge.
 *
 * @remarks
 * Fails when no record has that id.
 *
 * @mcp destructive
 */
export const deleteGaugeCalibrationRecord = defineServiceFn({
  input: z.looseObject({ gaugeCalibrationRecordId: z.string() }),
  permission: Permissions.Quality.Records.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGaugeCalibrationRecord(
        ctx.asCaller.supabase,
        input.gaugeCalibrationRecordId
      )
    );
  }
});

/**
 * Delete a gauge type.
 *
 * @remarks
 * Fails when no gauge type has that id.
 *
 * @mcp destructive
 */
export const deleteGaugeType = defineServiceFn({
  input: z.looseObject({ gaugeTypeId: z.string() }),
  permission: Permissions.Quality.GaugeTypes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGaugeType(ctx.asCaller.supabase, input.gaugeTypeId)
    );
  }
});

/**
 * Delete an issue that is not closed.
 *
 * @remarks
 * Refused for a Closed issue. The issue's links to tracked units are removed
 * with it. Serial units that an earlier close accepted but left on hold are
 * set Available again when no other issue or open inspection lot holds them.
 *
 * @mcp destructive
 */
export const deleteIssue = defineServiceFn({
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: Permissions.Quality.Issues.Full,
  async run(ctx, input) {
    return unwrap(ctx, await service.deleteIssue(ctx, input.nonConformanceId));
  }
});

/**
 * Remove one link between an issue and another record.
 *
 * @remarks
 * `type` is the kind of link (item, customer, supplier, job operation,
 * order, shipment, receipt or return line, tracked entity or inspection) and
 * `associationId` is the link's id. Refused for a Closed issue, and for a
 * supplier-return link whose quantity has already shipped: void the return
 * shipment first. Removing an item or tracked-entity link also releases
 * units that an earlier close accepted but left on hold, when nothing else
 * holds them.
 *
 * @mcp destructive
 */
export const deleteIssueAssociation = defineServiceFn({
  input: z.looseObject({
    type: z.enum(nonConformanceAssociationType),
    associationId: z.string()
  }),
  permission: Permissions.Quality.Issues.Full,
  async run(ctx, input) {
    const result = await service.deleteIssueAssociation(
      ctx,
      input.type,
      input.associationId
    );
    if (result.error) return new RuleError({ message: result.error.message });
    return result;
  }
});

/**
 * Delete an issue type.
 *
 * @remarks
 * Fails when no issue type has that id.
 *
 * @mcp destructive
 */
export const deleteIssueType = defineServiceFn({
  input: z.looseObject({ nonConformanceTypeId: z.string() }),
  permission: Permissions.Quality.IssueTypes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteIssueType(
        ctx.asCaller.supabase,
        input.nonConformanceTypeId
      )
    );
  }
});

/**
 * Deactivate an issue workflow.
 *
 * @remarks
 * Sets the workflow's `active` flag to false. The workflow is kept, but it
 * no longer appears in the issue workflow lists.
 *
 * @mcp destructive
 */
export const deleteIssueWorkflow = defineServiceFn({
  input: z.looseObject({ nonConformanceWorkflowId: z.string() }),
  permission: Permissions.Quality.IssueWorkflows.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteIssueWorkflow(
        ctx.asCaller.supabase,
        input.nonConformanceWorkflowId
      )
    );
  }
});

/**
 * Delete a required action.
 *
 * @remarks
 * Fails when no required action has that id.
 *
 * @mcp destructive
 */
export const deleteRequiredAction = defineServiceFn({
  input: z.looseObject({ requiredActionId: z.string() }),
  permission: Permissions.Quality.ActionTypes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRequiredAction(
        ctx.asCaller.supabase,
        input.requiredActionId
      )
    );
  }
});

/**
 * Delete a quality document.
 *
 * @remarks
 * Fails when no document has that id.
 *
 * @mcp destructive
 */
export const deleteQualityDocument = defineServiceFn({
  input: z.looseObject({ qualityDocumentId: z.string() }),
  permission: Permissions.Quality.QualityDocuments.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQualityDocument(
        ctx.asCaller.supabase,
        input.qualityDocumentId
      )
    );
  }
});

/**
 * Delete a risk or opportunity from the risk register.
 *
 * @remarks
 * Fails when no risk has that id.
 *
 * @mcp destructive
 */
export const deleteRisk = defineServiceFn({
  input: z.looseObject({ riskId: z.string() }),
  permission: Permissions.Quality.Risks.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRisk(ctx.asCaller.supabase, input.riskId)
    );
  }
});

/**
 * Return the supplier link with this external link id, with its issue.
 *
 * @param id - The external link id.
 *
 * @mcp read
 */
export const getIssueFromExternalLink = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueFromExternalLink(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Return one gauge with its status and calibration dates.
 *
 * @mcp read
 */
export const getGauge = defineServiceFn({
  input: z.looseObject({ gaugeId: z.string() }),
  permission: Permissions.Quality.Gauges.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGauge(ctx.asCaller.supabase, input.gaugeId)
    );
  }
});

/**
 * List gauges; search by gauge id or description.
 *
 * @mcp read
 */
export const getGauges = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.Gauges.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGauges(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every gauge as its id, gauge id (as `name`) and description, unpaged.
 *
 * @mcp read
 */
export const getGaugesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Quality.Gauges.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getGaugesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Return one calibration record of a gauge.
 *
 * @mcp read
 */
export const getGaugeCalibrationRecord = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Records.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGaugeCalibrationRecord(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the calibration records of all gauges; search by gauge id or description.
 *
 * @mcp read
 */
export const getGaugeCalibrationRecords = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.Records.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGaugeCalibrationRecords(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List one gauge's calibration records, newest first.
 *
 * @mcp read
 */
export const getGaugeCalibrationRecordsByGaugeId = defineServiceFn({
  input: z.looseObject({ gaugeId: z.string() }),
  permission: Permissions.Quality.Records.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGaugeCalibrationRecordsByGaugeId(
        ctx.asCaller.supabase,
        input.gaugeId
      )
    );
  }
});

/**
 * List every gauge type as its id and name, sorted by name.
 *
 * @mcp read
 */
export const getGaugeTypesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getGaugeTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Return one gauge type.
 *
 * @mcp read
 */
export const getGaugeType = defineServiceFn({
  input: z.looseObject({ gaugeTypeId: z.string() }),
  permission: Permissions.Quality.GaugeTypes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGaugeType(ctx.asCaller.supabase, input.gaugeTypeId)
    );
  }
});

/**
 * List gauge types; search by name.
 *
 * @mcp read
 */
export const getGaugeTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.GaugeTypes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGaugeTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return an issue's header, without its tasks or links.
 *
 * @mcp read
 */
export const getIssue = defineServiceFn({
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssue(ctx.asCaller.supabase, input.nonConformanceId)
    );
  }
});

/**
 * List issues; search by issue number or name.
 *
 * @mcp read
 */
export const getIssues = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIssues(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return one issue workflow with its template, priority, source, required actions and approvals.
 *
 * @mcp read
 */
export const getIssueWorkflow = defineServiceFn({
  input: z.looseObject({ nonConformanceWorkflowId: z.string() }),
  permission: Permissions.Quality.IssueWorkflows.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueWorkflow(
        ctx.asCaller.supabase,
        input.nonConformanceWorkflowId
      )
    );
  }
});

/**
 * List an issue's action tasks with their required action, processes, supplier and Linear and Jira links.
 *
 * @remarks
 * Narrowed to one supplier's tasks when `supplierId` is sent.
 *
 * @param id - The issue.
 *
 * @mcp read
 */
export const getIssueActionTasks = defineServiceFn({
  input: z.looseObject({ id: z.string(), supplierId: z.string().optional() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueActionTasks(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id,
        input.supplierId
      )
    );
  }
});

/**
 * List an issue's approval tasks, ordered by approval type.
 *
 * @param id - The issue.
 *
 * @mcp read
 */
export const getIssueApprovalTasks = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueApprovalTasks(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the items on an issue, oldest first.
 *
 * @param id - The issue.
 *
 * @mcp read
 */
export const getIssueItems = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueItems(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Return everything linked to an issue: items with their tracked units, job operations, order, shipment, receipt and return lines, tracked entities, customers, suppliers and inspections.
 *
 * @mcp read
 */
export const getIssueAssociations = defineServiceFn({
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return await service.getIssueAssociations(
      ctx.asCaller.supabase,
      input.nonConformanceId,
      ctx.company.id
    );
  }
});

/**
 * List the reviewers of an issue.
 *
 * @param id - The issue.
 *
 * @mcp read
 */
export const getIssueReviewers = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueReviewers(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the suppliers on an issue, each with its external link id.
 *
 * @param id - The issue.
 *
 * @mcp read
 */
export const getIssueSuppliers = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Issues.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueSuppliers(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Return one issue type.
 *
 * @mcp read
 */
export const getIssueType = defineServiceFn({
  input: z.looseObject({ nonConformanceTypeId: z.string() }),
  permission: Permissions.Quality.IssueTypes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueType(
        ctx.asCaller.supabase,
        input.nonConformanceTypeId
      )
    );
  }
});

/**
 * Find an issue type by name, ignoring case.
 *
 * @remarks
 * Returns nothing when no type matches. `excludeId` leaves one type out of
 * the match, for a rename check.
 *
 * @mcp read
 */
export const getIssueTypeByName = defineServiceFn({
  input: z.looseObject({ name: z.string(), excludeId: z.string().optional() }),
  permission: Permissions.Quality.IssueTypes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueTypeByName(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.name,
        input.excludeId
      )
    );
  }
});

/**
 * List issue types; search by name.
 *
 * @mcp read
 */
export const getIssueTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.IssueTypes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIssueTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the active issue workflows; search by name.
 *
 * @mcp read
 */
export const getIssueWorkflows = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.IssueWorkflows.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIssueWorkflows(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every active issue workflow, sorted by name.
 *
 * @mcp read
 */
export const getIssueWorkflowsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Quality.Issues.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getIssueWorkflowsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List every issue type as its id and name, sorted by name.
 *
 * @mcp read
 */
export const getIssueTypesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getIssueTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the actions of all issues; search by issue number or issue name.
 *
 * @mcp read
 */
export const getQualityActions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.Actions.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getQualityActions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return one quality document with its steps.
 *
 * @mcp read
 */
export const getQualityDocument = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.QualityDocuments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQualityDocument(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the other versions of a quality document, newest first.
 *
 * @remarks
 * Every document with the same `name` except the one at `version`.
 *
 * @mcp read
 */
export const getQualityDocumentVersions = defineServiceFn({
  input: z.looseObject({ name: z.string(), version: z.number() }),
  permission: Permissions.Quality.QualityDocuments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQualityDocumentVersions(
        ctx.asCaller.supabase,
        payload(ctx, input).build(),
        ctx.company.id
      )
    );
  }
});

/**
 * List quality documents; search by name.
 *
 * @mcp read
 */
export const getQualityDocuments = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Quality.QualityDocuments.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getQualityDocuments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the files stored for a quality record.
 *
 * @param id - The record whose files to list: the storage folder `quality/<id>` of the company.
 *
 * @mcp read
 */
export const getQualityFiles = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Records.View,
  async run(ctx, input) {
    return await service.getQualityFiles(
      ctx.asCaller.supabase,
      input.id,
      ctx.company.id
    );
  }
});

/**
 * List the active required actions as id and name, sorted by name.
 *
 * @mcp read
 */
export const getRequiredActionsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Quality.ActionTypes.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getRequiredActionsList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List required actions, active or not; search by name.
 *
 * @mcp read
 */
export const getRequiredActions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.ActionTypes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getRequiredActions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return one required action.
 *
 * @mcp read
 */
export const getRequiredAction = defineServiceFn({
  input: z.looseObject({ requiredActionId: z.string() }),
  permission: Permissions.Quality.ActionTypes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRequiredAction(
        ctx.asCaller.supabase,
        input.requiredActionId
      )
    );
  }
});

/**
 * Return one risk or opportunity from the risk register.
 *
 * @mcp read
 */
export const getRisk = defineServiceFn({
  input: z.looseObject({ riskId: z.string() }),
  permission: Permissions.Quality.Risks.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRisk(ctx.asCaller.supabase, input.riskId)
    );
  }
});

/**
 * List risks and opportunities; search by title or description.
 *
 * @mcp read
 */
export const getRisks = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z
      .array(z.enum(["Open", "Closed", "In Review", "Mitigating", "Accepted"]))
      .nullable()
      .optional(),
    source: z
      .array(
        z.enum([
          "Customer",
          "Supplier",
          "Item",
          "Job",
          "General",
          "Quote Line",
          "Work Center"
        ])
      )
      .nullable()
      .optional(),
    assignee: z.array(z.string()).optional()
  }),
  permission: Permissions.Quality.Risks.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getRisks(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Add a reviewer to an issue.
 *
 * @remarks
 * Adds a reviewer with `title` to the issue `nonConformanceId`.
 *
 * @mcp
 */
export const insertIssueReviewer = defineServiceFn({
  input: z.looseObject({
    title: z.string().min(1),
    nonConformanceId: z.string()
  }),
  permission: Permissions.Quality.Issues.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertIssueReviewer(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Replace the processes linked to an issue's action task.
 *
 * @remarks
 * Removes every process linked to the action task `actionTaskId` and links
 * `processIds` in their place. An empty list removes them all.
 *
 * @mcp destructive
 */
export const updateIssueActionProcesses = defineServiceFn({
  input: z.looseObject({
    actionTaskId: z.string(),
    processIds: z.array(z.string())
  }),
  permission: Permissions.Quality.Issues.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateIssueActionProcesses(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Create a gauge.
 *
 * @remarks
 * Creates a gauge as the gauge form does. Its calibration status comes from
 * its dates, as the form decides it: Pending without a next calibration date,
 * Out-of-Calibration once that date has passed, else In-Calibration with a
 * last calibration date, else Pending. The form has no status field, so the
 * call takes none.
 *
 * @mcp
 */
export const insertGauge = defineServiceFn({
  input: z.object({
    gaugeId: z.string().optional(),
    gaugeTypeId: z.string().min(1),
    gaugeRole: z.enum(["Master", "Standard"]),
    manufacturer: z.string().optional(),
    modelNumber: z.string().optional(),
    serialNumber: z.string().optional(),
    description: z.string().optional(),
    dateAcquired: z.string().optional(),
    lastCalibrationDate: z.iso.date().optional(),
    nextCalibrationDate: z.iso.date().optional(),
    locationId: z.string().optional(),
    storageUnitId: z.string().optional(),
    calibrationIntervalInMonths: z.number().min(1).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Quality.Gauges.Create,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const today = datetime.today(
      await getCompanyTimeZone(client, ctx.company.id)
    );
    return unwrap(
      ctx,
      await service.insertGauge(
        client,
        payload(ctx, {
          ...input,
          gaugeCalibrationStatus: gaugeCalibrationStatusFromDates(input, today)
        }).forUpsert()
      )
    );
  }
});

/**
 * Change a gauge.
 *
 * @remarks
 * Saves the fields sent; a field left out keeps its value. A call that sends
 * a calibration date sets the calibration status from the gauge's dates after
 * the save, as the gauge form decides it (see quality_insertGauge), a failed
 * calibration's status included; a call that sends neither date keeps the
 * stored status. The form has no status field.
 *
 * @mcp
 */
export const updateGauge = defineServiceFn({
  input: z.object({
    id: z.string(),
    gaugeId: z.string().optional(),
    gaugeTypeId: z.string().min(1).optional(),
    gaugeRole: z.enum(["Master", "Standard"]).optional(),
    manufacturer: z.string().nullable().optional(),
    modelNumber: z.string().nullable().optional(),
    serialNumber: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    dateAcquired: z.string().nullable().optional(),
    lastCalibrationDate: z.iso.date().nullable().optional(),
    nextCalibrationDate: z.iso.date().nullable().optional(),
    locationId: z.string().nullable().optional(),
    storageUnitId: z.string().nullable().optional(),
    calibrationIntervalInMonths: z.number().min(1).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Quality.Gauges.Edit,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    // The form sends both dates on every save, so it always re-derives the
    // status, a failed calibration's included. A save with no date keeps it.
    const datesSent =
      input.lastCalibrationDate !== undefined ||
      input.nextCalibrationDate !== undefined;
    const [stored, timeZone] = await Promise.all([
      client
        .from("gauge")
        .select("lastCalibrationDate, nextCalibrationDate")
        .eq("id", input.id)
        .eq("companyId", ctx.company.id)
        .maybeSingle(),
      datesSent ? getCompanyTimeZone(client, ctx.company.id) : null
    ]);
    if (stored.error) {
      return new InternalError({
        message: "Failed to load the gauge",
        cause: stored.error
      });
    }
    if (!stored.data) return new NotFoundError({ message: "Gauge not found" });
    const dates = {
      lastCalibrationDate: service.sentOrStored(
        input.lastCalibrationDate,
        stored.data.lastCalibrationDate
      ),
      nextCalibrationDate: service.sentOrStored(
        input.nextCalibrationDate,
        stored.data.nextCalibrationDate
      )
    };
    const status = timeZone
      ? {
          gaugeCalibrationStatus: gaugeCalibrationStatusFromDates(
            dates,
            datetime.today(timeZone)
          )
        }
      : {};
    return unwrap(
      ctx,
      await service.updateGauge(
        client,
        payload(ctx, { ...input, ...status }).forUpdate()
      )
    );
  }
});

const gaugeCalibrationRecordInput = z.object({
  gaugeId: z.string().min(1),
  supplierId: z.string().optional(),
  dateCalibrated: z.iso.date(),
  requiresAction: z.boolean().optional(),
  requiresAdjustment: z.boolean().optional(),
  requiresRepair: z.boolean().optional(),
  temperature: z.number().min(-200).max(500).optional(),
  humidity: z.number().min(0).max(1).optional(),
  approvedBy: z.string().optional(),
  measurementStandard: z.string().optional(),
  calibrationAttempts: z.array(
    z.object({ reference: z.number(), actual: z.number() })
  ),
  notes: optionalTiptapDoc,
  inspectionStatus: z.enum(["Pass", "Fail"]).optional(),
  customFields: customFieldValues.optional()
});

/**
 * Create a gauge calibration record
 *
 * @remarks
 * Records a calibration as the calibration form does. When it is the gauge's
 * latest, it sets the gauge's last and next calibration dates and its
 * calibration status: a Fail is Out-of-Calibration, and a Pass is
 * In-Calibration unless its next calibration date has already passed. A Pass
 * also resets the gauge's last notified status (`lastCalibrationStatus`) to
 * In-Calibration, so the nightly check notifies again when it next goes out
 * of calibration. The gauge (Quality → Gauges) moves as the system, after
 * the records permission, as the form's save does. A flag left out is false,
 * as an unticked box on the form.
 *
 * @param inspectionStatus - Fail when the calibration requires action, adjustment or repair, else Pass, as the form decides it. Leave it out; a value that contradicts the flags is refused.
 * @param supplierId - The calibration supplier: one of the company's suppliers.
 * @param approvedBy - The user id of an active employee of the company.
 *
 * @mcp
 */
export const createGaugeCalibrationRecord = defineServiceFn({
  input: gaugeCalibrationRecordInput.extend({
    id: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The new record's id. The form picks it first, so the files it uploads are the record's. Left out, one is made."
      )
  }),
  permission: Permissions.Quality.Records.Create,
  async run(ctx, { id, ...input }) {
    return service.saveGaugeCalibrationRecord(ctx, {
      newId: id,
      record: input
    });
  }
});

/**
 * Update a gauge calibration record
 *
 * @remarks
 * Saves a calibration as the calibration form does, with the gauge updates of
 * quality_createGaugeCalibrationRecord. Send every field the record keeps, as
 * the form does: supplierId, approvedBy, temperature, humidity and
 * measurementStandard left out are cleared. A requires flag, notes and custom
 * fields left out keep their stored values, and the result is decided from
 * the flags the record holds when it is saved. When the save moves the
 * calibration a gauge shows to another gauge or an earlier date, that gauge
 * then shows its latest remaining calibration, or none.
 *
 * @param inspectionStatus - Fail when the calibration requires action, adjustment or repair, else Pass, as the form decides it. Leave it out; a value that contradicts the flags is refused.
 * @param supplierId - The calibration supplier: one of the company's suppliers. Checked when it changes; left out, it is cleared.
 * @param approvedBy - The user id of an active employee of the company. Checked when it changes, so a record whose approver has left still saves; left out, it is cleared.
 *
 * @mcp
 */
export const updateGaugeCalibrationRecord = defineServiceFn({
  input: gaugeCalibrationRecordInput.extend({
    id: z.string().min(1).describe("The calibration record to change.")
  }),
  permission: Permissions.Quality.Records.Edit,
  async run(ctx, { id, ...input }) {
    return service.saveGaugeCalibrationRecord(ctx, { id, record: input });
  }
});

/**
 * Create a gauge type.
 *
 * @remarks
 * Creates a gauge type with `name`. Returns the new id.
 *
 * @mcp
 */
export const createGaugeType = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Creates the record with this id when sent; omit to have one generated."
      )
      .optional()
  }),
  permission: Permissions.Quality.GaugeTypes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertGaugeType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a gauge type.
 *
 * @remarks
 * Changes the gauge type `id`. Fails when no gauge type has that id.
 *
 * @mcp
 */
export const updateGaugeType = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The gauge type to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Quality.GaugeTypes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertGaugeType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create an issue (non-conformance) without tasks or notifications.
 *
 * @remarks
 * Takes the next issue number unless `nonConformanceId` is sent. Links the
 * items, job operation, customer, supplier, sales order line and
 * outside-processing supplier named. Unlike `createIssue`, it creates no
 * action or approval tasks and sends no notifications. Returns `id` and
 * `nonConformanceId`.
 *
 * @mcp
 */
export const insertIssue = defineServiceFn({
  input: z.looseObject({
    nonConformanceId: z.string().optional(),
    name: z.string().describe(issueNameNote),
    priority: z.enum(["Low", "Medium", "High", "Critical"]),
    source: z.enum(["Internal", "External"]),
    locationId: z.string(),
    nonConformanceTypeId: z.string(),
    openDate: z.string().optional(),
    description: z.string().optional(),
    nonConformanceWorkflowId: z.string().optional(),
    dueDate: z.string().optional(),
    closeDate: z.string().optional(),
    quantity: z.number().optional(),
    requiredActionIds: z.array(z.string()).optional(),
    approvalRequirements: z.array(z.literal("MRB")).optional(),
    items: z.array(z.string()).optional(),
    jobOperationId: z.string().optional(),
    customerId: z.string().optional(),
    salesOrderLineId: z.string().optional(),
    operationSupplierProcessId: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Quality.Issues.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertIssue(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Change an issue's header fields.
 *
 * @remarks
 * Changes the issue `id`. Refused when the issue is Closed: reopen it first.
 *
 * @mcp
 */
export const updateIssue = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    nonConformanceId: z.string().optional(),
    name: z.string().optional().describe(issueNameNote),
    priority: z.enum(["Low", "Medium", "High", "Critical"]).optional(),
    source: z.enum(["Internal", "External"]).optional(),
    locationId: z.string().optional(),
    nonConformanceTypeId: z.string().optional(),
    nonConformanceWorkflowId: z.string().nullable().optional(),
    openDate: z.string().optional(),
    dueDate: z.string().nullable().optional(),
    closeDate: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    quantity: z.number().optional(),
    requiredActionIds: z.array(z.string()).optional(),
    approvalRequirements: z.array(z.literal("MRB")).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Quality.Issues.Edit,
  async run(ctx, input) {
    const issue = await ctx.asCaller.supabase
      .from("nonConformance")
      .select("status")
      .eq("id", input.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (issue.error) {
      return new InternalError({
        message: "Failed to update issue",
        cause: issue.error
      });
    }
    if (!issue.data) return new NotFoundError({ message: "Issue not found" });
    if (isIssueLocked(issue.data.status)) {
      return new RuleError({ message: service.issueLocked });
    }
    return unwrap(
      ctx,
      await service.updateIssue(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

const issueWorkflowInput = z.object({
  name: z.string().min(1),
  content: requiredTiptapDoc,
  priority: z.enum(["Low", "Medium", "High", "Critical"]),
  source: z.enum(["Internal", "External"]),
  requiredActionIds: issueWorkflowRequiredActionIdsInput.optional(),
  approvalRequirements: z.array(z.literal("MRB")).optional()
});

/**
 * Create a issue workflow
 *
 * @remarks
 * Saves a new workflow: its name, template, priority, source, required actions
 * and approvals. A required action that is not the company's is refused.
 * Returns the new workflow's id.
 *
 * @param content - The issue template: Markdown, or a Tiptap document (as an object or as JSON text).
 * @param requiredActionIds - The required actions, in order (see quality_getRequiredActionsList). A string is read as a JSON list, `{a,b}` or comma-separated ids.
 *
 * @mcp
 */
export const createIssueWorkflow = defineServiceFn({
  input: issueWorkflowInput,
  permission: Permissions.Quality.IssueWorkflows.Create,
  async run(ctx, input) {
    const refused = await service.refuseUnlessAllOwned(
      ctx,
      "nonConformanceRequiredAction",
      input.requiredActionIds ?? [],
      "required action"
    );
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.insertIssueWorkflow(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Update a issue workflow
 *
 * @remarks
 * Saves the workflow's name, template, priority, source, required actions and
 * approvals. An `id` that matches no workflow of the company, or a required
 * action that is not the company's, is refused. Returns the workflow's id, as
 * quality_createIssueWorkflow does.
 *
 * @param id - The workflow to update.
 * @param content - The issue template: Markdown, or a Tiptap document (as an object or as JSON text).
 * @param requiredActionIds - The required actions, in order (see quality_getRequiredActionsList). A string is read as a JSON list, `{a,b}` or comma-separated ids.
 *
 * @mcp
 */
export const updateIssueWorkflow = defineServiceFn({
  input: issueWorkflowInput.extend({ id: z.string() }),
  // The route gated on create; the write runs under the update policy.
  permission: Permissions.Quality.IssueWorkflows.Edit,
  async run(ctx, input) {
    const refused = await service.refuseUnlessAllOwned(
      ctx,
      "nonConformanceRequiredAction",
      input.requiredActionIds ?? [],
      "required action"
    );
    if (refused) return refused;
    const updated = await service.updateIssueWorkflow(
      ctx.asCaller.supabase,
      payload(ctx, input).forUpdate()
    );
    if (updated.error?.code === NOT_APPLIED_CODE) {
      return new NotFoundError({
        message: "The workflow could not be found"
      });
    }
    const saved = unwrap(ctx, updated);
    if (isServiceError(saved)) return saved;
    return { id: input.id };
  }
});

/**
 * Create an issue type.
 *
 * @remarks
 * Creates an issue type with `name`. Returns the new id.
 *
 * @mcp
 */
export const createIssueType = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Creates the record with this id when sent; omit to have one generated."
      )
      .optional()
  }),
  permission: Permissions.Quality.IssueTypes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertIssueType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change an issue type.
 *
 * @remarks
 * Changes the issue type `id`. Fails when no issue type has that id.
 *
 * @mcp
 */
export const updateIssueType = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The issue type to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Quality.IssueTypes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertIssueType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a required action.
 *
 * @remarks
 * Creates a required action with `name`; `active` says whether it is
 * offered. Returns the new id.
 *
 * @mcp
 */
export const createRequiredAction = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    active: z.boolean().optional(),
    id: z
      .string()
      .describe(
        "Creates the record with this id when sent; omit to have one generated."
      )
      .optional()
  }),
  permission: Permissions.Quality.ActionTypes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRequiredAction(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a required action.
 *
 * @remarks
 * Changes the name and active flag of the required action `id`. Fails when
 * none has that id.
 *
 * @mcp
 */
export const updateRequiredAction = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      active: z.boolean().optional(),
      id: z.string().describe("The required action to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Quality.ActionTypes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRequiredAction(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a quality document.
 *
 * @remarks
 * Creates the document `name` at `version` with `content`. With
 * `copyFromId`, it also takes the content, tags and steps of that document.
 * An `id` sent is ignored: a new id is always generated. A document's status
 * moves through approvals, not here.
 *
 * @mcp
 */
export const createQualityDocument = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    version: z.number().min(0),
    content: optionalTiptapDoc,
    copyFromId: z.string().optional(),
    id: z.string().describe("Ignored: a new id is always generated.").optional()
  }),
  permission: Permissions.Quality.QualityDocuments.Create,
  // Only these fields: a document's status moves through approvals
  // (`updateQualityDocumentField`), and an id would turn the create into an
  // update.
  async run(ctx, { name, version, content, copyFromId }) {
    return unwrap(
      ctx,
      await service.upsertQualityDocument(ctx.asCaller.supabase, {
        name,
        version,
        content,
        copyFromId,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Change a quality document.
 *
 * @remarks
 * Changes the name, version and content of the document `id`. `copyFromId`
 * is ignored. A document's status moves through approvals, not here.
 *
 * @mcp
 */
export const updateQualityDocument = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      version: z.number().min(0),
      content: optionalTiptapDoc,
      copyFromId: z.string().describe("Ignored on update.").optional(),
      id: z.string().describe("The quality document to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Quality.QualityDocuments.Edit,
  // Only these fields: a document's status moves through approvals
  // (`updateQualityDocumentField`).
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQualityDocument(ctx.asCaller.supabase, {
        ...pick(input, ["name", "version", "content"]),
        id: input.id,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

/**
 * List inspection lots; filter by status or source document, or search by item and source document.
 *
 * @mcp read
 */
export const getInspections = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    source: z.string().nullable().optional()
  }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInspections(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return one inspection lot with its item, supplier, samples and tracked entities.
 *
 * @mcp read
 */
export const getInspection = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return await service.getInspection(ctx.asCaller.supabase, input.id);
  }
});

/**
 * Fill in what a lot needs before it is shown. A serial lot whose plan
 * inspects every unit gets every unit as a sample, so the inspector records
 * results without scanning. A lot whose inspection document gained features
 * after receipt gets their plan rows (the lot reads its document live). A
 * failure only leaves the inspector to add them, so it is logged, not returned.
 */
export const prepareInspection = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, { id }) {
    const companyId = ctx.company.id;
    const prefill = await engine.prefillInspectionSamples(ctx.asSystem.pg, {
      inspectionId: id,
      companyId,
      userId: ctx.auditUserId
    });
    if (prefill.error) {
      logger.error("Failed to prefill the inspection samples", {
        companyId,
        inspectionId: id,
        error: prefill.error
      });
    }
    const reconciled = await service.reconcileInspectionSamplingPlans(
      ctx.asSystem.pg,
      id,
      companyId
    );
    if (reconciled.error) {
      logger.error("Failed to add the inspection's new plan rows", {
        companyId,
        inspectionId: id,
        error: reconciled.error
      });
    }
    return { id };
  }
});

/**
 * List the inspection lots made for a receipt, oldest first.
 *
 * @mcp read
 */
export const getReceiptInspections = defineServiceFn({
  input: z.looseObject({ receiptId: z.string() }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReceiptInspections(
        ctx.asCaller.supabase,
        input.receiptId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the tracked entities received on a receipt line.
 *
 * @mcp read
 */
export const getInspectionTrackedEntities = defineServiceFn({
  input: z.looseObject({ receiptLineId: z.string() }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionTrackedEntities(
        ctx.asCaller.supabase,
        input.receiptLineId,
        ctx.company.id
      )
    );
  }
});

/**
 * List an inspection lot's sampling plan rows, each with its characteristic.
 *
 * @mcp read
 */
export const getInspectionSamplingPlans = defineServiceFn({
  input: z.looseObject({ inspectionId: z.string() }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionSamplingPlans(
        ctx.asCaller.supabase,
        input.inspectionId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the gauges a lot can record against: the active gauges, plus any already recorded on it.
 *
 * @mcp read
 */
export const getInspectionGauges = defineServiceFn({
  input: z.looseObject({ inspectionId: z.string() }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionGauges(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.inspectionId
      )
    );
  }
});

/**
 * List the measurements recorded on an inspection lot.
 *
 * @mcp read
 */
export const getInspectionMeasurements = defineServiceFn({
  input: z.looseObject({ inspectionId: z.string() }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionMeasurements(
        ctx.asCaller.supabase,
        input.inspectionId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the inspection plans assigned to an item, by usage.
 *
 * @mcp read
 */
export const getItemInspectionDocumentAssignments = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemInspectionDocumentAssignments(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * Assign an inspection plan to an item for receipt, or remove the assignment.
 *
 * @remarks
 * Replaces the plan the item is inspected against on receipt (`usage`), or
 * adds one when it has none. Without `inspectionDocumentId` the item's
 * assignment is deleted.
 *
 * @mcp destructive
 */
export const upsertItemInspectionDocumentAssignment = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1),
    usage: z.literal("Receipt"),
    inspectionDocumentId: z.string().optional()
  }),
  permission: Permissions.Quality.InspectionPlans.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemInspectionDocumentAssignment(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * List inspection plans; search by name, file name or part number.
 *
 * @mcp read
 */
export const getInspectionDocuments = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInspectionDocuments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every part that has an inspection plan, as its id, part number, name and count of plan versions, unpaged.
 *
 * @mcp read
 */
export const getInspectionPlanPartsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getInspectionPlanPartsList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List an item's inspection plan versions with their name, version and status.
 *
 * @mcp read
 */
export const getInspectionDocumentsForItem = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionDocumentsForItem(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * Return one inspection plan version with its model.
 *
 * @mcp read
 */
export const getInspectionDocument = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionDocument(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Create an inspection plan, or change a Draft version when `id` is sent.
 *
 * @remarks
 * Without `id`, creates version 0 of a plan for `partId`. With `id`, changes
 * that version; only a Draft version is changed, and a locked one is
 * refused.
 *
 * @mcp
 */
export const upsertInspectionDocument = defineServiceFn({
  input: z.looseObject({
    name: z.string().optional(),
    partId: z.string().min(1),
    pdfUrl: z.string().optional(),
    annotations: z.string().optional(),
    features: z.string().optional(),
    id: z.string().optional(),
    pageCount: z.number().optional(),
    defaultPageWidth: z.number().optional(),
    defaultPageHeight: z.number().optional()
  }),
  permission: Permissions.Quality.InspectionPlans.Edit,
  async run(ctx, input) {
    const upserted = await service.upsertInspectionDocument(
      ctx.asCaller.supabase,
      payload(ctx, input).forUpsert()
    );
    // The update matches only a Draft version.
    if (input.id && !upserted.error && !upserted.data) {
      return service.inspectionDocumentWriteRefusal(ctx, input.id);
    }
    return unwrap(ctx, upserted);
  }
});

/**
 * Delete one version of an inspection plan.
 *
 * @remarks
 * Refused when a lot was inspected against the version: publishing a new
 * version archives it instead.
 * Deleting the first version makes its lowest remaining version the plan's
 * first, so the other versions stay one plan. The drawing file is removed
 * only when no other version holds it.
 *
 * @mcp destructive
 */
export const deleteInspectionDocument = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Quality.InspectionPlans.Full,
  async run(ctx, input) {
    const deleting = await Result.tryPromise({
      try: () =>
        service.deleteInspectionDocument(
          ctx.asSystem.pg,
          input.id,
          ctx.company.id
        ),
      catch: (cause) =>
        new InternalError({
          message: "Failed to delete inspection plan",
          cause
        })
    });
    if (deleting.isErr()) return deleting.error;
    const deleted = deleting.value;
    if (!deleted) {
      return new NotFoundError({ message: "Inspection plan not found" });
    }
    if ("refused" in deleted)
      return new RuleError({ message: deleted.refused });
    if (deleted.storagePath) {
      const removed = await storage(ctx.asSystem.supabase)
        .company(ctx.company.id)
        .remove([deleted.storagePath]);
      if (removed.error) {
        logger.error("Failed to remove an inspection plan drawing", {
          companyId: ctx.company.id,
          storagePath: deleted.storagePath,
          error: removed.error
        });
      }
    }
    return { id: input.id };
  }
});

/**
 * Get the versions of an inspection plan
 *
 * @remarks
 * Every version of the plan the id belongs to, newest first, with its status.
 *
 * @mcp read
 */
export const getInspectionDocumentVersions = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    const plan = await ctx.asCaller.supabase
      .from("inspectionDocument")
      .select("id, rootInspectionDocumentId")
      .eq("id", input.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (plan.error) {
      return new InternalError({
        message: "Failed to load the inspection plan",
        cause: plan.error
      });
    }
    if (!plan.data) {
      return new NotFoundError({ message: "Inspection plan not found" });
    }
    return unwrap(
      ctx,
      await service.getInspectionDocumentVersions(
        ctx.asCaller.supabase,
        plan.data,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a new version of an inspection plan
 *
 * @remarks
 * Copies the version `copyFromId` (its characteristics, balloons, parameters,
 * sampling default, drawing and model) into a new Draft numbered one past the
 * plan's highest version. Only a Draft can be edited, so a change to an Active
 * plan starts here; publish the Draft to use it.
 *
 * @mcp
 */
export const createInspectionDocumentVersion = defineServiceFn({
  input: z.object({ copyFromId: z.string() }),
  permission: Permissions.Quality.InspectionPlans.Create,
  async run(ctx, input) {
    const copied = await Result.tryPromise({
      try: () =>
        service.copyInspectionDocumentAsVersion(ctx.asSystem.pg, {
          copyFromId: input.copyFromId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to create a new version",
          cause
        })
    });
    if (copied.isErr()) return copied.error;
    const created = copied.value;
    if (!created) {
      return new NotFoundError({ message: "Inspection plan not found" });
    }
    return created;
  }
});

/**
 * Copy another inspection plan into a Draft inspection plan
 *
 * @remarks
 * Replaces everything on the Draft version `id` with a copy of the version
 * `copyFromId`, which may be a plan of another part: its characteristics,
 * balloons, parameters, sampling default, work instructions, drawing and
 * model. What the Draft held before is deleted. It keeps its own name, part
 * and version, and stays a Draft: change it as needed, then publish it.
 * Refused when the version is not a Draft, when a lot was inspected against
 * it, and when another plan of its part already holds the copied model.
 *
 * @param id - The Draft version to overwrite.
 * @param copyFromId - The version to copy; any status.
 *
 * @mcp destructive
 */
export const copyInspectionDocumentFrom = defineServiceFn({
  input: z.object({ id: z.string(), copyFromId: z.string() }),
  permission: Permissions.Quality.InspectionPlans.Edit,
  async run(ctx, input) {
    const copying = await Result.tryPromise({
      try: () =>
        service.copyIntoInspectionDocument(ctx.asSystem.pg, {
          id: input.id,
          copyFromId: input.copyFromId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to copy the inspection plan",
          cause
        })
    });
    if (copying.isErr()) return copying.error;
    const copied = copying.value;
    if (!copied.ok) {
      switch (copied.reason) {
        case "same":
          return new RuleError({
            message: "An inspection plan cannot be copied from itself"
          });
        case "notFound":
          return new NotFoundError({ message: "Inspection plan not found" });
        case "sourceNotFound":
          return new NotFoundError({
            message: "The inspection plan to copy from could not be found"
          });
        case "locked":
          return new RuleError({
            message: `This inspection plan version is ${copied.status}. Make a new version to change it.`
          });
        case "inspected":
          return new RuleError({
            message:
              "This plan version has inspections, so it cannot be copied over. Make a new version and copy into that."
          });
        case "modelTaken":
          return new RuleError({
            message:
              "This part already has an inspection plan for that model. Make a new version of that plan instead."
          });
      }
    }
    if (copied.replacedStoragePath) {
      const removed = await storage(ctx.asSystem.supabase)
        .company(ctx.company.id)
        .remove([copied.replacedStoragePath]);
      if (removed.error) {
        logger.error("Failed to remove an inspection plan drawing", {
          companyId: ctx.company.id,
          storagePath: copied.replacedStoragePath,
          error: removed.error
        });
      }
    }
    return { id: input.id };
  }
});

/**
 * Publish a version of an inspection plan
 *
 * @remarks
 * Makes the version Active and archives the version that was Active. Item
 * receipt assignments and method operations that name another version of the
 * plan move to this one, so the next receipt and new jobs inspect against it.
 * Job operations already made and existing inspections keep their version.
 *
 * @mcp
 */
export const activateInspectionDocumentVersion = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Quality.InspectionPlans.Edit,
  async run(ctx, input) {
    const activating = await Result.tryPromise({
      try: () =>
        service.activateInspectionDocumentVersion(ctx.asSystem.pg, {
          id: input.id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to publish the version", cause })
    });
    if (activating.isErr()) return activating.error;
    const activated = activating.value;
    if (!activated) {
      return new NotFoundError({ message: "Inspection plan not found" });
    }
    return activated;
  }
});

/**
 * List an inspection plan version's characteristics, each with its balloon id.
 *
 * @mcp read
 */
export const getInspectionFeatures = defineServiceFn({
  input: z.looseObject({ inspectionDocumentId: z.string() }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionFeatures(
        ctx.asCaller.supabase,
        input.inspectionDocumentId
      )
    );
  }
});

/**
 * List the balloons placed on an inspection plan version's drawing, oldest first.
 *
 * @mcp read
 */
export const getBalloons = defineServiceFn({
  input: z.looseObject({ inspectionDocumentId: z.string() }),
  permission: Permissions.Quality.InspectionPlans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBalloons(
        ctx.asCaller.supabase,
        input.inspectionDocumentId
      )
    );
  }
});

/**
 * Return an inspection plan version's characteristics with their tolerance, unit and balloon position.
 *
 * @mcp read
 */
export const getInspectionPlan = defineServiceFn({
  input: z.looseObject({ inspectionDocumentId: z.string() }),
  permission: Permissions.Quality.Inspections.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionPlan(
        ctx.asCaller.supabase,
        input.inspectionDocumentId
      )
    );
  }
});

/**
 * Set the default sampling rule of a Draft inspection plan.
 *
 * @remarks
 * Only the values the plan type uses are kept, the others are
 * cleared. A null plan type clears the rule (every characteristic without its
 * own rule is inspected in full).
 *
 * @param samplingSampleSize - First only: how many parts to inspect; left out, 1.
 * @param samplingPercentage - Percentage only: the share of the lot to inspect; left out, 100.
 * @param samplingAql - AQL only; left out, 1.0.
 * @param samplingInspectionLevel - AQL only; left out, II.
 * @param samplingSeverity - AQL only; left out, Normal.
 *
 * @mcp
 */
export const updateInspectionDocumentSampling = defineServiceFn({
  input: z.looseObject({
    ...inspectionDocumentSamplingValidator.shape,
    inspectionDocumentId: z.string()
  }),
  permission: Permissions.Quality.InspectionPlans.Edit,
  async run(ctx, input) {
    const updated = await service.updateInspectionDocumentSampling(
      ctx.asCaller.supabase,
      payload(ctx, input).withUser().forUpdate()
    );
    // The update matches only a Draft version.
    if (updated.error?.code === NOT_APPLIED_CODE) {
      return service.inspectionDocumentWriteRefusal(
        ctx,
        input.inspectionDocumentId
      );
    }
    return unwrap(ctx, updated);
  }
});

/**
 * Save an inspection plan version's characteristics and balloons as create, update and delete sets.
 *
 * @remarks
 * `features` and `balloons` each carry `create`, `update` and `delete`
 * lists, applied together in one save. Refused unless the version is a
 * Draft: an Active or Archived version needs a new version first. A
 * characteristic's gauge type must be the company's.
 *
 * @mcp
 */
export const saveInspectionDocumentAtomic = defineServiceFn({
  input: z.looseObject({
    inspectionDocumentId: z.string(),
    pdfUrl: z.string().nullable().optional(),
    pageCount: z.number().optional(),
    defaultPageWidth: z.number().optional(),
    defaultPageHeight: z.number().optional(),
    features: z.unknown(),
    balloons: z.unknown()
  }),
  permission: Permissions.Quality.InspectionPlans.Edit,
  async run(ctx, input) {
    const locked = await service.inspectionDocumentLockRefusal(
      ctx,
      input.inspectionDocumentId
    );
    if (locked) return locked;

    return unwrap(
      ctx,
      await service.saveInspectionDocumentAtomic(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().build()
      )
    );
  }
});
