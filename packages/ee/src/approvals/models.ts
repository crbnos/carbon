// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { z } from "zod";
import { zfd } from "zod-form-data";

/** The approve / reject form every approval document type posts. */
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
  "documentForceDelete",
  "scrap"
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
  documentForceDelete: "Force Delete",
  scrap: "Scrap"
};

/**
 * Document types approved by the company's Admins (other than the one who
 * asked) instead of an approval rule's groups. No rule is configured for them.
 */
export const adminApprovedDocumentTypes: ApprovalDocumentType[] = [
  "purchaseOrderForceDelete",
  "documentForceDelete"
];

export function adminApprovalApproverIds(
  approverIds: string[],
  requestedBy: string,
  designatedApproverId?: string | null
): string[] {
  const others = approverIds.filter((id) => id !== requestedBy);
  const eligible =
    others.length > 0
      ? others
      : approverIds.includes(requestedBy)
        ? [requestedBy]
        : [];
  if (!designatedApproverId) return eligible;
  return eligible.includes(designatedApproverId) ? [designatedApproverId] : [];
}

/** Scrap is tiered by the estimated value of what is scrapped. */
export const approvalDocumentTypesWithAmounts: ApprovalDocumentType[] = [
  "purchaseOrder",
  "scrap"
];

/**
 * Where each tier of an amount-tiered rule set ends: the next enabled tier's
 * floor, null for the top tier. A disabled rule matches nothing, so it ends
 * no tier.
 */
export function tierCeilings(
  rules: { lowerBoundAmount: number | null; enabled: boolean | null }[]
): (lowerBoundAmount: number) => number | null {
  const floors = Array.from(
    new Set(
      rules.filter((rule) => rule.enabled).map((r) => r.lowerBoundAmount ?? 0)
    )
  ).sort((a, b) => a - b);
  return (lowerBoundAmount) =>
    floors.find((floor) => floor > lowerBoundAmount) ?? null;
}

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
  // 0 is a real floor: every document of the type needs approval.
  lowerBoundAmount: zfd.numeric(z.number().min(0).default(0)).optional(),
  enabled: zfd.checkbox()
});

export const approvalStatusType = [
  "Pending",
  "Approved",
  "Rejected",
  "Cancelled"
] as const;
