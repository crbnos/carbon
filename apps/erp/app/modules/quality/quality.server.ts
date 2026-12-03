// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { raisedMessage } from "@carbon/api/errors";
import { rejectInspectionInput } from "@carbon/api/postings";
import { CarbonError, defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { getCompanyTimeZone } from "@carbon/database";
import { EPSILON, round } from "@carbon/database/precision";
import * as engine from "@carbon/database/quality";
import { rows } from "@carbon/database/row-schemas";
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
import { isUnsafeStoragePath, storage } from "@carbon/files";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { filterEmpty, pluckUnique } from "@carbon/utils/arrays";
import { async } from "@carbon/utils/async";
import { datetime } from "@carbon/utils/datetime";
import { NOT_APPLIED_CODE } from "@carbon/utils/error-reason";
import { pick, unchecked } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  isModelUploadPath,
  updateChangeNotice
} from "~/modules/items/items.service";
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
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { updateSortOrder } from "~/modules/shared/sort-order";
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
  nonConformanceStatus,
  nonConformanceTaskStatus,
  qualityDocumentStatus,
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
export const createIssue = defineServiceFn({
  publish: true,
  title: "Open an issue (non-conformance)",
  description: `Every record the issue names (location, type, workflow, required actions,
items, customer, supplier, \`trackedEntityIds\`) must be the company's, or nothing is
created. The issue is inserted, the tracked entities are linked to it, and
an issue filed against a job operation links the lot that operation's make
method produced onto the item's disposition row. Each linked unit still in
stock goes onto its item's disposition row, so Scrap or Use As Is acts on
it. The issue's action and approval
tasks are then created; when that fails the issue is deleted again. The
company's integrations are told. With \`changeOrderId\` the new issue is
linked onto that change notice; a failed link comes back as \`warning\`.`,
  output: z.object({
    id: z.string(),
    nonConformanceId: z.string(),
    warning: z.string().nullable()
  }),
  input: issueValidator.extend({
    name: issueValidator.shape.name.describe(issueNameNote),
    customFields: customFieldValues.optional(),
    trackedEntityIds: z.array(z.string()).optional(),
    changeOrderId: z.string().optional()
  }),
  permission: { "quality.issues": "Create" },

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
      return ctx.error("notFound", "Failed to insert issue");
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
      return ctx.error("internal", "Failed to insert issue", created.error);
    }
    const { id: issueId, nonConformanceId } = created.data;

    if (trackedEntityIds.length > 0) {
      try {
        await service.linkIssueTrackedEntities(ctx, {
          nonConformanceId: issueId,
          trackedEntityIds
        });
      } catch (err) {
        const removed = await service.deleteIssue(ctx, issueId);
        if (removed.error) {
          logger.error("Failed to remove an issue whose units did not link", {
            companyId,
            issueId,
            error: removed.error
          });
        }
        return ctx.error(
          "internal",
          "Failed to link the tracked entities to the issue",
          err
        );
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
      return ctx.error("internal", "Failed to create tasks", tasks.error);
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
const issueArrayFields = ["requiredActionIds", "approvalRequirements"] as const;

export const updateIssueField = defineServiceFn({
  publish: true,
  title: "Set one field on one or more issues",
  description: `Refused when any of the issues is closed. \`requiredActionIds\` and
\`approvalRequirements\` take a comma-separated list, which replaces the
issue's; the issue's tasks are then reconciled to it (MRB seeds the
Engineering and Quality reviewers, removing it deletes them). An empty
value clears any other field.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum([
      ...issueArrayFields,
      "source",
      "priority",
      "name",
      "description",
      "locationId",
      "nonConformanceTypeId",
      "openDate",
      "dueDate",
      "closeDate",
      "quantity"
    ]),
    // A list field takes a list, or the form's comma-separated text.
    value: z.union([z.string(), z.array(z.string())]).nullish()
  }),
  permission: { "quality.issues": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const issues = await client
      .from("nonConformance")
      .select("id, status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (issues.error) {
      return ctx.error("internal", "Failed to update issue", issues.error);
    }
    if (issues.data.some((issue) => isIssueLocked(issue.status))) {
      return ctx.error("rule", service.issueLocked);
    }

    const isArrayField = (issueArrayFields as readonly string[]).includes(
      field
    );
    const update = await client
      .from("nonConformance")
      .update(
        unchecked({
          [field]: isArrayField
            ? Array.isArray(value)
              ? value
              : value
                ? value.split(",")
                : []
            : (Array.isArray(value) ? value.join(",") : value) || null,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
      )
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return ctx.error("internal", "Failed to update issue", update.error);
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
        return ctx.error("internal", "Failed to update issue tasks", failed);
      }
    }
    return { ids };
  }
});

export const setIssueStatus = defineServiceFn({
  publish: true,
  title: "Start an issue (In Progress) or reopen it (Registered)",
  description: `Closing is \`completeIssue\`, which posts the dispositions. Reopening a
closed issue whose dispositions posted inventory transactions is refused:
reversing posted value takes a correcting entry. The company's integrations
are told.`,
  output: z.object({
    id: z.string(),
    status: z.enum(["In Progress", "Registered"])
  }),
  input: z.object({
    id: z.string(),
    status: z.enum(nonConformanceStatus).exclude(["Closed"])
  }),
  permission: { "quality.issues": "Edit" },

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
      return ctx.error(
        "internal",
        "Failed to update issue status",
        current.error
      );
    }
    if (!current.data) return ctx.error("notFound", "Issue not found");
    if (current.data.status === "Closed") {
      const posted = await serviceRole
        .from("itemLedger")
        .select("id")
        .eq("documentType", "Non-Conformance")
        .eq("documentId", id)
        .eq("companyId", companyId)
        .limit(1);
      if (posted.error) {
        return ctx.error(
          "internal",
          "Failed to update issue status",
          posted.error
        );
      }
      if (posted.data.length > 0) {
        return ctx.error(
          "rule",
          "This NCR posted inventory transactions and can't be reopened. Create a correcting entry instead."
        );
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
      const refusal = raisedMessage(update.error);
      if (refusal) return ctx.error("rule", refusal, update.error);
      return ctx.error(
        "internal",
        "Failed to update issue status",
        update.error
      );
    }
    if (update.data.length === 0)
      return ctx.error("notFound", "Issue not found");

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

export const completeIssue = defineServiceFn({
  publish: true,
  title: "Complete an issue: post its dispositions and close it",
  description: `Every disposition row must be decided (not Pending), and the issue cannot
close while a linked supplier return is open. In one transaction the issue
is Closed with its close date stamped, the inventory value the dispositions
move (scrap and return write-offs, the restore of an inspection lot used as
is) posts through \`post-nonconformance\`, and the units change status; a
failure leaves the issue open. An NCR with a Partial receipt lot beside
another lot is refused, and so is a Partial untracked lot's NCR with no
disposition row for the lot's item. The company's integrations are told.`,
  output: z.object({
    id: z.string(),
    warning: z.string().nullable()
  }),
  input: z.object({ id: z.string() }),
  permission: { "quality.issues": "Edit" },

  async run(ctx, { id }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const result = await service.closeIssue(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        nonConformanceId: id,
        companyId,
        userId
      }
    );
    if (result.error) {
      return ctx.error(
        "rule",
        result.error.message ?? "Failed to close NCR",
        result.error
      );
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

export const setIssueTaskStatus = defineServiceFn({
  publish: true,
  title: "Set the status of an issue's task: an action, approval or review",
  description: `Completing it stamps today (in the company's timezone) as its completed
date. The task is assigned to \`assignee\`, or to the caller when none is
given. The company's integrations are told.`,
  output: z.object({
    id: z.string(),
    status: z.enum(["Completed", "In Progress", "Pending", "Skipped"])
  }),
  input: z.object({
    id: z.string(),
    status: z.enum(nonConformanceTaskStatus),
    type: issueTaskType,
    assignee: z.string().nullish()
  }),
  permission: { "quality.issues": "Edit" },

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
      return ctx.error("internal", "Failed to update status", update.error);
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

export const setIssueTaskSupplier = defineServiceFn({
  publish: true,
  title:
    "Assign an issue's action task to one of the issue's suppliers, or clear it",
  description:
    "The supplier must be the company's. An empty `supplierId` clears it.",
  output: rows.supplier.pick({ id: true }).meta({ table: "supplier" }),
  input: z.object({ id: z.string(), supplierId: z.string().nullish() }),
  permission: { "quality.issues": "Edit" },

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
      return ctx.error(
        "internal",
        "Failed to update task supplier",
        result.error
      );
    }
    if (!result.data) return ctx.error("notFound", "Task not found");
    return { id };
  }
});

export const setIssueActionDueDate = defineServiceFn({
  publish: true,
  title: "Set or clear the due date of an issue's action task",
  output: z.object({
    id: z.string()
  }),
  input: z.object({ id: z.string(), dueDate: z.string().nullish() }),
  permission: { "quality.issues": "Edit" },

  async run(ctx, { id, dueDate }) {
    const { error } = await requireAffected(
      ctx.asCaller.supabase
        .from("nonConformanceActionTask")
        .update({ dueDate: dueDate || null })
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (error) return ctx.error("internal", error.message, error);
    return { id };
  }
});

export const reorderIssueActionTasks = defineServiceFn({
  publish: true,
  title:
    "Reorder an issue's action tasks: `updates` maps each task id to its new position",
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({ updates: z.record(z.string(), z.number()) }),
  permission: { "quality.issues": "Edit" },

  async run(ctx, { updates }) {
    const ids = Object.keys(updates);
    if (ids.length === 0) return { ids };
    const tasks = await ctx.asCaller.supabase
      .from("nonConformanceActionTask")
      .select("nonConformanceId")
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (tasks.error) {
      return ctx.error("internal", "Failed to update sort order", tasks.error);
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
      return ctx.error("rule", "The tasks must belong to one issue");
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

export const updateIssueItemField = defineServiceFn({
  publish: true,
  title: "Set a disposition row's disposition or quantity on an issue",
  description: `Refused when the issue is closed. \`disposition\` must be one the picker
offers. \`quantity\` must be zero or more, and is a compare-and-set on
\`expectedQuantity\` (the quantity the caller last saw): a stale value
changes nothing. A row with tracked-entity links (its quantity is their
sum), or on an issue opened from an inspection, refuses a quantity.`,
  output: rows.item.pick({ id: true }).meta({ table: "item" }),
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
  permission: { "quality.issues": "Edit" },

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
      return ctx.error("notFound", "Issue item not found");
    }
    if (isIssueLocked(parent.data.nonConformance?.status)) {
      return ctx.error("rule", service.issueLocked);
    }

    if (input.field === "quantity") {
      const result = await service.updateIssueItemQuantity(ctx.asSystem.pg, {
        id: input.id,
        companyId,
        userId: ctx.auditUserId,
        quantity: input.value,
        expectedQuantity: input.expectedQuantity
      });
      if (result.error) return ctx.error("rule", result.error.message);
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
      return ctx.error("internal", "Failed to update issue item", update.error);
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

export const createIssueAssociation = defineServiceFn({
  publish: true,
  title:
    "Associate a record with an issue: an item, customer, supplier, tracked entity or inspection, or a line of a job (operation), purchase order, sales order, shipment, receipt or return order",
  description: `Refused when the issue is closed. A line association needs \`lineId\`, the
line on the document \`id\`. A job operation also adds the job's item and the
tracked entities its make method produced. An inspection links the whole
lot (its samples, and every entity of its receipt line) and seeds the
item's disposition row with it, under the issue lock.`,
  output: z.object({
    nonConformanceId: z.string(),
    type: z.enum([
      "customers",
      "inspections",
      "items",
      "jobOperations",
      "purchaseOrderLines",
      "purchaseReturnOrderLines",
      "receiptLines",
      "salesOrderLines",
      "salesReturnOrderLines",
      "shipmentLines",
      "suppliers",
      "trackedEntities"
    ]),
    id: z.string()
  }),
  input: issueAssociationValidator.safeExtend({ nonConformanceId: z.string() }),
  permission: { "quality.issues": "Edit" },

  async run(ctx, { nonConformanceId, type, id, lineId, quantity }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const failed = (noun: string, cause?: unknown) => {
      logger.error("Failed to create association", { error: cause });
      return ctx.error("internal", `Failed to create issue ${noun}`, cause);
    };

    const issue = await client
      .from("nonConformance")
      .select("status")
      .eq("id", nonConformanceId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (issue.error) return failed("association", issue.error);
    if (!issue.data) return ctx.error("notFound", "Issue not found");
    if (isIssueLocked(issue.data.status)) {
      return ctx.error("rule", service.issueLocked);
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
            ? ctx.error("rule", linked.refusal)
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

export const draftIssueSupplierReturn = defineServiceFn({
  publish: true,
  title: "Draft a supplier return from an issue's Return to Supplier rows",
  description: `Refused for a closed issue and one with no Return to Supplier row. The
supplier is \`supplierId\`, else the issue's only supplier, else the only
supplier of its associated receipts; a tracked entity received from
another supplier refuses. Idempotent: quantities a linked return that is
not cancelled already covers are left out, and with nothing uncovered no
return is drafted (\`created\` false, \`purchaseReturnOrderId\` the newest
open linked return, if any). Each line is priced from the PO line of the
receipt it came in on. Each association row records the quantity it
covers, which closing the issue subtracts from its write-off. A failure
part-way deletes the draft again.`,
  output: z.object({
    created: z.boolean(),
    purchaseReturnOrderId: z.string().nullable()
  }),
  input: z.object({
    nonConformanceId: z.string(),
    supplierId: z.string().nullish()
  }),
  permission: { "purchasing.returns": "Create" },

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
      return ctx.error("notFound", "Failed to load issue", issue.error);
    }
    if (issue.data.status === "Closed") {
      return ctx.error("rule", "Issue is already closed");
    }

    const returnRows = (itemRows.data ?? []).filter(
      (row) => row.disposition === "Return to Supplier"
    );
    if (returnRows.length === 0) {
      return ctx.error(
        "rule",
        "No disposition rows are set to Return to Supplier"
      );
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
      if (!supplier.data) return ctx.error("notFound", "Supplier not found");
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
      return ctx.error(
        "rule",
        "Could not resolve a single supplier — select one explicitly"
      );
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
        return ctx.error(
          "rule",
          "A tracked entity on this issue was received from a different supplier"
        );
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
      return ctx.error(
        "internal",
        "Failed to create supplier return",
        returnOrder.error
      );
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
      return ctx.error("internal", `${message}${suffix}`, cause);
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

export const createManualInspection = defineServiceFn({
  publish: true,
  title: "Create an inspection of specific tracked entities",
  description: `Every tracked entity must be of one item, Available or On Hold, and in no
other open inspection. The lot's size is the number of serials, or the
quantity the batches hold; its sampling comes from the inspection plan
(\`inspectionDocumentId\`), else every unit is inspected. Available entities
go On Hold until a sample verdict or the lot's disposition releases them
(Accept → Available) or rejects them (Reject → Rejected). The work center
and assignee say where and by whom it is done; the shop floor lists open
inspections by work center.`,
  output: z.object({
    id: z.string(),
    inspectionId: z.string()
  }),
  input: z.object({
    trackedEntityIds: z
      .array(z.string().min(1))
      .min(1)
      .describe("The serials or batches to inspect, all of one item."),
    inspectionDocumentId: z
      .string()
      .nullish()
      .describe("The inspection plan to measure against."),
    workCenterId: z
      .string()
      .nullish()
      .describe("Where the inspection is done."),
    assignee: z.string().nullish().describe("The user who does it."),
    notes: z.string().trim().max(2000).nullish()
  }),
  permission: { "quality.inspections": "Create" },

  async run(ctx, input) {
    const created = await engine.createManualInspection(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (created.error) {
      return ctx.error("rule", created.error.message, created.error);
    }
    return { id: created.data.id, inspectionId: created.data.inspectionId };
  }
});

export const deleteManualInspection = defineServiceFn({
  publish: "destructive",
  title: "Delete a manual inspection that recorded nothing",
  description: `Refused once the inspection has a sample verdict, a reading, a gauge, a
disposition or a linked issue: cancel it instead. Its tracked entities
return to the status they had before the inspection.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({ inspectionId: z.string().min(1) }),
  permission: { "quality.inspections": "Full" },

  async run(ctx, { inspectionId }) {
    const deleted = await engine.deleteManualInspection(ctx.asSystem.pg, {
      inspectionId,
      companyId: ctx.company.id
    });
    if (deleted.error) {
      return ctx.error("rule", deleted.error.message, deleted.error);
    }
    return { id: deleted.data.id };
  }
});

export const cancelManualInspection = defineServiceFn({
  publish: true,
  title: "Cancel an open manual inspection",
  description: `The inspection becomes Cancelled: it leaves the shop floor queue with no
verdict, and what it recorded stays as history. Its held tracked entities
return to the status they had before the inspection. Receipt and Job
Operation lots cannot be cancelled.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({ inspectionId: z.string().min(1) }),
  permission: { "quality.inspections": "Edit" },

  async run(ctx, { inspectionId }) {
    const cancelled = await engine.cancelManualInspection(ctx.asSystem.pg, {
      inspectionId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (cancelled.error) {
      return ctx.error("rule", cancelled.error.message, cancelled.error);
    }
    return { id: cancelled.data.id };
  }
});

export const rejectInspection = defineServiceFn({
  // Shared with the `reject-inspection` posting MES sends.
  publish: true,
  title: "Reject a receipt or manual inspection lot, and open an issue for it",
  description: `Every tracked entity of the lot becomes Rejected and the lot Failed (ISO
9001:2015 §8.7). Only a Receipt or Manual lot: a Job Operation lot is
rejected from the shop floor. A non-tracked Inventory lot's value is written off through
\`post-nonconformance\` in the decision's transaction; when the write-off
fails the lot is not rejected. With \`createNcr\` false that is all
(\`issueId\` null). Otherwise an issue opens, of \`nonConformanceTypeId\`, else a
supplier or receiving issue type, else the first, at the receipt line's location, else the caller's default
location: its item's disposition row takes the lot quantity and Scrap, the
lot's entities and receipt line are linked to it, and its tasks are
created. The failed features, with their measured values against spec, and
the \`reason\` go in its description. A failure after the issue was inserted
deletes it again; the lot stays rejected. A repeated Reject on a Failed lot
posts nothing new and keeps the lot's NCR; it can still open a missing one.`,
  output: z
    .union([
      z.object({
        id: z.string(),
        issueId: z.null(),
        ncrOpened: z.null().optional()
      }),
      z.object({
        id: z.string(),
        issueId: z.string(),
        ncrOpened: z.boolean()
      }),
      z.object({
        id: z.string(),
        issueId: z.string(),
        ncrOpened: z.null().optional()
      })
    ])
    .nullable(),
  input: rejectInspectionInput,
  permission: { "quality.inspections": "Edit" },

  async run(ctx, { id, nonConformanceTypeId, createNcr, reason, requireOpen }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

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
        return ctx.error(
          "rule",
          decided.error.message || "Failed to reject lot",
          decided.error
        );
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
        if (posted instanceof CarbonError) {
          return ctx.error(
            posted.category,
            `The lot was not rejected: its inventory write-off could not post. ${posted.message}`,
            posted
          );
        }
      }
      return decided.data;
    });
    if (rejected.error) return rejected.error;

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
    if (opened instanceof CarbonError) {
      const raced = opened.category === "conflict" && (await existingNcr());
      if (raced) return { id, issueId: raced.nonConformanceId };
      return opened;
    }
    return { id, issueId: opened.issueId, ncrOpened: true };
  }
});
export const partialInspection = defineServiceFn({
  publish: true,
  title:
    "Close a receipt inspection lot as Partial: part of it passed, part failed",
  description: `Only a Receipt lot. For an untracked (Inventory) part, \`acceptedQuantity\`
is required (more than 0, less than the lot size) and so is an NCR: the rest
of the lot stays held, in the location's rejected storage unit when one is
set, until that NCR closes. For a serial part every unit that did not fail
is accepted, as on Accept, and the failed units move to the rejected
storage unit. A batch or non-inventory lot is accepted or rejected as a
whole. An NCR opens for the failed part when one is required or \`createNcr\`
is true, and its prerequisites are checked before the lot closes. The
accepted part can then be put away. A Partial lot refuses a second decision;
a Partial lot whose NCR failed to open gets the NCR when it is marked
partial again, and nothing else changes, unless its receipt was voided.`,
  output: z
    .union([
      z.object({
        id: z.string(),
        issueId: z.string(),
        ncrOpened: z.boolean()
      }),
      z.object({
        id: z.string(),
        issueId: z.string().nullable(),
        ncrOpened: z.null().optional()
      })
    ])
    .nullable(),
  input: z.object({
    id: z.string(),
    acceptedQuantity: z.number().min(0).nullish(),
    nonConformanceTypeId: z.string().nullish(),
    createNcr: z.boolean().default(true),
    reason: z.string().trim().max(2000).nullish()
  }),
  permission: { "quality.inspections": "Edit" },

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
      return ctx.error("internal", "Failed to read the inspection", lot.error);
    }
    if (!lot.data) {
      return ctx.error("notFound", "Inspection not found");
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
        return ctx.error(
          "internal",
          "Failed to read the lot's failed units",
          failed.error
        );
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
        return ctx.error(
          "internal",
          "Failed to read the lot's receipt",
          receipt.error
        );
      }
      if (receipt.data?.status === "Voided") {
        return ctx.error("rule", "This lot's receipt was voided.");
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
      if (missing) return ctx.error("rule", missing);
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
        return ctx.error(
          "rule",
          partial.error?.message ?? "Failed to mark the lot partial",
          partial.error
        );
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
        return ctx.error(
          "internal",
          "Lot marked partial, but failed to read its failed units",
          failed.error
        );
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
    if (opened instanceof CarbonError) {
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
        : ctx.error(
            opened.category,
            "Lot marked partial, but its NCR did not open. Use Open NCR.",
            opened
          );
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
  permission: { "quality.inspections": "Edit" },

  async run(ctx, { id }) {
    const accepted = await engine.dispositionInspection(ctx.asSystem.pg, {
      id,
      decision: "Accept",
      companyId: ctx.company.id,
      dispositionedBy: ctx.auditUserId,
      requireSource: ["Receipt", "Manual"]
    });
    if (accepted.error) {
      return ctx.error("rule", accepted.error.message, accepted.error);
    }
    return { id: accepted.data.id };
  }
});

/** Record a sample of an open lot, with its verdict or as Pending. */
export const recordInspectionSample = defineServiceFn({
  input: inspectionSampleValidator,
  permission: { "quality.inspections": "Edit" },

  async run(ctx, input) {
    const saved = await engine.upsertInspectionSample(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      inspectedBy: ctx.auditUserId
    });
    if (saved.error) {
      return ctx.error("rule", saved.error.message, saved.error);
    }
    return saved.data;
  }
});

/** Record one reading of a feature on a sample of an open lot. */
export const recordInspectionMeasurement = defineServiceFn({
  input: inspectionMeasurementValidator,
  permission: { "quality.inspections": "Edit" },

  async run(ctx, input) {
    const saved = await engine.upsertInspectionMeasurement(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (saved.error) {
      return ctx.error("rule", saved.error.message, saved.error);
    }
    return saved.data;
  }
});

/** Record the gauge used for one feature of a lot; no `gaugeId` clears it. */
export const setInspectionGauge = defineServiceFn({
  input: inspectionGaugeValidator,
  permission: { "quality.inspections": "Edit" },

  async run(ctx, { inspectionId, inspectionFeatureId, gaugeId }) {
    const saved = await engine.recordInspectionGauge(ctx.asSystem.pg, {
      inspectionId,
      inspectionFeatureId,
      gaugeId: gaugeId || null,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (saved.error) {
      return ctx.error("rule", saved.error.message, saved.error);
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
  permission: { "quality.inspections": "Edit" },

  async run(ctx, { inspectionId, inspectionDocumentId }) {
    const changed = await engine.changeInspectionDocument(ctx.asSystem.pg, {
      inspectionId,
      inspectionDocumentId: inspectionDocumentId ?? null,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (changed.error) {
      return ctx.error("rule", changed.error.message, changed.error);
    }
    return changed.data;
  }
});

// --- Inspection documents ---------------------------------------------------------

const emptyInspectionSave = { create: [], update: [], delete: [] };
export const saveInspectionDocument = defineServiceFn({
  publish: true,
  title:
    "Save an inspection plan's characteristics and balloons in one transaction",
  description: `\`features\` and \`balloons\` are create / update / delete sets. \`balloons\` may
be the legacy shape (balloons carrying their characteristic), which needs
\`anchors\` and is translated into features and balloon geometry; \`anchors\`
alone is translated the same way. Persisted balloon ids sent where a
characteristic id belongs are mapped to their characteristic. The default
sampling rule (\`samplingDefault\`) is saved first: a failure after the
features were created would leave the editor holding temporary ids, and
its retry would create them twice. \`parameters\`, when sent, is the plan's
whole parameter list in order: rows not in it are deleted. Returns the
saved rows and the maps from temporary to persisted ids.`,
  output: z.object({
    success: z.boolean(),
    featureIdMap: z.record(z.string(), z.string()),
    balloonAnchorIdMap: z.record(z.string(), z.string()),
    features: z.array(z.record(z.string(), z.unknown())),
    anchors: z.array(z.record(z.string(), z.unknown())),
    balloons: z.array(z.record(z.string(), z.unknown())),
    parameters: z
      .array(
        z.object({
          id: z.string(),
          key: z.string(),
          sortOrder: z.number(),
          value: z.string()
        })
      )
      .nullable()
  }),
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
  permission: { "quality.inspectionPlans": "Edit" },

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
      return ctx.error(
        "validation",
        "The drawing must be a file in this company's storage"
      );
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
        return ctx.error(
          "validation",
          "Legacy balloons payload requires anchors"
        );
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
        return ctx.error(
          "internal",
          "Failed to save default sampling",
          sampling.error
        );
      }
    }

    // The whole list, so the editor's retry after a later failure writes it
    // again unchanged.
    let parameters: Awaited<
      ReturnType<typeof service.replaceInspectionDocumentParameters>
    > | null = null;
    if (input.parameters) {
      try {
        parameters = await service.replaceInspectionDocumentParameters(
          ctx.asSystem.pg,
          {
            inspectionDocumentId: id,
            companyId,
            userId: ctx.auditUserId,
            parameters: input.parameters
          }
        );
      } catch (err) {
        return ctx.error("internal", "Failed to save parameters", err);
      }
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
      return ctx.error(
        "rule",
        service.rpcErrorMessage(saved.error, "Failed to save inspection plan"),
        saved.error
      );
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

export const setInspectionDocumentName = defineServiceFn({
  publish: true,
  title: "Set an inspection plan's name; an empty one clears it",
  output: z.object({
    id: z.string()
  }),
  input: z.object({ id: z.string(), name: z.string().nullish() }),
  permission: { "quality.inspectionPlans": "Edit" },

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
      return ctx.error(
        "internal",
        "Failed to update the inspection name",
        updated.error
      );
    }
    if (updated.data.length === 0) {
      return service.inspectionDocumentWriteRefusal(ctx, id);
    }
    return { id };
  }
});

export const setInspectionDocumentWorkInstruction = defineServiceFn({
  publish: true,
  title:
    "Set an inspection plan's work instructions: the rich text the inspector reads on every lot of the plan",
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z.string(),
    workInstruction: optionalTiptapDoc.describe(
      "Markdown or a Tiptap document; `{}` or an empty string clears it."
    )
  }),
  permission: { "quality.inspectionPlans": "Edit" },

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
      return ctx.error(
        "internal",
        "Failed to update the work instructions",
        updated.error
      );
    }
    if (updated.data.length === 0) {
      return service.inspectionDocumentWriteRefusal(ctx, id);
    }
    return { id };
  }
});

export const attachInspectionDocumentModel = defineServiceFn({
  publish: true,
  title: "Attach a CAD model to an inspection plan that has no drawing",
  description: `Stage the file first (\`items_createModelUploadUrl\`), then pass its
\`modelId\` and \`path\`. Records the model upload, which starts its
processing, and points the plan at it, so the editor and every lot show the
model where a PDF drawing would be. Refused when the plan already has a PDF
drawing or a model.`,
  output: z.object({
    id: z.string(),
    modelUploadId: z.string()
  }),
  input: z.object({
    id: z.string(),
    modelId: z
      .string()
      .min(1)
      .describe("The staged model's id (the file name without extension)."),
    path: z
      .string()
      .min(1)
      .describe("Where the model was staged in `temp-staging`."),
    name: z.string().min(1),
    size: z.number().nonnegative()
  }),
  permission: { "quality.inspectionPlans": "Edit" },

  async run(ctx, { id, modelId, path, name, size }) {
    // The path comes from the caller: it must be the one minted for this
    // model, inside this tenant's storage prefix.
    if (!isModelUploadPath(ctx.company.id, modelId, path)) {
      return ctx.error("rule", "Failed to record the model", {
        message: "Invalid model path"
      });
    }

    // A quality user need not hold parts permissions, and the model belongs to
    // the plan, not to a part: it is recorded as the system, linked to nothing,
    // in the transaction that claims the plan.
    let attached: Awaited<
      ReturnType<typeof service.attachModelToInspectionDocument>
    >;
    try {
      attached = await service.attachModelToInspectionDocument(
        ctx.asSystem.pg,
        {
          id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          modelId,
          path,
          name,
          size
        }
      );
    } catch (error) {
      return ctx.error("internal", "Failed to attach the model", error);
    }
    if (!attached.ok) {
      switch (attached.reason) {
        case "notFound":
          return ctx.error(
            "notFound",
            "The inspection plan could not be found"
          );
        case "locked":
          return ctx.error(
            "rule",
            `This inspection plan version is ${attached.status}. Make a new version to change it.`
          );
        case "hasDrawing":
          return ctx.error(
            "rule",
            "This inspection plan already has a drawing or a model"
          );
      }
    }
    return { id, modelUploadId: modelId };
  }
});

export const updateQualityDocumentField = defineServiceFn({
  publish: true,
  title: "Set one field on one or more quality documents",
  description: `\`name\` and \`content\` are written as given; \`tags\` takes the full list.
\`status\` Active publishes a Draft or Archived document, unless an approval
rule applies: then each one opens an approval request (its approvers are
notified) and waits in Draft — an Archived one moves back to Draft — until
it is approved. \`status\` Archived or Draft withdraws a pending request
first; sending one back to Draft is a withdrawal only its requester or an
approver may make.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum(["name", "content", "status", "tags"]),
    value: z.union([z.string(), z.array(z.string())]).nullish()
  }),
  permission: { "quality.qualityDocuments": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const audit = {
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    };
    const written = (result: { error: unknown }) =>
      result.error
        ? ctx.error("internal", "Failed to update the document", result.error)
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
      return ctx.error("validation", "Invalid form data");
    }

    if (field === "name" || field === "content") {
      return written(
        await client
          .from("qualityDocument")
          .update(unchecked({ [field]: value, ...audit }))
          .in("id", ids)
          .eq("companyId", companyId)
      );
    }

    const status = value as (typeof qualityDocumentStatus)[number];
    if (!qualityDocumentStatus.includes(status)) {
      return ctx.error("validation", "Invalid status");
    }
    // These documents drive service-role approval writes below — this
    // company's documents only.
    const documents = await client
      .from("qualityDocument")
      .select("id, status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (documents.error) {
      return ctx.error(
        "internal",
        "Failed to load the documents",
        documents.error
      );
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
        return ctx.error("rule", cancelled.error.message, cancelled.error);
      }
    }
    return written(
      await client
        .from("qualityDocument")
        .update({ status, ...audit })
        .in("id", ids)
        .eq("companyId", companyId)
    );
  }
});
export const decideQualityDocumentApproval = defineServiceFn({
  publish: true,
  title: "Approve or reject a quality document's pending approval request",
  description: `Only an approver under the document's rule may decide. Approving makes the
document Active; rejecting leaves it in Draft. The requester is notified
when someone else decided.`,
  output: z.object({
    qualityDocumentId: z.string(),
    decision: z.enum(["Approved", "Rejected"])
  }),
  input: approvalDecisionValidator.extend({ qualityDocumentId: z.string() }),
  permission: { "quality.qualityDocuments": "Edit" },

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
      return ctx.error(
        result.error.code === "not-found"
          ? "notFound"
          : result.error.code === "forbidden"
            ? "forbidden"
            : "internal",
        result.error.message
      );
    }

    if (result.requestedBy !== userId) {
      await trigger("notify", {
        event:
          decision === "Approved"
            ? NotificationEvent.ApprovalApproved
            : NotificationEvent.ApprovalRejected,
        companyId,
        documentId: qualityDocumentId,
        documentType: "qualityDocument",
        recipient: { type: "user", userId: result.requestedBy },
        from: userId
      }).catch((e) =>
        logger.error("Failed to trigger approval decision notification", {
          companyId,
          documentId: qualityDocumentId,
          error: e
        })
      );
    }
    return { qualityDocumentId, decision };
  }
});
export const seedQualityDocuments = defineServiceFn({
  publish: true,
  title:
    "Load Carbon's template quality documents (the QMS procedures) into a company that has none, with the company's name filled in",
  description: "Refused once the company has any quality document.",
  output: z.object({
    count: z.number()
  }),
  input: z.object({}),
  permission: { "quality.qualityDocuments": "Create" },

  async run(ctx) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const [current, company] = await Promise.all([
      client.from("qualityDocument").select("id").eq("companyId", companyId),
      client.from("company").select("name").eq("id", companyId).single()
    ]);
    if (current.error) {
      return ctx.error("internal", current.error.message, current.error);
    }
    if (current.data.length > 0) {
      return ctx.error("rule", "Documents already exist");
    }
    if (company.error || !company.data) {
      return ctx.error("notFound", "Company not found");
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
      return ctx.error("internal", inserted.error.message, inserted.error);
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
  permission: { "quality.issueWorkflows": "Edit" },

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
      return ctx.error("internal", "Failed to update the workflow", error);
    }
    return { ids };
  }
});

// --- Risks ----------------------------------------------------------------------

const riskInput = riskRegisterValidator
  .omit({ id: true, notes: true, severity: true, likelihood: true })
  .extend({
    notes: optionalTiptapDoc.describe(
      "The notes: Markdown, or a Tiptap document."
    ),
    // The form's ratings; the table checks the same range.
    severity: z.number().int().min(1).max(5).describe("1 (lowest) to 5."),
    likelihood: z.number().int().min(1).max(5).describe("1 (lowest) to 5.")
  });
export const createRisk = defineServiceFn({
  publish: true,
  title: "Record a risk or an opportunity",
  description: `As the New Risk form does. Any employee of the company may (the register's
row-level security); an API key needs Create on quality.risks. It is assigned to
\`assignee\`, which must be an active employee of the company, or to the
caller; a named assignee is notified. The item and the record \`sourceId\`
names must be the company's. Returns the new risk's id.`,
  output: z.object({
    id: z.string()
  }),
  input: riskInput,
  // Any employee may record a risk, so the gate is company membership.
  permission: "employee",

  async run(ctx, input) {
    const keyRefused = refuseKeyWithout(ctx, { "quality.risks": "Create" });
    if (keyRefused) return keyRefused;
    // The form picks from the company's employees; the column takes any user.
    if (
      input.assignee &&
      !(await isActiveCompanyEmployee(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.assignee
      ))
    ) {
      return ctx.error("rule", "Choose an employee of this company");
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
      return ctx.error("internal", "Failed to create risk", result.error);
    }
    if (input.assignee) {
      await service.notifyRiskAssignee(ctx, result.data.id, input.assignee);
    }
    return { id: result.data.id };
  }
});

export const updateRisk = defineServiceFn({
  publish: true,
  title: "Change a risk or an opportunity",
  description: `As the risk's edit form does. A new assignee must be an active employee of
the company, and is notified; an unchanged assignee is kept as it is. A
changed item or source record must be the company's. Notes left out keep
their value.`,
  output: z.object({
    id: z.string()
  }),
  input: riskInput.extend({ id: z.string() }),
  permission: { "quality.risks": "Edit" },

  async run(ctx, { id, assignee, notes, ...input }) {
    const client = ctx.asCaller.supabase;
    const previous = unwrap(ctx, await service.getRisk(client, id));
    if (previous instanceof CarbonError) return previous;
    if (!previous) return ctx.error("notFound", "The risk could not be found");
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
      return ctx.error("rule", "Choose an employee of this company");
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
      return ctx.error("internal", "Failed to update risk", result.error);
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
      return ctx.error(
        "internal",
        "Failed to update task status",
        update.error
      );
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
      return ctx.error("internal", "Failed to update content", update.error);
    }
    return { taskId };
  }
});
export const activateGauge = defineServiceFn({
  publish: true,
  title: "Activate gauge",
  output: z.array(rows.gauges.pick({ id: true }).meta({ table: "gauge" })),
  input: z.looseObject({ gaugeId: z.string() }),
  // The route gated on delete; the write runs under the update policy.
  permission: { "quality.gauges": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.activateGauge(ctx.asCaller.supabase, input.gaugeId as never)
    );
  }
});

export const deactivateGauge = defineServiceFn({
  publish: true,
  title: "Deactivate gauge",
  output: z.array(rows.gauges.pick({ id: true }).meta({ table: "gauge" })),
  input: z.looseObject({ gaugeId: z.string() }),
  // The route gated on delete; the write runs under the update policy.
  permission: { "quality.gauges": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deactivateGauge(
        ctx.asCaller.supabase,
        input.gaugeId as never
      )
    );
  }
});

export const deleteGauge = defineServiceFn({
  publish: "destructive",
  title: "Delete gauge",
  output: z.array(rows.gauges.pick({ id: true }).meta({ table: "gauge" })),
  input: z.looseObject({ gaugeId: z.string() }),
  permission: { "quality.gauges": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGauge(ctx.asCaller.supabase, input.gaugeId as never)
    );
  }
});

export const deleteGaugeCalibrationRecord = defineServiceFn({
  publish: "destructive",
  title: "Delete gauge calibration record",
  output: z.array(
    rows.gaugeCalibrationRecord
      .pick({ id: true })
      .meta({ table: "gaugeCalibrationRecord" })
  ),
  input: z.looseObject({ gaugeCalibrationRecordId: z.string() }),
  permission: { "quality.records": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGaugeCalibrationRecord(
        ctx.asCaller.supabase,
        input.gaugeCalibrationRecordId as never
      )
    );
  }
});

export const deleteGaugeType = defineServiceFn({
  publish: "destructive",
  title: "Delete gauge type",
  output: z.array(
    rows.gaugeType.pick({ id: true }).meta({ table: "gaugeType" })
  ),
  input: z.looseObject({ gaugeTypeId: z.string() }),
  permission: { "quality.gaugeTypes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGaugeType(
        ctx.asCaller.supabase,
        input.gaugeTypeId as never
      )
    );
  }
});

export const deleteIssue = defineServiceFn({
  publish: "destructive",
  title: "Delete issue",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: { "quality.issues": "Full" },
  async run(ctx, input) {
    return unwrap(ctx, await service.deleteIssue(ctx, input.nonConformanceId));
  }
});

export const deleteIssueAssociation = defineServiceFn({
  publish: "destructive",
  title: "Delete issue association",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({
    type: z.enum(nonConformanceAssociationType),
    associationId: z.string()
  }),
  permission: { "quality.issues": "Full" },
  async run(ctx, input) {
    const result = await service.deleteIssueAssociation(
      ctx,
      input.type,
      input.associationId
    );
    if (result.error) return ctx.error("rule", result.error.message);
    return result;
  }
});

export const deleteIssueType = defineServiceFn({
  publish: "destructive",
  title: "Delete issue type",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({ nonConformanceTypeId: z.string() }),
  permission: { "quality.issueTypes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteIssueType(
        ctx.asCaller.supabase,
        input.nonConformanceTypeId as never
      )
    );
  }
});

export const deleteIssueWorkflow = defineServiceFn({
  publish: "destructive",
  title: "Delete issue workflow",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({ nonConformanceWorkflowId: z.string() }),
  permission: { "quality.issueWorkflows": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteIssueWorkflow(
        ctx.asCaller.supabase,
        input.nonConformanceWorkflowId as never
      )
    );
  }
});

export const deleteRequiredAction = defineServiceFn({
  publish: "destructive",
  title: "Delete required action",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({ requiredActionId: z.string() }),
  permission: { "quality.actionTypes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRequiredAction(
        ctx.asCaller.supabase,
        input.requiredActionId as never
      )
    );
  }
});

export const deleteQualityDocument = defineServiceFn({
  publish: "destructive",
  title: "Delete quality document",
  output: z.array(
    rows.qualityDocument.pick({ id: true }).meta({ table: "qualityDocument" })
  ),
  input: z.looseObject({ qualityDocumentId: z.string() }),
  permission: { "quality.qualityDocuments": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQualityDocument(
        ctx.asCaller.supabase,
        input.qualityDocumentId as never
      )
    );
  }
});

export const deleteRisk = defineServiceFn({
  publish: "destructive",
  title: "Delete risk",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({ riskId: z.string() }),
  permission: { "quality.risks": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRisk(ctx.asCaller.supabase, input.riskId as never)
    );
  }
});

export const getIssueFromExternalLink = defineServiceFn({
  publish: "read",
  title: "Get issue from external link",
  output: z.object({
    companyId: z.string(),
    createdAt: z.string(),
    createdBy: z.string(),
    externalLinkId: z.string().nullable(),
    id: z.string(),
    nonConformanceId: z.string(),
    supplierId: z.string(),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable(),
    nonConformance: z.object({
      approvalRequirements: z.array(z.literal("MRB")).nullable(),
      assignee: z.string().nullable(),
      closeDate: z.string().nullable(),
      companyId: z.string().nullable(),
      content: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ]),
      createdAt: z.string(),
      createdBy: z.string(),
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ]),
      description: z.string().nullable(),
      dueDate: z.string().nullable(),
      id: z.string(),
      locationId: z.string(),
      name: z.string(),
      nonConformanceId: z.string(),
      nonConformanceTypeId: z.string(),
      nonConformanceWorkflowId: z.string().nullable(),
      openDate: z.string(),
      priority: z.enum(["Critical", "High", "Low", "Medium"]).nullable(),
      quantity: z.number(),
      requiredActionIds: z.array(z.string()).nullable(),
      source: z.enum(["External", "Internal"]),
      status: z.enum(["Closed", "In Progress", "Registered"]),
      tags: z.array(z.string()).nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
  }),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueFromExternalLink(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const getGauge = defineServiceFn({
  publish: "read",
  title: "Get gauge",
  output: rows.gauges
    .pick({
      calibrationIntervalInMonths: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      dateAcquired: true,
      description: true,
      gaugeCalibrationStatus: true,
      gaugeCalibrationStatusWithDueDate: true,
      gaugeId: true,
      gaugeRole: true,
      gaugeStatus: true,
      gaugeTypeId: true,
      id: true,
      lastCalibrationDate: true,
      lastCalibrationStatus: true,
      locationId: true,
      manufacturer: true,
      modelNumber: true,
      nextCalibrationDate: true,
      serialNumber: true,
      storageUnitId: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "gauge" }),
  input: z.looseObject({ gaugeId: z.string() }),
  permission: { "quality.gauges": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGauge(ctx.asCaller.supabase, input.gaugeId as never)
    );
  }
});

export const getGauges = defineServiceFn({
  publish: "read",
  title: "Get gauges",
  output: z
    .array(
      rows.gauges
        .pick({
          calibrationIntervalInMonths: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          dateAcquired: true,
          description: true,
          gaugeCalibrationStatus: true,
          gaugeCalibrationStatusWithDueDate: true,
          gaugeId: true,
          gaugeRole: true,
          gaugeStatus: true,
          gaugeTypeId: true,
          id: true,
          lastCalibrationDate: true,
          lastCalibrationStatus: true,
          locationId: true,
          manufacturer: true,
          modelNumber: true,
          nextCalibrationDate: true,
          serialNumber: true,
          storageUnitId: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "gauge" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.gauges": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGauges(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getGaugesList = defineServiceFn({
  publish: "read",
  title: "Get gauges list",
  output: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      gaugeId: z.string(),
      description: z.string()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "quality.gauges": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getGaugesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getGaugeCalibrationRecord = defineServiceFn({
  publish: "read",
  title: "Get gauge calibration record",
  output: rows.gaugeCalibrationRecords
    .pick({
      approvedBy: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      dateCalibrated: true,
      description: true,
      gaugeId: true,
      gaugeReadableId: true,
      gaugeTypeId: true,
      humidity: true,
      id: true,
      inspectionStatus: true,
      measurementStandard: true,
      requiresAction: true,
      requiresAdjustment: true,
      requiresRepair: true,
      supplierId: true,
      temperature: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      calibrationAttempts: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      notes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "gaugeCalibrationRecord" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.records": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGaugeCalibrationRecord(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const getGaugeCalibrationRecords = defineServiceFn({
  publish: "read",
  title: "Get gauge calibration records",
  output: z
    .array(
      rows.gaugeCalibrationRecords
        .pick({
          approvedBy: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          dateCalibrated: true,
          description: true,
          gaugeId: true,
          gaugeReadableId: true,
          gaugeTypeId: true,
          humidity: true,
          id: true,
          inspectionStatus: true,
          measurementStandard: true,
          requiresAction: true,
          requiresAdjustment: true,
          requiresRepair: true,
          supplierId: true,
          temperature: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          calibrationAttempts: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          notes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "gaugeCalibrationRecord" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.records": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGaugeCalibrationRecords(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getGaugeCalibrationRecordsByGaugeId = defineServiceFn({
  publish: "read",
  title: "Get gauge calibration records by gauge id",
  output: z.array(
    rows.gaugeCalibrationRecords
      .pick({
        approvedBy: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        dateCalibrated: true,
        description: true,
        gaugeId: true,
        gaugeReadableId: true,
        gaugeTypeId: true,
        humidity: true,
        id: true,
        inspectionStatus: true,
        measurementStandard: true,
        requiresAction: true,
        requiresAdjustment: true,
        requiresRepair: true,
        supplierId: true,
        temperature: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        calibrationAttempts: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        notes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "gaugeCalibrationRecord" })
  ),
  input: z.looseObject({ gaugeId: z.string() }),
  permission: { "quality.records": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGaugeCalibrationRecordsByGaugeId(
        ctx.asCaller.supabase,
        input.gaugeId as never
      )
    );
  }
});

export const getGaugeTypesList = defineServiceFn({
  publish: "read",
  title: "Get gauge types list",
  output: z.array(
    rows.gaugeType.pick({ id: true, name: true }).meta({ table: "gaugeType" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getGaugeTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getGaugeType = defineServiceFn({
  publish: "read",
  title: "Get gauge type",
  output: rows.gaugeType,
  input: z.looseObject({ gaugeTypeId: z.string() }),
  permission: { "quality.gaugeTypes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGaugeType(
        ctx.asCaller.supabase,
        input.gaugeTypeId as never
      )
    );
  }
});

export const getGaugeTypes = defineServiceFn({
  publish: "read",
  title: "Get gauge types",
  output: z.array(rows.gaugeType).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.gaugeTypes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGaugeTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getIssue = defineServiceFn({
  publish: "read",
  title: "Get issue",
  output: z.object({
    approvalRequirements: z.array(z.literal("MRB")).nullable(),
    assignee: z.string().nullable(),
    closeDate: z.string().nullable(),
    companyId: z.string().nullable(),
    content: z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(z.string(), z.unknown()),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.array(
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.null()
    ]),
    createdAt: z.string(),
    createdBy: z.string(),
    customFields: z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(z.string(), z.unknown()),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.array(
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.null()
    ]),
    description: z.string().nullable(),
    dueDate: z.string().nullable(),
    id: z.string(),
    locationId: z.string(),
    name: z.string(),
    nonConformanceId: z.string(),
    nonConformanceTypeId: z.string(),
    nonConformanceWorkflowId: z.string().nullable(),
    openDate: z.string(),
    priority: z.enum(["Critical", "High", "Low", "Medium"]).nullable(),
    quantity: z.number(),
    requiredActionIds: z.array(z.string()).nullable(),
    source: z.enum(["External", "Internal"]),
    status: z.enum(["Closed", "In Progress", "Registered"]),
    tags: z.array(z.string()).nullable(),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable()
  }),
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssue(
        ctx.asCaller.supabase,
        input.nonConformanceId as never
      )
    );
  }
});

export const getIssues = defineServiceFn({
  publish: "read",
  title: "Get issues",
  output: z
    .array(
      rows.issues
        .pick({
          approvalRequirements: true,
          assignee: true,
          closeDate: true,
          companyId: true,
          containmentStatus: true,
          createdAt: true,
          createdBy: true,
          description: true,
          dueDate: true,
          id: true,
          items: true,
          locationId: true,
          name: true,
          nonConformanceId: true,
          nonConformanceTypeId: true,
          nonConformanceWorkflowId: true,
          openDate: true,
          priority: true,
          quantity: true,
          requiredActionIds: true,
          source: true,
          status: true,
          tags: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          content: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "nonConformance" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIssues(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getIssueWorkflow = defineServiceFn({
  publish: "read",
  title: "Get issue workflow",
  output: rows.nonConformanceWorkflow,
  input: z.looseObject({ nonConformanceWorkflowId: z.string() }),
  permission: { "quality.issueWorkflows": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueWorkflow(
        ctx.asCaller.supabase,
        input.nonConformanceWorkflowId as never
      )
    );
  }
});

export const getIssueActionTasks = defineServiceFn({
  publish: "read",
  title: "Get issue action tasks",
  output: z.array(
    z.object({
      linearIssue: z.record(z.string(), z.unknown()).nullable(),
      jiraIssue: z.record(z.string(), z.unknown()).nullable(),
      actionTypeId: z.string().nullable(),
      assignee: z.string().nullable(),
      companyId: z.string(),
      completedDate: z.string().nullable(),
      createdAt: z.string(),
      createdBy: z.string(),
      dueDate: z.string().nullable(),
      id: z.string(),
      nonConformanceId: z.string(),
      notes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ]),
      sortOrder: z.number(),
      status: z.enum(["Completed", "In Progress", "Pending", "Skipped"]),
      supplierId: z.string().nullable(),
      tags: z.array(z.string()).nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      name: z.string().nullable(),
      nonConformanceActionProcess: z.array(
        z.object({
          processId: z.string(),
          name: z.string()
        })
      ),
      supplier: z
        .object({
          name: z.string()
        })
        .nullable()
    })
  ),
  input: z.looseObject({ id: z.string(), supplierId: z.string().optional() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueActionTasks(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id,
        input.supplierId as never
      )
    );
  }
});

export const getIssueApprovalTasks = defineServiceFn({
  publish: "read",
  title: "Get issue approval tasks",
  output: z.array(rows.nonConformanceApprovalTask),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueApprovalTasks(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getIssueItems = defineServiceFn({
  publish: "read",
  title: "Get issue items",
  output: z.array(
    rows.item
      .pick({
        createdAt: true,
        createdBy: true,
        id: true,
        updatedAt: true,
        updatedBy: true,
        name: true
      })
      .extend({
        companyId: z.string(),
        disposition: z
          .enum([
            "Conditional Acceptance",
            "Deviation Accepted",
            "Hold",
            "No Action Required",
            "Pending",
            "Quarantine",
            "Repair",
            "Return to Customer",
            "Return to Supplier",
            "Rework",
            "Scrap",
            "Use As Is"
          ])
          .nullable(),
        itemId: z.string(),
        nonConformanceId: z.string(),
        quantity: z.number()
      })
      .meta({ table: "item" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueItems(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getIssueAssociations = defineServiceFn({
  publish: "read",
  title: "Get issue associations",
  output: z.object({
    items: z.unknown(),
    jobOperations: z.array(
      z.object({
        type: z.string(),
        id: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    purchaseOrderLines: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    salesOrderLines: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    shipmentLines: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    receiptLines: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    salesReturnOrderLines: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    purchaseReturnOrderLines: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    trackedEntities: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    customers: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    suppliers: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        documentId: z.string(),
        documentLineId: z.string(),
        documentReadableId: z.string()
      })
    ),
    inspections: z.unknown()
  }),
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return await service.getIssueAssociations(
      ctx.asCaller.supabase,
      input.nonConformanceId as never,
      ctx.company.id
    );
  }
});

export const getIssueReviewers = defineServiceFn({
  publish: "read",
  title: "Get issue reviewers",
  output: z.array(rows.nonConformanceReviewer),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueReviewers(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getIssueSuppliers = defineServiceFn({
  publish: "read",
  title: "Get issue suppliers",
  output: z.array(
    z.object({
      supplierId: z.string(),
      externalLinkId: z.string().nullable()
    })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.issues": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueSuppliers(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getIssueType = defineServiceFn({
  publish: "read",
  title: "Get issue type",
  output: rows.gaugeType,
  input: z.looseObject({ nonConformanceTypeId: z.string() }),
  permission: { "quality.issueTypes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueType(
        ctx.asCaller.supabase,
        input.nonConformanceTypeId as never
      )
    );
  }
});

export const getIssueTypeByName = defineServiceFn({
  publish: "read",
  title: "Get issue type by name",
  output: z.object({
    id: z.string()
  }),
  input: z.looseObject({ name: z.string(), excludeId: z.string().optional() }),
  permission: { "quality.issueTypes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIssueTypeByName(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.name as never,
        input.excludeId as never
      )
    );
  }
});

export const getIssueTypes = defineServiceFn({
  publish: "read",
  title: "Get issue types",
  output: z.array(rows.gaugeType).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.issueTypes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIssueTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getIssueWorkflows = defineServiceFn({
  publish: "read",
  title: "Get issue workflows",
  output: z.array(rows.nonConformanceWorkflow).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.issueWorkflows": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIssueWorkflows(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getIssueWorkflowsList = defineServiceFn({
  publish: "read",
  title: "Get issue workflows list",
  output: z.array(rows.nonConformanceWorkflow),
  input: z.record(z.string(), z.unknown()),
  permission: { "quality.issues": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getIssueWorkflowsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getIssueTypesList = defineServiceFn({
  publish: "read",
  title: "Get issue types list",
  output: z.array(
    z.object({
      id: z.string(),
      name: z.string()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getIssueTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getQualityActions = defineServiceFn({
  publish: "read",
  title: "Get quality actions",
  output: z
    .array(
      rows.qualityActions
        .pick({
          actionType: true,
          actionTypeId: true,
          assignee: true,
          companyId: true,
          completedDate: true,
          createdAt: true,
          createdBy: true,
          dueDate: true,
          id: true,
          items: true,
          nonConformanceCloseDate: true,
          nonConformanceDueDate: true,
          nonConformanceId: true,
          nonConformanceName: true,
          nonConformanceOpenDate: true,
          nonConformanceStatus: true,
          nonConformanceTypeName: true,
          readableNonConformanceId: true,
          sortOrder: true,
          status: true,
          tags: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          notes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "nonConformanceActionTask" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.actions": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getQualityActions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getQualityDocument = defineServiceFn({
  publish: "read",
  title: "Get quality document",
  output: rows.qualityDocument
    .pick({
      assignee: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      description: true,
      id: true,
      name: true,
      status: true,
      tags: true,
      updatedAt: true,
      updatedBy: true,
      version: true
    })
    .extend({
      content: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      qualityDocumentStep: z.array(
        z.object({
          companyId: z.string().nullable(),
          createdAt: z.string(),
          createdBy: z.string(),
          description: z.string().nullable(),
          fileTypes: z.array(z.string()).nullable(),
          id: z.string(),
          listValues: z.array(z.string()).nullable(),
          maxValue: z.number().nullable(),
          minValue: z.number().nullable(),
          name: z.string(),
          qualityDocumentId: z.string(),
          required: z.boolean().nullable(),
          sortOrder: z.number(),
          type: z.enum([
            "Checkbox",
            "File",
            "Inspection",
            "List",
            "Measurement",
            "Person",
            "Task",
            "Timestamp",
            "Value"
          ]),
          unitOfMeasureCode: z.string().nullable(),
          updatedAt: z.string().nullable(),
          updatedBy: z.string().nullable()
        })
      )
    })
    .meta({ table: "qualityDocument" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.qualityDocuments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQualityDocument(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getQualityDocumentVersions = defineServiceFn({
  publish: "read",
  title: "Get quality document versions",
  output: z.array(
    rows.qualityDocument
      .pick({
        assignee: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        description: true,
        id: true,
        name: true,
        status: true,
        tags: true,
        updatedAt: true,
        updatedBy: true,
        version: true
      })
      .extend({
        content: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "qualityDocument" })
  ),
  input: z.looseObject({ name: z.string(), version: z.number() }),
  permission: { "quality.qualityDocuments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQualityDocumentVersions(
        ctx.asCaller.supabase,
        payload(ctx, input).build() as never,
        ctx.company.id
      )
    );
  }
});

export const getQualityDocuments = defineServiceFn({
  publish: "read",
  title: "Get quality documents",
  output: z
    .array(
      rows.qualityDocuments
        .pick({
          assignee: true,
          companyId: true,
          id: true,
          name: true,
          status: true,
          tags: true,
          version: true
        })
        .extend({
          versions: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "qualityDocument" })
    )
    .nullable(),
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: { "quality.qualityDocuments": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getQualityDocuments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getQualityFiles = defineServiceFn({
  publish: "read",
  title: "Get quality files",
  output: z.array(
    z.object({
      name: z.string(),
      id: z.string().nullable(),
      updated_at: z.string().nullable(),
      created_at: z.string().nullable(),
      last_accessed_at: z.string().nullable(),
      metadata: z
        .object({
          eTag: z.string(),
          size: z.number(),
          mimetype: z.string(),
          cacheControl: z.string(),
          lastModified: z.string(),
          contentLength: z.number(),
          httpStatusCode: z.number()
        })
        .nullable(),
      bucket_id: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      buckets: z
        .object({
          id: z.string(),
          type: z
            .union([
              z.unknown(),
              z.literal("STANDARD"),
              z.literal("ANALYTICS"),
              z.null()
            ])
            .optional(),
          name: z.string(),
          owner: z.string(),
          file_size_limit: z.number().nullable().optional(),
          allowed_mime_types: z.array(z.string()).nullable().optional(),
          created_at: z.string(),
          updated_at: z.string(),
          public: z.boolean(),
          versioning_status: z
            .enum(["DISABLED", "ENABLED", "SUSPENDED"])
            .nullable()
            .optional()
        })
        .nullable()
        .optional(),
      version: z.string().nullable().optional(),
      archived_at: z.string().nullable().optional(),
      is_delete_marker: z.boolean().nullable().optional(),
      is_versioned: z.boolean().nullable().optional()
    })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.records": "View" },
  async run(ctx, input) {
    return await service.getQualityFiles(
      ctx.asCaller.supabase,
      input.id as never,
      ctx.company.id
    );
  }
});

export const getRequiredActionsList = defineServiceFn({
  publish: "read",
  title: "Get required actions list",
  output: z.array(
    z.object({
      id: z.string(),
      name: z.string()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "quality.actionTypes": "View" },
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

export const getRequiredActions = defineServiceFn({
  publish: "read",
  title: "Get required actions",
  output: z.array(rows.nonConformanceRequiredAction).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "quality.actionTypes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getRequiredActions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getRequiredAction = defineServiceFn({
  publish: "read",
  title: "Get required action",
  output: rows.nonConformanceRequiredAction,
  input: z.looseObject({ requiredActionId: z.string() }),
  permission: { "quality.actionTypes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRequiredAction(
        ctx.asCaller.supabase,
        input.requiredActionId as never
      )
    );
  }
});

export const getRisk = defineServiceFn({
  publish: "read",
  title: "Get risk",
  output: z.object({
    assignee: z.string().nullable(),
    companyId: z.string(),
    createdAt: z.string(),
    createdBy: z.string().nullable(),
    description: z.string().nullable(),
    id: z.string(),
    itemId: z.string().nullable(),
    likelihood: z.number().nullable(),
    notes: z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(z.string(), z.unknown()),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.array(
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.null()
    ]),
    severity: z.number().nullable(),
    source: z.enum([
      "Customer",
      "General",
      "Item",
      "Job",
      "Quote Line",
      "Supplier",
      "Work Center"
    ]),
    sourceId: z.string().nullable(),
    status: z.enum(["Accepted", "Closed", "In Review", "Mitigating", "Open"]),
    title: z.string(),
    type: z.enum(["Opportunity", "Risk"]),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable()
  }),
  input: z.looseObject({ riskId: z.string() }),
  permission: { "quality.risks": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRisk(ctx.asCaller.supabase, input.riskId as never)
    );
  }
});

export const getRisks = defineServiceFn({
  publish: "read",
  title: "Get risks",
  output: z
    .array(
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        description: z.string().nullable(),
        id: z.string().nullable(),
        itemId: z.string().nullable(),
        likelihood: z.number().nullable(),
        notes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        severity: z.number().nullable(),
        source: z
          .enum([
            "Customer",
            "General",
            "Item",
            "Job",
            "Quote Line",
            "Supplier",
            "Work Center"
          ])
          .nullable(),
        sourceId: z.string().nullable(),
        status: z
          .enum(["Accepted", "Closed", "In Review", "Mitigating", "Open"])
          .nullable(),
        title: z.string().nullable(),
        type: z.enum(["Opportunity", "Risk"]).nullable(),
        updatedAt: z.string().nullable(),
        workCenterId: z.string().nullable(),
        workCenterName: z.string().nullable()
      })
    )
    .nullable(),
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
  permission: { "quality.risks": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getRisks(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const insertIssueReviewer = defineServiceFn({
  publish: true,
  title: "Insert issue reviewer",
  output: z.object({
    id: z.string()
  }),
  input: z.looseObject({
    title: z.string().min(1),
    nonConformanceId: z.string()
  }),
  permission: { "quality.issues": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertIssueReviewer(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const updateIssueActionProcesses = defineServiceFn({
  publish: "destructive",
  title: "Update issue action processes",
  output: z.null(),
  input: z.looseObject({
    actionTaskId: z.string(),
    processIds: z.array(z.string())
  }),
  permission: { "quality.issues": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateIssueActionProcesses(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const insertGauge = defineServiceFn({
  publish: true,
  title: "Insert gauge",
  description: `Creates a gauge as the gauge form does. Its calibration status comes from
its dates, as the form decides it: Pending without a next calibration date,
Out-of-Calibration once that date has passed, else In-Calibration with a
last calibration date, else Pending. The form has no status field, so the
call takes none.`,
  output: rows.gauge.pick({ id: true, gaugeId: true }).meta({ table: "gauge" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "quality.gauges": "Create" },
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
        }).forUpsert() as never
      )
    );
  }
});

export const updateGauge = defineServiceFn({
  publish: true,
  title: "Update gauge",
  description: `Saves the fields sent; a field left out keeps its value. A call that sends
a calibration date sets the calibration status from the gauge's dates after
the save, as the gauge form decides it (see quality_insertGauge), a failed
calibration's status included; a call that sends neither date keeps the
stored status. The form has no status field.`,
  output: rows.gauge.pick({ id: true }).meta({ table: "gauge" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "quality.gauges": "Edit" },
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
      return ctx.error("internal", "Failed to load the gauge", stored.error);
    }
    if (!stored.data) return ctx.error("notFound", "Gauge not found");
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
        payload(ctx, { ...input, ...status }).forUpdate() as never
      )
    );
  }
});

const gaugeCalibrationRecordInput = z.object({
  gaugeId: z.string().min(1),
  supplierId: z
    .string()
    .optional()
    .describe("The calibration supplier: one of the company's suppliers."),
  dateCalibrated: z.iso.date(),
  requiresAction: z.boolean().optional(),
  requiresAdjustment: z.boolean().optional(),
  requiresRepair: z.boolean().optional(),
  temperature: z.number().min(-200).max(500).optional(),
  humidity: z.number().min(0).max(1).optional(),
  approvedBy: z
    .string()
    .optional()
    .describe("The user id of an active employee of the company."),
  measurementStandard: z.string().optional(),
  calibrationAttempts: z.array(
    z.object({ reference: z.number(), actual: z.number() })
  ),
  notes: optionalTiptapDoc,
  inspectionStatus: z
    .enum(["Pass", "Fail"])
    .optional()
    .describe(
      "Fail when the calibration requires action, adjustment or repair, else Pass, as the form decides it. Leave it out; a value that contradicts the flags is refused."
    ),
  customFields: z.unknown().optional()
});

export const createGaugeCalibrationRecord = defineServiceFn({
  publish: true,
  title: "Create a gauge calibration record",
  description: `Records a calibration as the calibration form does. When it is the gauge's
latest, it sets the gauge's last and next calibration dates and its
calibration status: a Fail is Out-of-Calibration, and a Pass is
In-Calibration unless its next calibration date has already passed. A Pass
also resets the gauge's last notified status (\`lastCalibrationStatus\`) to
In-Calibration, so the nightly check notifies again when it next goes out
of calibration. The gauge (Quality → Gauges) moves as the system, after
the records permission, as the form's save does. A flag left out is false,
as an unticked box on the form.`,
  output: rows.gaugeCalibrationRecord
    .pick({ id: true })
    .meta({ table: "gaugeCalibrationRecord" }),
  input: gaugeCalibrationRecordInput.extend({
    id: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The new record's id. The form picks it first, so the files it uploads are the record's. Left out, one is made."
      )
  }),
  permission: { "quality.records": "Create" },
  async run(ctx, { id, ...input }) {
    return service.saveGaugeCalibrationRecord(ctx, {
      newId: id,
      record: input
    });
  }
});

export const updateGaugeCalibrationRecord = defineServiceFn({
  publish: true,
  title: "Update a gauge calibration record",
  description: `Saves a calibration as the calibration form does, with the gauge updates of
quality_createGaugeCalibrationRecord. Send every field the record keeps, as
the form does: supplierId, approvedBy, temperature, humidity and
measurementStandard left out are cleared. supplierId and approvedBy are
checked only when they change, so a record whose approver has left still
saves. A requires flag, notes and custom
fields left out keep their stored values, and the result is decided from
the flags the record holds when it is saved. When the save moves the
calibration a gauge shows to another gauge or an earlier date, that gauge
then shows its latest remaining calibration, or none.`,
  output: rows.gaugeCalibrationRecord
    .pick({ id: true })
    .meta({ table: "gaugeCalibrationRecord" }),
  input: gaugeCalibrationRecordInput.extend({
    id: z.string().min(1).describe("The calibration record to change.")
  }),
  permission: { "quality.records": "Edit" },
  async run(ctx, { id, ...input }) {
    return service.saveGaugeCalibrationRecord(ctx, { id, record: input });
  }
});

export const createGaugeType = defineServiceFn({
  publish: true,
  title: "Create a gauge type",
  description: "Upsert gauge type",
  output: z.array(
    rows.gaugeType.pick({ id: true }).meta({ table: "gaugeType" })
  ),
  input: z.looseObject({
    name: z.string().min(1),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "quality.gaugeTypes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertGaugeType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateGaugeType = defineServiceFn({
  publish: true,
  title: "Update a gauge type",
  description: "Upsert gauge type",
  output: z.array(
    rows.gaugeType.pick({ id: true }).meta({ table: "gaugeType" })
  ),
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "quality.gaugeTypes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertGaugeType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const insertIssue = defineServiceFn({
  publish: true,
  title: "Insert issue",
  output: z.object({
    id: z.string(),
    nonConformanceId: z.string()
  }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "quality.issues": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertIssue(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const updateIssue = defineServiceFn({
  publish: true,
  title: "Update issue",
  output: z.object({
    id: z.string()
  }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "quality.issues": "Edit" },
  async run(ctx, input) {
    const issue = await ctx.asCaller.supabase
      .from("nonConformance")
      .select("status")
      .eq("id", input.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (issue.error) {
      return ctx.error("internal", "Failed to update issue", issue.error);
    }
    if (!issue.data) return ctx.error("notFound", "Issue not found");
    if (isIssueLocked(issue.data.status)) {
      return ctx.error("rule", service.issueLocked);
    }
    return unwrap(
      ctx,
      await service.updateIssue(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

const issueWorkflowInput = z.object({
  name: z.string().min(1),
  content: requiredTiptapDoc.describe(
    "The issue template: Markdown, or a Tiptap document (as an object or as JSON text)."
  ),
  priority: z.enum(["Low", "Medium", "High", "Critical"]),
  source: z.enum(["Internal", "External"]),
  requiredActionIds: issueWorkflowRequiredActionIdsInput
    .optional()
    .describe(
      "The required actions, in order (see quality_getRequiredActionsList). A string is read as a JSON list, `{a,b}` or comma-separated ids."
    ),
  approvalRequirements: z.array(z.literal("MRB")).optional()
});

export const createIssueWorkflow = defineServiceFn({
  publish: true,
  title: "Create a issue workflow",
  description: `Saves a new workflow: its name, template, priority, source, required actions
and approvals. A required action that is not the company's is refused.
Returns the new workflow's id.`,
  output: z.object({
    id: z.string()
  }),
  input: issueWorkflowInput,
  permission: { "quality.issueWorkflows": "Create" },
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
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateIssueWorkflow = defineServiceFn({
  publish: true,
  title: "Update a issue workflow",
  description: `Saves the workflow's name, template, priority, source, required actions and
approvals. An \`id\` that matches no workflow of the company, or a required
action that is not the company's, is refused. Returns the workflow's id, as
quality_createIssueWorkflow does.`,
  output: z.object({
    id: z.string()
  }),
  input: issueWorkflowInput.extend({
    id: z.string().describe("The workflow to update.")
  }),
  // The route gated on create; the write runs under the update policy.
  permission: { "quality.issueWorkflows": "Edit" },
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
      payload(ctx, input).forUpdate() as never
    );
    if (updated.error?.code === NOT_APPLIED_CODE) {
      return ctx.error("notFound", "The workflow could not be found");
    }
    const saved = unwrap(ctx, updated);
    if (saved instanceof CarbonError) return saved;
    return { id: input.id };
  }
});

export const createIssueType = defineServiceFn({
  publish: true,
  title: "Create a issue type",
  description: "Upsert issue type",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({
    name: z.string().min(1),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "quality.issueTypes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertIssueType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateIssueType = defineServiceFn({
  publish: true,
  title: "Update a issue type",
  description: "Upsert issue type",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "quality.issueTypes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertIssueType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createRequiredAction = defineServiceFn({
  publish: true,
  title: "Create a required action",
  description: "Upsert required action",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.looseObject({
    name: z.string().min(1),
    active: z.boolean().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "quality.actionTypes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRequiredAction(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateRequiredAction = defineServiceFn({
  publish: true,
  title: "Update a required action",
  description: "Upsert required action",
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z
    .looseObject({
      name: z.string().min(1),
      active: z.boolean().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "quality.actionTypes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRequiredAction(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createQualityDocument = defineServiceFn({
  publish: true,
  title: "Create a quality document",
  description: "Upsert quality document",
  output: rows.qualityDocument
    .pick({ id: true })
    .meta({ table: "qualityDocument" }),
  input: z.looseObject({
    name: z.string().min(1),
    version: z.number().min(0),
    content: optionalTiptapDoc,
    copyFromId: z.string().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "quality.qualityDocuments": "Create" },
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

export const updateQualityDocument = defineServiceFn({
  publish: true,
  title: "Update a quality document",
  description: "Upsert quality document",
  output: rows.qualityDocument
    .pick({ id: true })
    .meta({ table: "qualityDocument" }),
  input: z
    .looseObject({
      name: z.string().min(1),
      version: z.number().min(0),
      content: optionalTiptapDoc,
      copyFromId: z.string().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "quality.qualityDocuments": "Edit" },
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

export const getInspections = defineServiceFn({
  publish: "read",
  title: "Get inspections",
  output: z.array(
    z
      .object({
        acceptanceNumber: z.number(),
        acceptedQuantity: z.number().nullable(),
        acceptedUnitIds: z.array(z.string()).nullable(),
        aql: z.number().nullable(),
        assignee: z.string().nullable(),
        codeLetter: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        dispositionedAt: z.string().nullable(),
        dispositionedBy: z.string().nullable(),
        id: z.string(),
        inspectionDocumentId: z.string().nullable(),
        inspectionId: z.string(),
        inspectionLevel: z
          .enum(["I", "II", "III", "S1", "S2", "S3", "S4"])
          .nullable(),
        itemId: z.string(),
        itemReadableId: z.string().nullable(),
        lotSize: z.number(),
        notes: z.string().nullable(),
        rejectionNumber: z.number(),
        sampleSize: z.number(),
        samplingPlanType: z.enum(["AQL", "All", "First", "Percentage"]),
        samplingStandard: z.enum(["ANSI_Z1_4", "ISO_2859_1"]),
        severity: z.enum(["Normal", "Reduced", "Tightened"]).nullable(),
        sourceDocument: z.enum(["Job Operation", "Manual", "Receipt"]),
        sourceDocumentId: z.string(),
        sourceDocumentLineId: z.string().nullable(),
        sourceDocumentReadableId: z.string().nullable(),
        status: z.enum([
          "Cancelled",
          "Failed",
          "In Progress",
          "Partial",
          "Passed",
          "Pending"
        ]),
        storageUnitId: z.string().nullable(),
        supplierId: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        workCenterId: z.string().nullable(),
        inspectionMeasurement: z.array(
          z.object({
            count: z.number()
          })
        ),
        inspectionSample: z.array(
          z.object({
            status: z.enum(["Failed", "Passed", "Pending"])
          })
        ),
        item: z.object({
          name: z.string(),
          readableId: z.string()
        }),
        supplier: z
          .object({
            name: z.string()
          })
          .nullable(),
        workCenter: z
          .object({
            name: z.string()
          })
          .nullable()
      })
      .meta({ table: "inspection" })
  ),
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
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInspections(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getInspection = defineServiceFn({
  publish: "read",
  title: "Get inspection",
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return await service.getInspection(
      ctx.asCaller.supabase,
      input.id as never
    );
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
  permission: { "quality.inspections": "View" },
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

export const getReceiptInspections = defineServiceFn({
  publish: "read",
  title: "Get receipt inspections",
  output: z.array(
    rows.inspection
      .pick({
        id: true,
        inspectionId: true,
        itemId: true,
        itemReadableId: true,
        sourceDocumentLineId: true,
        status: true
      })
      .meta({ table: "inspection" })
  ),
  input: z.looseObject({ receiptId: z.string() }),
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReceiptInspections(
        ctx.asCaller.supabase,
        input.receiptId as never,
        ctx.company.id
      )
    );
  }
});

export const getInspectionTrackedEntities = defineServiceFn({
  publish: "read",
  title: "Get inspection tracked entities",
  output: z.array(rows.trackedEntity),
  input: z.looseObject({ receiptLineId: z.string() }),
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionTrackedEntities(
        ctx.asCaller.supabase,
        input.receiptLineId as never,
        ctx.company.id
      )
    );
  }
});

export const getInspectionSamplingPlans = defineServiceFn({
  publish: "read",
  title: "Get inspection sampling plans",
  output: z.array(
    rows.inspectionSamplingPlan
      .extend({
        inspectionFeature: z.object({
          id: z.string(),
          label: z.string(),
          description: z.string().nullable(),
          pageNumber: z.number(),
          type: z.enum([
            "Checkbox",
            "File",
            "Inspection",
            "List",
            "Measurement",
            "Person",
            "Task",
            "Timestamp",
            "Value"
          ]),
          nominalValue: z.string().nullable(),
          tolerancePlus: z.string().nullable(),
          toleranceMinus: z.string().nullable(),
          unit: z.string().nullable(),
          gaugeTypeId: z.string().nullable(),
          pmiItemId: z.string().nullable(),
          gaugeType: z
            .object({
              name: z.string()
            })
            .nullable()
        })
      })
      .meta({ table: "inspectionSamplingPlan" })
  ),
  input: z.looseObject({ inspectionId: z.string() }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionSamplingPlans(
        ctx.asCaller.supabase,
        input.inspectionId as never,
        ctx.company.id
      )
    );
  }
});

export const getInspectionGauges = defineServiceFn({
  publish: "read",
  title: "Get inspection gauges",
  output: z.array(
    rows.gauges
      .pick({
        id: true,
        gaugeId: true,
        description: true,
        gaugeTypeId: true,
        gaugeStatus: true,
        gaugeCalibrationStatusWithDueDate: true,
        nextCalibrationDate: true
      })
      .meta({ table: "gauge" })
  ),
  input: z.looseObject({ inspectionId: z.string() }),
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionGauges(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.inspectionId as never
      )
    );
  }
});

export const getInspectionMeasurements = defineServiceFn({
  publish: "read",
  title: "Get inspection measurements",
  output: z.array(rows.inspectionMeasurement),
  input: z.looseObject({ inspectionId: z.string() }),
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionMeasurements(
        ctx.asCaller.supabase,
        input.inspectionId as never,
        ctx.company.id
      )
    );
  }
});

export const getItemInspectionDocumentAssignments = defineServiceFn({
  publish: "read",
  title: "Get item inspection document assignments",
  output: z.array(rows.itemInspectionDocumentAssignment),
  input: z.looseObject({ itemId: z.string() }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemInspectionDocumentAssignments(
        ctx.asCaller.supabase,
        input.itemId as never,
        ctx.company.id
      )
    );
  }
});

export const upsertItemInspectionDocumentAssignment = defineServiceFn({
  publish: "destructive",
  title: "Upsert item inspection document assignment",
  output: z.null(),
  input: z.looseObject({
    itemId: z.string().min(1),
    usage: z.literal("Receipt"),
    inspectionDocumentId: z.string().optional()
  }),
  permission: { "quality.inspectionPlans": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemInspectionDocumentAssignment(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert() as never
      )
    );
  }
});

export const getInspectionDocuments = defineServiceFn({
  publish: "read",
  title: "Get inspection documents",
  output: z.array(
    z.object({
      id: z.string(),
      companyId: z.string(),
      partId: z.string().nullable(),
      version: z.number(),
      status: z.enum(["Active", "Archived", "Draft"]),
      rootInspectionDocumentId: z.string().nullable(),
      createdBy: z.string(),
      updatedBy: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string().nullable(),
      content: z.object({
        name: z.string().nullable(),
        pdfUrl: z.string().nullable(),
        annotations: z.array(z.unknown()),
        features: z.array(z.unknown())
      }),
      model: z
        .object({
          modelUploadId: z.string(),
          modelPath: z.string().nullable()
        })
        .nullable(),
      sampling: z.object({
        samplingPlanType: z.string().nullable(),
        samplingSampleSize: z.number().nullable(),
        samplingPercentage: z.number().nullable(),
        samplingAql: z.number().nullable(),
        samplingInspectionLevel: z.string().nullable(),
        samplingSeverity: z.string().nullable()
      }),
      workInstruction: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(z.unknown()),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      name: z.string().nullable()
    })
  ),
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInspectionDocuments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getInspectionDocumentsForItem = defineServiceFn({
  publish: "read",
  title: "Get inspection documents for item",
  output: z.array(
    z.object({
      fileName: z.string().nullable(),
      id: z.string(),
      name: z.string().nullable(),
      status: z.enum(["Active", "Archived", "Draft"]),
      version: z.number()
    })
  ),
  input: z.looseObject({ itemId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionDocumentsForItem(
        ctx.asCaller.supabase,
        input.itemId as never,
        ctx.company.id
      )
    );
  }
});

export const getInspectionDocument = defineServiceFn({
  publish: "read",
  title: "Get inspection document",
  output: z
    .object({
      id: z.string(),
      name: z.string(),
      companyId: z.string(),
      partId: z.string().nullable(),
      version: z.number(),
      status: z.enum(["Active", "Archived", "Draft"]),
      rootInspectionDocumentId: z.string().nullable(),
      createdBy: z.string(),
      updatedBy: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string().nullable(),
      content: z.object({
        name: z.string().nullable(),
        pdfUrl: z.string().nullable(),
        annotations: z.array(z.unknown()),
        features: z.array(z.unknown())
      }),
      model: z
        .object({
          modelUploadId: z.string(),
          modelPath: z.string().nullable()
        })
        .nullable(),
      sampling: z.object({
        samplingPlanType: z.string().nullable(),
        samplingSampleSize: z.number().nullable(),
        samplingPercentage: z.number().nullable(),
        samplingAql: z.number().nullable(),
        samplingInspectionLevel: z.string().nullable(),
        samplingSeverity: z.string().nullable()
      }),
      workInstruction: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable()
    })
    .meta({ table: "inspectionDocument" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionDocument(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const upsertInspectionDocument = defineServiceFn({
  publish: true,
  title: "Upsert inspection document",
  output: rows.inspectionDocument
    .pick({ id: true })
    .meta({ table: "inspectionDocument" }),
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
  permission: { "quality.inspectionPlans": "Edit" },
  async run(ctx, input) {
    const upserted = await service.upsertInspectionDocument(
      ctx.asCaller.supabase,
      payload(ctx, input).forUpsert() as never
    );
    // The update matches only a Draft version.
    if (input.id && !upserted.error && !upserted.data) {
      return service.inspectionDocumentWriteRefusal(ctx, input.id);
    }
    return unwrap(ctx, upserted);
  }
});

export const deleteInspectionDocument = defineServiceFn({
  publish: "destructive",
  title: "Delete one version of an inspection plan",
  description: `Refused when a lot was inspected against the version: publishing a new
version archives it instead.
Deleting the first version makes its lowest remaining version the plan's
first, so the other versions stay one plan. The drawing file is removed
only when no other version holds it.`,
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "inspectionDocument" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "quality.inspectionPlans": "Full" },
  async run(ctx, input) {
    let deleted: Awaited<ReturnType<typeof service.deleteInspectionDocument>>;
    try {
      deleted = await service.deleteInspectionDocument(
        ctx.asSystem.pg,
        input.id,
        ctx.company.id
      );
    } catch (err) {
      return ctx.error("internal", "Failed to delete inspection plan", err);
    }
    if (!deleted) {
      return ctx.error("notFound", "Inspection plan not found");
    }
    if ("refused" in deleted) return ctx.error("rule", deleted.refused);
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

export const getInspectionDocumentVersions = defineServiceFn({
  publish: "read",
  title: "Get the versions of an inspection plan",
  description:
    "Every version of the plan the id belongs to, newest first, with its status.",
  output: z.array(
    z.object({
      fileName: z.string().nullable(),
      id: z.string(),
      name: z.string().nullable(),
      status: z.enum(["Active", "Archived", "Draft"]),
      version: z.number()
    })
  ),
  input: z.object({ id: z.string() }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    const plan = await ctx.asCaller.supabase
      .from("inspectionDocument")
      .select("id, rootInspectionDocumentId")
      .eq("id", input.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (plan.error) {
      return ctx.error(
        "internal",
        "Failed to load the inspection plan",
        plan.error
      );
    }
    if (!plan.data) {
      return ctx.error("notFound", "Inspection plan not found");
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

export const createInspectionDocumentVersion = defineServiceFn({
  publish: true,
  title: "Create a new version of an inspection plan",
  description: `Copies the version \`copyFromId\` (its characteristics, balloons, parameters,
sampling default, drawing and model) into a new Draft numbered one past the
plan's highest version. Only a Draft can be edited, so a change to an Active
plan starts here; publish the Draft to use it.`,
  output: z.object({
    id: z.string(),
    version: z.number()
  }),
  input: z.object({ copyFromId: z.string() }),
  permission: { "quality.inspectionPlans": "Create" },
  async run(ctx, input) {
    let created: Awaited<
      ReturnType<typeof service.copyInspectionDocumentAsVersion>
    >;
    try {
      created = await service.copyInspectionDocumentAsVersion(ctx.asSystem.pg, {
        copyFromId: input.copyFromId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
    } catch (err) {
      return ctx.error("internal", "Failed to create a new version", err);
    }
    if (!created) {
      return ctx.error("notFound", "Inspection plan not found");
    }
    return created;
  }
});

export const activateInspectionDocumentVersion = defineServiceFn({
  publish: true,
  title: "Publish a version of an inspection plan",
  description: `Makes the version Active and archives the version that was Active. Item
receipt assignments and method operations that name another version of the
plan move to this one, so the next receipt and new jobs inspect against it.
Job operations already made and existing inspections keep their version.`,
  output: z.object({
    id: z.string(),
    archivedIds: z.array(z.string()),
    assignments: z.number(),
    methodOperations: z.number()
  }),
  input: z.object({ id: z.string() }),
  permission: { "quality.inspectionPlans": "Edit" },
  async run(ctx, input) {
    let activated: Awaited<
      ReturnType<typeof service.activateInspectionDocumentVersion>
    >;
    try {
      activated = await service.activateInspectionDocumentVersion(
        ctx.asSystem.pg,
        { id: input.id, companyId: ctx.company.id, userId: ctx.auditUserId }
      );
    } catch (err) {
      return ctx.error("internal", "Failed to publish the version", err);
    }
    if (!activated) {
      return ctx.error("notFound", "Inspection plan not found");
    }
    return activated;
  }
});

export const getInspectionFeatures = defineServiceFn({
  publish: "read",
  title: "Get inspection features",
  output: z.array(
    rows.inspectionFeature
      .pick({
        id: true,
        inspectionDocumentId: true,
        companyId: true,
        pageNumber: true,
        label: true,
        description: true,
        nominalValue: true,
        tolerancePlus: true,
        toleranceMinus: true,
        unit: true,
        samplingSampleSize: true,
        samplingPercentage: true,
        samplingAql: true,
        gaugeTypeId: true,
        pmiItemId: true,
        createdBy: true,
        updatedBy: true,
        createdAt: true,
        updatedAt: true
      })
      .extend({
        type: z.string(),
        samplingPlanType: z.string().nullable(),
        samplingInspectionLevel: z.string().nullable(),
        samplingSeverity: z.string().nullable(),
        balloonId: z.string().nullable()
      })
      .meta({ table: "inspectionFeature" })
  ),
  input: z.looseObject({ inspectionDocumentId: z.string() }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionFeatures(
        ctx.asCaller.supabase,
        input.inspectionDocumentId as never
      )
    );
  }
});

export const getBalloons = defineServiceFn({
  publish: "read",
  title: "Get balloons",
  output: z.array(
    rows.balloon
      .extend({
        balloonAnchorId: z.string()
      })
      .meta({ table: "balloon" })
  ),
  input: z.looseObject({ inspectionDocumentId: z.string() }),
  permission: { "quality.inspectionPlans": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBalloons(
        ctx.asCaller.supabase,
        input.inspectionDocumentId as never
      )
    );
  }
});

export const getInspectionPlan = defineServiceFn({
  publish: "read",
  title: "Get inspection plan",
  output: z.array(
    z.object({
      id: z.string(),
      featureId: z.string(),
      balloonId: z.string().nullable(),
      inspectionDocumentId: z.string(),
      pageNumber: z.number(),
      label: z.string(),
      description: z.string().nullable(),
      nominalValue: z.string().nullable(),
      tolerancePlus: z.string().nullable(),
      toleranceMinus: z.string().nullable(),
      unit: z.string().nullable(),
      regionX: z.number().nullable(),
      regionY: z.number().nullable(),
      regionWidth: z.number().nullable(),
      regionHeight: z.number().nullable(),
      xCoordinate: z.number().nullable(),
      yCoordinate: z.number().nullable()
    })
  ),
  input: z.looseObject({ inspectionDocumentId: z.string() }),
  permission: { "quality.inspections": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInspectionPlan(
        ctx.asCaller.supabase,
        input.inspectionDocumentId as never
      )
    );
  }
});

export const updateInspectionDocumentSampling = defineServiceFn({
  publish: true,
  title: "Update inspection document sampling",
  description: `Sets a Draft plan's default sampling rule, as the editor's Default Sampling
form saves it: only the values the plan type uses are kept, the others are
cleared. A null plan type clears the rule (every characteristic without its
own rule is inspected in full).`,
  output: z.array(
    rows.inspectionDocument
      .pick({ id: true })
      .meta({ table: "inspectionDocument" })
  ),
  input: z.looseObject({
    ...inspectionDocumentSamplingValidator.shape,
    inspectionDocumentId: z.string()
  }),
  permission: { "quality.inspectionPlans": "Edit" },
  async run(ctx, input) {
    const updated = await service.updateInspectionDocumentSampling(
      ctx.asCaller.supabase,
      payload(ctx, input).withUser().forUpdate() as never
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

export const saveInspectionDocumentAtomic = defineServiceFn({
  publish: true,
  title: "Save inspection document atomic",
  input: z.looseObject({
    inspectionDocumentId: z.string(),
    pdfUrl: z.string().nullable().optional(),
    pageCount: z.number().optional(),
    defaultPageWidth: z.number().optional(),
    defaultPageHeight: z.number().optional(),
    features: z.unknown(),
    balloons: z.unknown()
  }),
  permission: { "quality.inspectionPlans": "Edit" },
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
        payload(ctx, input).withUser().build() as never
      )
    );
  }
});
