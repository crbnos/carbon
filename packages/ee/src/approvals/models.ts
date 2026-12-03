// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { z } from "zod";
import { zfd } from "zod-form-data";

// The approve / reject form every approval document type posts.
export const approvalDecisionValidator = z.object({
  approvalRequestId: z
    .string()
    .min(1, { message: "Approval request is required" }),
  decision: z.enum(["Approved", "Rejected"], {
    error: "Decision is required"
  }),
  notes: zfd.text(z.string().optional())
});

export const approvalDocumentType = [
  "purchaseOrder",
  "qualityDocument",
  "supplier",
  "projectChangeRequest",
  "changeOrder",
  "purchaseOrderForceDelete",
  "documentForceDelete"
] as const;

export type ApprovalDocumentType =
  Database["public"]["Enums"]["approvalDocumentType"];

export const approvalDocumentTypeLabel: Record<ApprovalDocumentType, string> = {
  purchaseOrder: "Purchase Order",
  qualityDocument: "Quality Document",
  supplier: "Supplier",
  projectChangeRequest: "Project change request",
  changeOrder: "Change Notice",
  purchaseOrderForceDelete: "Purchase Order Force Delete",
  documentForceDelete: "Force Delete"
};

/**
 * Document types approved by the company's Admins instead of an approval
 * rule's groups (`adminApprovalApproverIds`). No rule is configured for them.
 */
export const adminApprovedDocumentTypes: ApprovalDocumentType[] = [
  "purchaseOrderForceDelete",
  "documentForceDelete"
];

/**
 * Who may approve an Admin-approved request, from the company's approvers
 * (`getAdminApproverIds`): every one but the Admin who asked, or that Admin
 * alone when nobody else can. Empty when nobody can.
 */
export function adminApprovalApproverIds(
  approverIds: string[],
  requestedBy: string
): string[] {
  const others = approverIds.filter((id) => id !== requestedBy);
  if (others.length > 0) return others;
  return approverIds.includes(requestedBy) ? [requestedBy] : [];
}

export const approvalDocumentTypesWithAmounts: ApprovalDocumentType[] = [
  "purchaseOrder"
];

export const approvalFiltersValidator = z.object({
  documentType: z.enum(approvalDocumentType, {
    error: "Document type is required"
  }),
  status: zfd.text(z.string().optional()),
  dateFrom: zfd.text(z.string().optional()),
  dateTo: zfd.text(z.string().optional())
});

export const approvalRequestValidator = z.object({
  id: zfd.text(z.string().optional()),
  documentType: z.enum(approvalDocumentType, {
    error: "Document type is required"
  }),
  documentId: zfd.text(
    z.string().min(1, { message: "Document ID is required" })
  ),
  approverGroupIds: zfd.repeatableOfType(z.string()).optional()
});

export const approvalRuleValidator = z.object({
  id: zfd.text(z.string().optional()),
  documentType: z.enum(approvalDocumentType, {
    error: "Document type is required"
  }),
  approverGroupIds: z.array(
    z.string().min(1, { message: "Invalid selection" })
  ),
  defaultApproverId: zfd.text(z.string().optional()),
  lowerBoundAmount: zfd.numeric(z.number().gt(0).default(0)).optional(),
  enabled: zfd.checkbox()
});

export const approvalStatusType = [
  "Pending",
  "Approved",
  "Rejected",
  "Cancelled"
] as const;
