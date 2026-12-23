// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { fetchAllFromTable } from "@carbon/database";
import { isAdminType } from "@carbon/database/access";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import {
  approvalRequestStatus,
  changeOrderStatus,
  MoveRefusedError,
  projectChangeRequestStatus,
  purchaseOrderStatus,
  qualityDocumentStatus,
  supplierSupplierStatus
} from "@carbon/database/lifecycle";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { getLogger } from "@carbon/logger";
import { isInternalEmail } from "@carbon/utils/const";
import { isOwnSignaturePath } from "@carbon/utils/signature";
import { getPurchaseOrderStatus } from "@carbon/utils/status";
import { sanitize } from "@carbon/utils/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireEntitlement } from "../entitlements.server";
import { companyHasFeature, companyHasFeatureOrThrow } from "../plan.server";
import {
  adminApprovalApproverIds,
  adminApprovedDocumentTypes,
  type approvalDocumentType,
  documentDecidedTypes,
  type RuleApprover,
  type RuleApproverField,
  ruleApproverFieldErrors
} from "./models";
import type {
  ApprovalFilters,
  ApprovalRequestForApproveCheck,
  ApprovalRequestForCancelCheck,
  ApprovalRequestForViewCheck,
  ApprovalRule,
  CreateApprovalRequestInput,
  UpsertApprovalRuleInput
} from "./types";

type GenericQueryFilters = {
  limit?: number;
  offset?: number;
  sorts?: string[];
  filters?: { column: string; operator: string; value: string }[];
};

const logger = getLogger("ee", "approvals");

/** Admin-approved types delete or change records the ERP owns: the ERP decides them. */
const ADMIN_APPROVED_DECISION_ERROR =
  "This request is approved or rejected on its document, not here";

/** A method release activates its version: the ERP's `decideMethodRelease` approves it. */
const DOCUMENT_DECIDED_ERROR =
  "Approve this release on the method's Requests, which makes the version Active";

/**
 * The approvers of `adminApprovedDocumentTypes`, as user ids (one user when
 * `userId` is given): employees whose type is the company's Admin type, by the
 * access system's own rule (`isAdminType`). Force delete adds one condition of
 * its own that page access does not have: the employee must be active.
 */
async function readCompanyAdminIds(
  client: SupabaseClient<Database>,
  companyId: string,
  userId?: string
) {
  let query = client
    .from("employee")
    .select("id, employeeType(systemType, companyId)")
    .eq("companyId", companyId)
    .eq("active", true);
  if (userId) query = query.eq("id", userId);
  const employees = await query;
  if (employees.error) return { ids: [], error: employees.error };
  return {
    ids: employees.data
      .filter((e) => e.employeeType && isAdminType(e.employeeType, companyId))
      .map((e) => e.id),
    error: null
  };
}

/** Whether the user approves `adminApprovedDocumentTypes` (`readCompanyAdminIds`). */
export async function isCompanyAdmin(
  client: SupabaseClient<Database>,
  companyId: string,
  userId: string
): Promise<boolean> {
  const { ids, error } = await readCompanyAdminIds(client, companyId, userId);
  return !error && ids.length > 0;
}

/** Every approver of `adminApprovedDocumentTypes` in the company (`readCompanyAdminIds`). */
export async function getAdminApprovers(
  client: SupabaseClient<Database>,
  companyId: string,
  userId?: string
): Promise<{
  approverIds: string[];
  names: Map<string, string>;
  isAdmin: boolean;
}> {
  const admins = await readCompanyAdminIds(client, companyId);
  if (admins.error) throw admins.error;
  const isAdmin = !!userId && admins.ids.includes(userId);
  const names = new Map<string, string>();
  if (admins.ids.length === 0) return { approverIds: [], names, isAdmin };
  const users = await client
    .from("user")
    .select("id, email, fullName")
    .in("id", admins.ids);
  if (users.error) throw users.error;
  for (const u of users.data) {
    if (!isInternalEmail(u.email)) names.set(u.id, u.fullName ?? u.email);
  }
  return { approverIds: [...names.keys()], names, isAdmin };
}

async function canApproveAdminRequest(
  client: SupabaseClient<Database>,
  companyId: string,
  requestedBy: string | undefined,
  approverId: string | null | undefined,
  userId: string
): Promise<boolean> {
  if (!requestedBy) return false;
  try {
    const { approverIds } = await getAdminApprovers(client, companyId);
    return adminApprovalApproverIds(
      approverIds,
      requestedBy,
      approverId
    ).includes(userId);
  } catch {
    return false;
  }
}

export async function approveRequest(
  db: Kysely<KyselyDatabase>,
  id: string,
  userId: string,
  notes?: string
) {
  // Pre-flight check: verify approval request exists and is pending
  const approvalRequest = await db
    .selectFrom("approvalRequest")
    .select(["id", "status", "documentType", "documentId", "companyId"])
    .where("id", "=", id)
    .executeTakeFirst();

  if (!approvalRequest) {
    return { error: { message: "Approval request not found" }, data: null };
  }

  if (approvalRequest.status !== "Pending") {
    return {
      error: { message: "Approval request is not pending" },
      data: null
    };
  }

  // Document ids on an approval request are caller-supplied at creation, and
  // Kysely bypasses RLS: every document write below is also pinned to the
  // request's own company so a foreign id can never be approved into state.
  const { documentType, documentId, companyId } = approvalRequest;
  if (adminApprovedDocumentTypes.includes(documentType)) {
    return { error: { message: ADMIN_APPROVED_DECISION_ERROR }, data: null };
  }
  if (documentDecidedTypes.includes(documentType)) {
    return { error: { message: DOCUMENT_DECIDED_ERROR }, data: null };
  }
  const now = new Date().toISOString();

  // The approver's signature on file now is the one the document prints from
  // here on, whatever they change it to later.
  const approver = await db
    .selectFrom("user")
    .select("signaturePath")
    .where("id", "=", userId)
    .executeTakeFirst();
  const onFile = approver?.signaturePath;
  const signaturePath = isOwnSignaturePath(userId, onFile) ? onFile : null;

  if (documentType === "purchaseOrder" && !signaturePath) {
    const settings = await db
      .selectFrom("companySettings")
      .select("requirePurchaseOrderApprovalSignature")
      .where("id", "=", companyId)
      .executeTakeFirst();
    if (settings?.requirePurchaseOrderApprovalSignature) {
      return {
        error: {
          code: "signature-required" as const,
          message:
            "Add your signature in Account → Profile before you approve purchase orders"
        },
        data: null
      };
    }
  }

  try {
    const result = await withTransaction(db, async (trx) => {
      // 1. Update approval request to "Approved"
      const updatedApproval = await trx
        .updateTable("approvalRequest")
        .set({
          status: "Approved",
          decisionBy: userId,
          decisionAt: now,
          decisionNotes: notes || null,
          decisionSignaturePath: signaturePath,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", id)
        .where(
          "status",
          "in",
          approvalRequestStatus.from("Approved", ["Pending"])
        )
        .returning(["id", "documentType", "documentId"])
        .executeTakeFirst();

      if (!updatedApproval) {
        throw new MoveRefusedError(
          approvalRequestStatus.refusal(null, "Approved")
        );
      }

      // 2. Update document status based on type
      if (documentType === "purchaseOrder") {
        // Fetch PO lines to calculate new status
        const lines = await trx
          .selectFrom("purchaseOrderLine")
          .select([
            "purchaseOrderLineType",
            "invoicedComplete",
            "receivedComplete"
          ])
          .where("purchaseOrderId", "=", documentId)
          .where("companyId", "=", companyId)
          .execute();

        const { status: calculatedStatus } = getPurchaseOrderStatus(lines);

        const poUpdate = await trx
          .updateTable("purchaseOrder")
          .set({
            status: calculatedStatus,
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            purchaseOrderStatus.from(calculatedStatus, ["Needs Approval"])
          )
          .returning(["id"])
          .executeTakeFirst();

        if (!poUpdate) {
          throw new MoveRefusedError(
            purchaseOrderStatus.refusal(null, calculatedStatus)
          );
        }
      } else if (documentType === "qualityDocument") {
        const qdUpdate = await trx
          .updateTable("qualityDocument")
          .set({
            status: "Active",
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where("status", "in", qualityDocumentStatus.from("Active"))
          .returning(["id"])
          .executeTakeFirst();

        if (!qdUpdate) {
          throw new MoveRefusedError(
            qualityDocumentStatus.refusal(null, "Active")
          );
        }
      } else if (documentType === "supplier") {
        const supplierUpdate = await trx
          .updateTable("supplier")
          .set({
            supplierStatus: "Active",
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where("supplierStatus", "in", supplierSupplierStatus.from("Active"))
          .returning(["id"])
          .executeTakeFirst();

        if (!supplierUpdate) {
          throw new MoveRefusedError(
            supplierSupplierStatus.refusal(null, "Active")
          );
        }
      } else if (documentType === "projectChangeRequest") {
        // Only the status moves here. The ERP route applies the change
        // request after this returns; project logic stays out of ee.
        const changeRequestUpdate = await trx
          .updateTable("projectChangeRequest")
          .set({
            status: "Approved",
            decidedBy: userId,
            decidedAt: now,
            decisionNotes: notes || null,
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            projectChangeRequestStatus.from("Approved", ["In Review"])
          )
          .returning(["id"])
          .executeTakeFirst();

        if (!changeRequestUpdate) {
          throw new MoveRefusedError(
            projectChangeRequestStatus.refusal(null, "Approved")
          );
        }
      } else if (documentType === "changeOrder") {
        // Approval is the gate on Engineering Complete -> Implementation, so
        // approving performs that transition (only from the gated stage).
        const changeOrderUpdate = await trx
          .updateTable("changeOrder")
          .set({
            status: "Implementation",
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            changeOrderStatus.from("Implementation", ["Engineering Complete"])
          )
          .returning(["id"])
          .executeTakeFirst();

        if (!changeOrderUpdate) {
          throw new MoveRefusedError(
            changeOrderStatus.refusal(null, "Implementation")
          );
        }
      }

      return updatedApproval;
    });

    // After the transaction, so a rollback emits nothing. The order became
    // real here, not on the finalize route — that one stopped at the gate.
    // Without this, every order a customer routes through an approval
    // threshold is missing from "POs issued", and the shops that configure
    // approval thresholds are the larger ones.
    if (documentType === "purchaseOrder") {
      trackWorkEvent(
        "purchase_order_finalized",
        {
          companyId: approvalRequest.companyId,
          userId,
          purchaseOrderId: documentId,
          stage: "committed"
        },
        { discriminator: "committed" }
      );
    }

    return { data: result, error: null };
  } catch (error) {
    // Transaction automatically rolled back on error
    return {
      error: {
        message:
          error instanceof Error ? error.message : "Failed to process approval"
      },
      data: null
    };
  }
}

/**
 * Whether the user may approve the request at its amount's tier or a higher
 * one. `failClosed` is for enforcement that must not treat a failed plan read
 * as "no tier": the lookup throws instead (`getApprovalRuleByAmount`).
 */
export async function canApproveRequest(
  client: SupabaseClient<Database>,
  approvalRequest: ApprovalRequestForApproveCheck,
  userId: string,
  options: { failClosed?: boolean } = {}
): Promise<boolean> {
  if (approvalRequest.documentType === "methodChangeRequest") {
    return canApproveMethodChangeRequest(client, approvalRequest, userId);
  }
  if (approvalRequest.documentType === "methodRelease") {
    return canApproveMethodRelease(client, approvalRequest, userId);
  }
  if (adminApprovedDocumentTypes.includes(approvalRequest.documentType)) {
    return canApproveAdminRequest(
      client,
      approvalRequest.companyId,
      approvalRequest.requestedBy,
      approvalRequest.approverId,
      userId
    );
  }
  const rules = await getApprovalRulesForApprover(
    client,
    approvalRequest.documentType,
    approvalRequest.companyId
  );

  if (!rules.data || rules.data.length === 0) {
    return false;
  }

  // Authority flows upward only. Find the tier that matches this request's
  // amount; a user may approve at that tier or any HIGHER tier, but never
  // from a lower one (a $1k approver must not approve a $1M order).
  // Amount-less document types (quality, supplier) match the base tier
  // (lowerBoundAmount 0), so every rule qualifies and behavior is unchanged.
  const matched = await getApprovalRuleByAmount(
    client,
    approvalRequest.documentType,
    approvalRequest.companyId,
    approvalRequest.amount ?? undefined,
    options
  );
  // Fail closed: an unknown tier would read as the lowest, so a low-tier
  // approver could approve any amount.
  if (matched.error) return false;
  const tierFloor = matched.data?.lowerBoundAmount ?? 0;

  const userGroups = await client.rpc("groups_for_user", { uid: userId });
  if (userGroups.error) return false;
  const userGroupIds = userGroups.data || [];

  return rules.data
    .filter((rule) => (rule.lowerBoundAmount ?? 0) >= tierFloor)
    .some((rule) => isRuleApprover(rule, userId, userGroupIds));
}

/** Whether the user is the rule's default approver, a listed person, or in a listed group. */
function isRuleApprover(
  rule: Pick<ApprovalRule, "approverGroupIds" | "defaultApproverId">,
  userId: string,
  userGroupIds: string[]
): boolean {
  if (rule.defaultApproverId === userId) {
    return true;
  }

  const approverGroupIds = rule.approverGroupIds;
  if (!approverGroupIds || approverGroupIds.length === 0) {
    return false;
  }

  // Direct individual approver
  if (approverGroupIds.includes(userId)) {
    return true;
  }

  // Member of an approver group
  return approverGroupIds.some((groupId) => userGroupIds.includes(groupId));
}

async function canApproveMethodChangeRequest(
  client: SupabaseClient<Database>,
  approvalRequest: ApprovalRequestForApproveCheck,
  userId: string
): Promise<boolean> {
  if (!approvalRequest.documentId) {
    return false;
  }

  const request = await client
    .from("methodChangeRequest")
    .select("itemId")
    .eq("id", approvalRequest.documentId)
    .eq("companyId", approvalRequest.companyId)
    .maybeSingle();
  if (request.error) {
    logger.error("canApproveMethodChangeRequest: request read failed", {
      companyId: approvalRequest.companyId,
      documentId: approvalRequest.documentId,
      error: request.error
    });
    return false;
  }
  if (!request.data) {
    return false;
  }

  return canApproveMethodChanges(
    client,
    approvalRequest.companyId,
    request.data.itemId,
    userId
  );
}

/** A release request names the version (`makeMethod`); the rule is its item's. */
async function canApproveMethodRelease(
  client: SupabaseClient<Database>,
  approvalRequest: ApprovalRequestForApproveCheck,
  userId: string
): Promise<boolean> {
  if (!approvalRequest.documentId) {
    return false;
  }

  const version = await client
    .from("makeMethod")
    .select("itemId")
    .eq("id", approvalRequest.documentId)
    .eq("companyId", approvalRequest.companyId)
    .maybeSingle();
  if (version.error) {
    logger.error("canApproveMethodRelease: version read failed", {
      companyId: approvalRequest.companyId,
      documentId: approvalRequest.documentId,
      error: version.error
    });
    return false;
  }
  if (!version.data) {
    return false;
  }

  return canApproveMethodChanges(
    client,
    approvalRequest.companyId,
    version.data.itemId,
    userId
  );
}

/**
 * Whether the user approves method changes to an item: they are on the rule
 * that covers it. No amount tiers, and an author on the rule may approve
 * their own change.
 */
export async function canApproveMethodChanges(
  client: SupabaseClient<Database>,
  companyId: string,
  itemId: string,
  userId: string
): Promise<boolean> {
  const rule = await getMethodChangeRule(client, companyId, itemId);
  if (rule.error) {
    logger.error("canApproveMethodChanges: rule read failed", {
      companyId,
      itemId,
      error: rule.error
    });
    return false;
  }
  if (!rule.data) {
    return false;
  }

  const userGroups = await client.rpc("groups_for_user", { uid: userId });
  if (userGroups.error) {
    logger.error("canApproveMethodChanges: groups_for_user failed", {
      userId,
      error: userGroups.error
    });
    return false;
  }
  return isRuleApprover(rule.data, userId, userGroups.data ?? []);
}

/**
 * Checks if a user can approve a request based on the specific rule matching the amount.
 * This is the original approval check logic - user must be on the rule that matches the amount.
 * Used for "Assigned to Me" lists.
 */
export async function canApproveRequestInWindow(
  client: SupabaseClient<Database>,
  approvalRequest: ApprovalRequestForApproveCheck,
  userId: string
): Promise<boolean> {
  // A method change rule is matched by item, not amount.
  if (approvalRequest.documentType === "methodChangeRequest") {
    return canApproveMethodChangeRequest(client, approvalRequest, userId);
  }
  if (approvalRequest.documentType === "methodRelease") {
    return canApproveMethodRelease(client, approvalRequest, userId);
  }
  if (adminApprovedDocumentTypes.includes(approvalRequest.documentType)) {
    return canApproveAdminRequest(
      client,
      approvalRequest.companyId,
      approvalRequest.requestedBy,
      approvalRequest.approverId,
      userId
    );
  }
  const rule = await getApprovalRuleByAmount(
    client,
    approvalRequest.documentType,
    approvalRequest.companyId,
    approvalRequest.amount ?? undefined
  );

  if (!rule.data) {
    return false;
  }

  if (rule.data.defaultApproverId === userId) {
    return true;
  }

  const approverGroupIds = rule.data.approverGroupIds;
  if (!approverGroupIds || approverGroupIds.length === 0) {
    return false;
  }

  // Check if user ID is directly in approverGroupIds (for individual approvers)
  if (approverGroupIds.includes(userId)) {
    return true;
  }

  // Check if user belongs to any of the approver groups
  const userGroups = await client.rpc("groups_for_user", { uid: userId });
  const userGroupIds = userGroups.data || [];
  return approverGroupIds.some((groupId) => userGroupIds.includes(groupId));
}

export function canCancelRequest(
  approvalRequest: ApprovalRequestForCancelCheck,
  userId: string
): boolean {
  return (
    approvalRequest.requestedBy === userId &&
    approvalRequest.status === "Pending"
  );
}

export async function cancelApprovalRequest(
  client: SupabaseClient<Database>,
  id: string,
  userId: string
) {
  const existing = await client
    .from("approvalRequest")
    .select("id, status, requestedBy")
    .eq("id", id)
    .single();

  if (existing.error || !existing.data) {
    return { error: { message: "Approval request not found" }, data: null };
  }

  if (existing.data.status !== "Pending") {
    return {
      error: { message: "Approval request is not pending" },
      data: null
    };
  }

  if (existing.data.requestedBy !== userId) {
    return {
      error: { message: "Only the requester can cancel an approval request" },
      data: null
    };
  }

  const cancelled = await client
    .from("approvalRequest")
    .update({
      status: "Cancelled",
      updatedBy: userId,
      updatedAt: new Date().toISOString()
    })
    .eq("id", id)
    .in("status", approvalRequestStatus.from("Cancelled", ["Pending"]))
    .select("id")
    .maybeSingle();

  if (!cancelled.error && !cancelled.data) {
    return {
      error: { message: approvalRequestStatus.refusal(null, "Cancelled") },
      data: null
    };
  }
  return cancelled;
}

export async function canViewApprovalRequest(
  client: SupabaseClient<Database>,
  approvalRequest: ApprovalRequestForViewCheck,
  userId: string
): Promise<boolean> {
  if (approvalRequest.requestedBy === userId) {
    return true;
  }

  return canApproveRequest(
    client,
    {
      amount: approvalRequest.amount,
      documentType: approvalRequest.documentType,
      companyId: approvalRequest.companyId,
      requestedBy: approvalRequest.requestedBy,
      approverId: approvalRequest.approverId
    },
    userId
  );
}

export async function createApprovalRequest(
  client: SupabaseClient<Database>,
  request: CreateApprovalRequestInput & { amount?: number }
) {
  return client
    .from("approvalRequest")
    .insert([
      {
        documentType: request.documentType,
        documentId: request.documentId,
        requestedBy: request.requestedBy,
        amount: request.amount ?? null,
        companyId: request.companyId,
        createdBy: request.createdBy
      }
    ])
    .select("id")
    .single();
}

export async function deleteApprovalRule(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  await requireEntitlement(companyId, "APPROVAL_RULES");
  return client
    .from("approvalRule")
    .delete()
    .eq("id", id)
    .eq("companyId", companyId);
}

export async function getApprovalById(
  client: SupabaseClient<Database>,
  id: string
) {
  const baseRequest = await client
    .from("approvalRequest")
    .select("*")
    .eq("id", id)
    .single();

  if (baseRequest.error || !baseRequest.data) {
    return baseRequest;
  }

  const viewData = await client
    .from("approvalRequests")
    .select("documentReadableId, documentDescription")
    .eq("id", id)
    .single();

  return {
    data: {
      ...baseRequest.data,
      documentReadableId: viewData.data?.documentReadableId ?? null,
      documentDescription: viewData.data?.documentDescription ?? null
    },
    error: null
  };
}

export async function getApprovalRequestsByDocument(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  documentId: string
) {
  return client
    .from("approvalRequests")
    .select("*")
    .eq("documentType", documentType)
    .eq("documentId", documentId)
    .order("requestedAt", { ascending: false });
}

/**
 * The enabled rule whose tier covers the amount: the highest floor at or
 * below it. No rule without `APPROVAL_RULES`. The plan check degrades (a
 * failed plan read reads as no rule) unless `failClosed`, where it throws.
 */
export async function getApprovalRuleByAmount(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  companyId: string,
  amount?: number,
  options: { failClosed?: boolean } = {}
) {
  const entitled = options.failClosed
    ? await companyHasFeatureOrThrow(companyId, { feature: "APPROVAL_RULES" })
    : await companyHasFeature(companyId, { feature: "APPROVAL_RULES" });
  if (!entitled) {
    return { data: null, error: null };
  }

  let query = client
    .from("approvalRule")
    .select("*")
    .eq("documentType", documentType)
    .eq("companyId", companyId)
    .eq("enabled", true);

  if (amount !== undefined && amount !== null) {
    // The matching tier is the highest one whose floor is at or below the
    // amount; the next tier's floor is where its coverage ends.
    query = query.lte("lowerBoundAmount", amount);
  } else {
    query = query.eq("lowerBoundAmount", 0);
  }

  return query
    .order("lowerBoundAmount", { ascending: false })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
}

/**
 * The enabled method change rule for an item: the item's own rule, else the
 * company's fallback rule (no item), else null. Null when the company lacks
 * `APPROVAL_RULES`.
 */
export async function getMethodChangeRule(
  client: SupabaseClient<Database>,
  companyId: string,
  itemId: string
): Promise<{
  data: ApprovalRule | null;
  error: { message: string } | null;
}> {
  if (!(await companyHasFeature(companyId, { feature: "APPROVAL_RULES" }))) {
    return { data: null, error: null };
  }

  const [itemRule, fallbackRule] = await Promise.all([
    client
      .from("approvalRule")
      .select("*")
      .eq("documentType", "methodChangeRequest")
      .eq("companyId", companyId)
      .eq("enabled", true)
      .eq("itemId", itemId)
      .maybeSingle(),
    client
      .from("approvalRule")
      .select("*")
      .eq("documentType", "methodChangeRequest")
      .eq("companyId", companyId)
      .eq("enabled", true)
      .is("itemId", null)
      .maybeSingle()
  ]);

  if (itemRule.error) return { data: null, error: itemRule.error };
  if (fallbackRule.error) return { data: null, error: fallbackRule.error };

  return { data: itemRule.data ?? fallbackRule.data ?? null, error: null };
}

/** Of `itemIds`, the ones a method change rule covers (`getMethodChangeRule`), in one read. */
export async function itemsUnderMethodChangeRule(
  client: SupabaseClient<Database>,
  companyId: string,
  itemIds: readonly string[]
): Promise<{ data: Set<string>; error: { message: string } | null }> {
  if (
    itemIds.length === 0 ||
    !(await companyHasFeature(companyId, { feature: "APPROVAL_RULES" }))
  ) {
    return { data: new Set(), error: null };
  }
  // One rule per item at most, and one for the company: a short list.
  const rules = await fetchAllFromTable<{ id: string; itemId: string | null }>(
    client,
    "approvalRule",
    "id, itemId",
    (query) =>
      query
        .eq("documentType", "methodChangeRequest")
        .eq("companyId", companyId)
        .eq("enabled", true)
        .order("id")
  );
  if (rules.error) return { data: new Set(), error: rules.error };
  const ruled = new Set((rules.data ?? []).map((rule) => rule.itemId));
  return {
    data: new Set(
      ruled.has(null) ? itemIds : itemIds.filter((id) => ruled.has(id))
    ),
    error: null
  };
}

export async function getApproverUserIdsForRule(
  client: SupabaseClient<Database>,
  rule: Pick<ApprovalRule, "approverGroupIds" | "defaultApproverId">,
  options: { failClosed?: boolean } = {}
): Promise<string[]> {
  const groupIds = rule.approverGroupIds?.filter(Boolean) ?? [];
  const defaultId = rule.defaultApproverId ?? null;

  const fromGroups =
    groupIds.length > 0
      ? await client.rpc("users_for_groups", { groups: groupIds })
      : { data: [] as string[], error: null };

  if (fromGroups.error) {
    logger.error("getApproverUserIdsForRule: users_for_groups failed", {
      error: fromGroups.error
    });
    if (options.failClosed) throw new Error("Failed to read approver groups");
    return defaultId ? [defaultId] : [];
  }

  const ids = Array.isArray(fromGroups.data)
    ? (fromGroups.data as string[])
    : [];
  const combined = defaultId
    ? [...new Set([...ids, defaultId])]
    : [...new Set(ids)];
  return combined;
}

/**
 * "Notified of spend" cascade resolver. When a tiered approval lands at
 * a high tier, approvers of every enabled rule with a strictly lower
 * `lowerBoundAmount` get pinged — visibility into spend that bypassed
 * their tier. Returns deduped user IDs.
 */
export async function getLowerTierApproverUserIds(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  companyId: string,
  amount: number | null | undefined
): Promise<string[]> {
  if (amount == null) return [];

  const matched = await getApprovalRuleByAmount(
    client,
    documentType,
    companyId,
    amount
  );
  if (!matched.data) return [];

  const lowerRules = await client
    .from("approvalRule")
    .select("approverGroupIds, defaultApproverId")
    .eq("documentType", documentType)
    .eq("companyId", companyId)
    .eq("enabled", true)
    .lt("lowerBoundAmount", matched.data.lowerBoundAmount ?? 0);

  if (lowerRules.error || !lowerRules.data?.length) return [];

  const expanded = await Promise.all(
    lowerRules.data.map((rule) => getApproverUserIdsForRule(client, rule))
  );
  return [...new Set(expanded.flat())];
}

export async function getApprovalRuleById(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("approvalRule")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

export async function getApprovalRules(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client.from("approvalRule").select("*").eq("companyId", companyId);
}

export async function getApprovalRulesForApprover(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  companyId: string
) {
  return client
    .from("approvalRule")
    .select("*")
    .eq("documentType", documentType)
    .eq("companyId", companyId)
    .eq("enabled", true)
    .order("lowerBoundAmount", { ascending: false });
}

export async function getApprovalsForUser(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string,
  args?: GenericQueryFilters & ApprovalFilters
) {
  let query = client
    .from("approvalRequest")
    .select("*", { count: "exact" })
    .eq("companyId", companyId)
    .eq("requestedBy", userId);

  if (args?.documentType) {
    query = query.eq("documentType", args.documentType);
  }

  if (args?.status) {
    query = query.eq("status", args.status);
  }

  if (args?.dateFrom) {
    query = query.gte("requestedAt", args.dateFrom);
  }
  if (args?.dateTo) {
    query = query.lte("requestedAt", args.dateTo);
  }

  const requestedByUserBase = await query;

  // Get readable fields from view for requestedByUser
  const requestedByUser = await Promise.all(
    (requestedByUserBase.data || []).map(async (approval) => {
      const viewData = await client
        .from("approvalRequests")
        .select("documentReadableId, documentDescription")
        .eq("id", approval.id)
        .single();

      return {
        ...approval,
        documentReadableId: viewData.data?.documentReadableId ?? null,
        documentDescription: viewData.data?.documentDescription ?? null
      };
    })
  );

  let pendingQuery = client
    .from("approvalRequest")
    .select("*")
    .eq("companyId", companyId)
    .eq("status", "Pending")
    .neq("requestedBy", userId);

  if (args?.documentType) {
    pendingQuery = pendingQuery.eq("documentType", args.documentType);
  }

  if (args?.dateFrom) {
    pendingQuery = pendingQuery.gte("requestedAt", args.dateFrom);
  }
  if (args?.dateTo) {
    pendingQuery = pendingQuery.lte("requestedAt", args.dateTo);
  }

  const allPending = await pendingQuery;

  const pendingWithReadableFields = await Promise.all(
    (allPending.data || []).map(async (approval) => {
      const viewData = await client
        .from("approvalRequests")
        .select("documentReadableId, documentDescription")
        .eq("id", approval.id)
        .single();

      return {
        ...approval,
        documentReadableId: viewData.data?.documentReadableId ?? null,
        documentDescription: viewData.data?.documentDescription ?? null
      };
    })
  );

  const canApprovePromises = pendingWithReadableFields.map(async (approval) => {
    const canApprove = await canApproveRequest(
      client,
      {
        amount: approval.amount,
        documentType: approval.documentType,
        companyId: approval.companyId,
        requestedBy: approval.requestedBy,
        approverId: approval.approverId
      },
      userId
    );
    return canApprove ? approval : null;
  });

  const approvableByUser = (await Promise.all(canApprovePromises)).filter(
    (approval): approval is NonNullable<typeof approval> => approval !== null
  );

  const allApprovals = [...requestedByUser, ...approvableByUser];

  let filtered = allApprovals;
  if (args?.status && args.status !== "Pending") {
    filtered = allApprovals.filter((a) => a.status === args.status);
  }

  filtered.sort((a, b) => {
    const aDate = new Date(a.requestedAt).getTime();
    const bDate = new Date(b.requestedAt).getTime();
    return bDate - aDate;
  });

  if (args?.limit) {
    const offset = args.offset || 0;
    filtered = filtered.slice(offset, offset + args.limit);
  }

  return {
    data: filtered,
    count: requestedByUserBase.count ?? allApprovals.length,
    error: null
  };
}

export async function getLatestApprovalRequestForDocument(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  documentId: string
) {
  const baseRequest = await client
    .from("approvalRequest")
    .select("*")
    .eq("documentType", documentType)
    .eq("documentId", documentId)
    .eq("status", "Pending")
    .order("requestedAt", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (baseRequest.error || !baseRequest.data) {
    return baseRequest;
  }

  const viewData = await client
    .from("approvalRequests")
    .select("documentReadableId, documentDescription")
    .eq("id", baseRequest.data.id)
    .single();

  return {
    data: {
      ...baseRequest.data,
      documentReadableId: viewData.data?.documentReadableId ?? null,
      documentDescription: viewData.data?.documentDescription ?? null
    },
    error: null
  };
}

/**
 * Who approved a document and when, for printing on it. Reads the latest
 * request that was not cancelled, so a later Pending or Rejected request
 * clears an earlier approval. Takes the service role: approvalRequest has no
 * RLS policies.
 */
export async function getDocumentApproval(
  serviceRole: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  documentId: string,
  companyId: string
): Promise<{
  approvedBy: string | null;
  approvedById: string | null;
  approvedAt: string;
  /** The approver's signature file in the `signatures` bucket, if any. */
  signaturePath: string | null;
} | null> {
  const latest = await serviceRole
    .from("approvalRequest")
    .select(
      "status, decisionAt, decisionBy, decisionSignaturePath, decider:user!approvalRequest_decisionBy_fkey(fullName)"
    )
    .eq("documentType", documentType)
    .eq("documentId", documentId)
    .eq("companyId", companyId)
    .neq("status", "Cancelled")
    // A rejected edit (it kept the version it changed) leaves the document on
    // the approval before it, so it does not replace that approval.
    .or("status.neq.Rejected,hasPriorVersion.eq.false")
    .order("requestedAt", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latest.error) {
    logger.error("Failed to read the document approval", {
      documentType,
      documentId,
      error: latest.error
    });
    return null;
  }

  if (latest.data?.status !== "Approved" || !latest.data.decisionAt) {
    return null;
  }

  return {
    approvedBy: latest.data.decider?.fullName ?? null,
    approvedById: latest.data.decisionBy,
    approvedAt: latest.data.decisionAt,
    signaturePath: isOwnSignaturePath(
      latest.data.decisionBy,
      latest.data.decisionSignaturePath
    )
      ? latest.data.decisionSignaturePath
      : null
  };
}

export async function getPendingApprovalsForApprover(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  const allPending = await client
    .from("approvalRequest")
    .select("*")
    .eq("companyId", companyId)
    .eq("status", "Pending")
    .order("requestedAt", { ascending: false });

  if (allPending.error || !allPending.data) {
    return allPending;
  }

  const pendingWithReadableFields = await Promise.all(
    allPending.data.map(async (approval) => {
      const viewData = await client
        .from("approvalRequests")
        .select("documentReadableId, documentDescription")
        .eq("id", approval.id)
        .single();

      return {
        ...approval,
        documentReadableId: viewData.data?.documentReadableId ?? null,
        documentDescription: viewData.data?.documentDescription ?? null
      };
    })
  );

  // Use canApproveRequestInWindow to only show requests within user's specific
  // approval window. That check relies on the amount-matched rule, which
  // getApprovalRuleByAmount suppresses when APPROVAL_RULES is not entitled — so
  // a company that configured rules and then downgraded would lose every
  // in-flight pending request from this queue even though the document detail
  // route (canApproveRequest, which does not degrade) can still approve them.
  // Fall back to canApproveRequest when the feature is unavailable so existing
  // approvals stay discoverable; entitled companies keep the exact window check.
  const approvalRulesEnabled = await companyHasFeature(companyId, {
    feature: "APPROVAL_RULES"
  });
  const canApprovePromises = pendingWithReadableFields.map(async (approval) => {
    const approvalCheck = {
      amount: approval.amount,
      documentType: approval.documentType,
      companyId: approval.companyId,
      requestedBy: approval.requestedBy,
      approverId: approval.approverId,
      documentId: approval.documentId ?? undefined
    };
    const canApprove = approvalRulesEnabled
      ? await canApproveRequestInWindow(client, approvalCheck, userId)
      : await canApproveRequest(client, approvalCheck, userId);
    return canApprove ? approval : null;
  });

  const approvableByUser = (await Promise.all(canApprovePromises)).filter(
    (approval): approval is NonNullable<typeof approval> => approval !== null
  );

  return {
    data: approvableByUser,
    error: null
  };
}

export async function hasPendingApproval(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  documentId: string
): Promise<boolean> {
  const result = await client
    .from("approvalRequest")
    .select("id")
    .eq("documentType", documentType)
    .eq("documentId", documentId)
    .eq("status", "Pending")
    .limit(1);

  // Fail closed: "false" would unlock edits and skip the approval gate.
  if (result.error) {
    logger.error("Failed to check for a pending approval request", {
      documentType,
      documentId,
      error: result.error
    });
    throw new Error("Failed to read approval requests");
  }

  return result.data.length > 0;
}

/** The documents among `documentIds` that have a pending approval request. */
export async function pendingApprovalDocumentIds(
  client: SupabaseClient<Database>,
  args: {
    documentType: (typeof approvalDocumentType)[number];
    documentIds: string[];
    companyId: string;
  }
): Promise<Set<string>> {
  if (args.documentIds.length === 0) return new Set();
  const result = await client
    .from("approvalRequest")
    .select("documentId")
    .eq("documentType", args.documentType)
    .in("documentId", args.documentIds)
    .eq("companyId", args.companyId)
    .eq("status", "Pending");

  // Fail closed, as hasPendingApproval does.
  if (result.error) {
    logger.error("Failed to check for pending approval requests", {
      documentType: args.documentType,
      companyId: args.companyId,
      error: result.error
    });
    throw new Error("Failed to read approval requests");
  }

  return new Set(result.data.map((row) => row.documentId));
}

export async function isApprovalRequired(
  client: SupabaseClient<Database>,
  documentType: (typeof approvalDocumentType)[number],
  companyId: string,
  amount?: number
): Promise<boolean> {
  const config = await getApprovalRuleByAmount(
    client,
    documentType,
    companyId,
    amount
  );

  if (!config.data) {
    return false;
  }

  return config.data.enabled;
}

/**
 * Rejects a pending request and sets its document's rejected status. Joins
 * the transaction `db` already is, so a caller can undo what the request was
 * for in the same commit.
 */
export async function rejectRequest(
  db: Kysely<KyselyDatabase>,
  id: string,
  userId: string,
  notes?: string
) {
  // Pre-flight check: verify approval request exists and is pending
  const approvalRequest = await db
    .selectFrom("approvalRequest")
    .select(["id", "status", "documentType", "documentId", "companyId"])
    .where("id", "=", id)
    .executeTakeFirst();

  if (!approvalRequest) {
    return { error: { message: "Approval request not found" }, data: null };
  }

  if (approvalRequest.status !== "Pending") {
    return {
      error: { message: "Approval request is not pending" },
      data: null
    };
  }

  // Pinned to the request's own company — see approveRequest.
  const { documentType, documentId, companyId } = approvalRequest;
  if (adminApprovedDocumentTypes.includes(documentType)) {
    return { error: { message: ADMIN_APPROVED_DECISION_ERROR }, data: null };
  }
  if (documentDecidedTypes.includes(documentType)) {
    return { error: { message: DOCUMENT_DECIDED_ERROR }, data: null };
  }
  const now = new Date().toISOString();

  try {
    const result = await withTransaction(db, async (trx) => {
      // 1. Update approval request to "Rejected"
      const updatedApproval = await trx
        .updateTable("approvalRequest")
        .set({
          status: "Rejected",
          decisionBy: userId,
          decisionAt: now,
          decisionNotes: notes || null,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", id)
        .where(
          "status",
          "in",
          approvalRequestStatus.from("Rejected", ["Pending"])
        )
        .returning(["id", "documentType", "documentId"])
        .executeTakeFirst();

      if (!updatedApproval) {
        throw new MoveRefusedError(
          approvalRequestStatus.refusal(null, "Rejected")
        );
      }

      // 2. Update document status based on type
      if (documentType === "purchaseOrder") {
        const poUpdate = await trx
          .updateTable("purchaseOrder")
          .set({
            status: "Rejected",
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            purchaseOrderStatus.from("Rejected", ["Needs Approval"])
          )
          .returning(["id"])
          .executeTakeFirst();

        if (!poUpdate) {
          throw new MoveRefusedError(
            purchaseOrderStatus.refusal(null, "Rejected")
          );
        }
      }
      // Note: qualityDocument rejection doesn't change status (stays Draft),
      // and neither does changeOrder (stays Engineering Complete)

      if (documentType === "supplier") {
        const supplierUpdate = await trx
          .updateTable("supplier")
          .set({
            supplierStatus: "Rejected",
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where(
            "supplierStatus",
            "in",
            supplierSupplierStatus.from("Rejected")
          )
          .returning(["id"])
          .executeTakeFirst();

        if (!supplierUpdate) {
          throw new MoveRefusedError(
            supplierSupplierStatus.refusal(null, "Rejected")
          );
        }
      }

      if (documentType === "projectChangeRequest") {
        const changeRequestUpdate = await trx
          .updateTable("projectChangeRequest")
          .set({
            status: "Rejected",
            decidedBy: userId,
            decidedAt: now,
            decisionNotes: notes || null,
            updatedBy: userId,
            updatedAt: now
          })
          .where("id", "=", documentId)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            projectChangeRequestStatus.from("Rejected", ["In Review"])
          )
          .returning(["id"])
          .executeTakeFirst();

        if (!changeRequestUpdate) {
          throw new MoveRefusedError(
            projectChangeRequestStatus.refusal(null, "Rejected")
          );
        }
      }

      return updatedApproval;
    });

    return { data: result, error: null };
  } catch (error) {
    // Transaction automatically rolled back on error
    return {
      error: {
        message:
          error instanceof Error ? error.message : "Failed to process rejection"
      },
      data: null
    };
  }
}

type RuleApproverRefusal = {
  message: string;
  fieldErrors: Partial<Record<RuleApproverField, string>>;
};

// Approvers are user or group ids from the form, and the callers write with the
// service role: prove each group is the rule's company's, and each person one
// of its employees who can approve today (`canApproveByRule`). Otherwise a rule
// could name another tenant's users, or a request could wait on someone who
// cannot sign in. `approverGroupIds` mixes groups and individuals.
async function refuseRuleApprovers(
  client: SupabaseClient<Database>,
  companyId: string,
  rule: {
    approverGroupIds?: string[] | null;
    defaultApproverId?: string | null;
  }
): Promise<RuleApproverRefusal | null> {
  const approverIds = [...new Set(rule.approverGroupIds ?? [])];
  const userIds = [
    ...new Set(
      [...approverIds, rule.defaultApproverId].filter(
        (id): id is string => typeof id === "string" && id.length > 0
      )
    )
  ];
  if (userIds.length === 0) return null;

  const [groups, employees, users] = await Promise.all([
    approverIds.length > 0
      ? client
          .from("group")
          .select("id")
          .in("id", approverIds)
          .eq("companyId", companyId)
      : Promise.resolve({ data: [] as { id: string }[], error: null }),
    client
      .from("employee")
      .select("id, active")
      .in("id", userIds)
      .eq("companyId", companyId),
    client
      .from("user")
      .select("id, fullName, email, active, isConsoleOperator")
      .in("id", userIds)
  ]);
  const readError = groups.error ?? employees.error ?? users.error;
  if (readError) {
    logger.error("Failed to read an approval rule's approvers", {
      companyId,
      error: readError
    });
    return { message: "Failed to check the approvers", fieldErrors: {} };
  }

  const usersById = new Map((users.data ?? []).map((u) => [u.id, u]));
  const people = new Map<string, RuleApprover>();
  for (const employee of employees.data ?? []) {
    const user = usersById.get(employee.id);
    people.set(employee.id, {
      name: user?.fullName || user?.email || employee.id,
      active: employee.active && user?.active === true,
      isConsoleOperator: user?.isConsoleOperator ?? false
    });
  }

  const fieldErrors = ruleApproverFieldErrors(
    rule,
    new Set((groups.data ?? []).map((g) => g.id)),
    people
  );
  if (Object.keys(fieldErrors).length === 0) return null;
  logger.warning("Approval rule names approvers who cannot approve", {
    companyId,
    fieldErrors
  });
  return { message: Object.values(fieldErrors).join(". "), fieldErrors };
}

/**
 * Creates or updates an approval rule.
 *
 * @returns The saved rule's id, or an error. A `RuleApproverRefusal` error
 * names the approver fields to correct: someone outside the company, a
 * pending invitee, a deactivated person or a Console Operator account.
 * @throws EntitlementError when the company's plan has no approval rules.
 */
export async function upsertApprovalRule(
  client: SupabaseClient<Database>,
  rule: UpsertApprovalRuleInput
) {
  if ("id" in rule) {
    const existing = await client
      .from("approvalRule")
      .select("companyId")
      .eq("id", rule.id)
      .single();

    if (existing.error || !existing.data) {
      return {
        data: null,
        error: existing.error || { message: "Rule not found" }
      };
    }

    await requireEntitlement(existing.data.companyId, "APPROVAL_RULES");

    const refusal = await refuseRuleApprovers(
      client,
      existing.data.companyId,
      rule
    );
    if (refusal) return { data: null, error: refusal };
    if (!(await ruleItemInCompany(client, existing.data.companyId, rule))) {
      return { data: null, error: { message: "Item not found" } };
    }

    const updated = await client
      .from("approvalRule")
      .update(sanitize(withRuleItemScope(rule)))
      .eq("id", rule.id)
      .eq("companyId", existing.data.companyId)
      .select("id")
      .single();
    return withMethodChangeRuleConflict(updated);
  }

  await requireEntitlement(rule.companyId, "APPROVAL_RULES");

  const refusal = await refuseRuleApprovers(client, rule.companyId, rule);
  if (refusal) return { data: null, error: refusal };
  if (!(await ruleItemInCompany(client, rule.companyId, rule))) {
    return { data: null, error: { message: "Item not found" } };
  }

  const inserted = await client
    .from("approvalRule")
    .insert([withRuleItemScope(rule)])
    .select("id")
    .single();
  return withMethodChangeRuleConflict(inserted);
}

/**
 * A method change rule's item is the company's: the rule's item would
 * otherwise scope approvals to a row no one in the company can see.
 */
async function ruleItemInCompany(
  client: SupabaseClient<Database>,
  companyId: string,
  rule: UpsertApprovalRuleInput
): Promise<boolean> {
  const { itemId } = withRuleItemScope(rule);
  if (!itemId) return true;
  const item = await client
    .from("item")
    .select("id")
    .eq("id", itemId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (item.error) {
    logger.error("Failed to read the approval rule's item", {
      companyId,
      itemId,
      error: item.error
    });
    return false;
  }
  return item.data !== null;
}

// Only a method change rule is scoped to an item. Any other type clears it,
// so a stray form value never narrows a purchase order rule.
function withRuleItemScope<T extends UpsertApprovalRuleInput>(
  rule: T
): T & { itemId: string | null } {
  return {
    ...rule,
    itemId:
      rule.documentType === "methodChangeRequest" ? (rule.itemId ?? null) : null
  };
}

function withMethodChangeRuleConflict<
  R extends { data: unknown; error: unknown }
>(result: R): R | { data: null; error: { message: string } } {
  if (classify(result.error)?.kind === "duplicate") {
    return {
      data: null,
      error: { message: "This item already has a method change rule" }
    };
  }
  return result;
}
