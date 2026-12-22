// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { isConsoleOperatorEmail } from "@carbon/utils/const";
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
  "methodChangeRequest",
  "methodRelease",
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
  methodChangeRequest: "Method change",
  methodRelease: "Method release",
  scrap: "Scrap"
};

/**
 * Document types whose approval runs ERP work the generic approve cannot: a
 * method release activates the version. Their own operations decide them.
 */
export const documentDecidedTypes: ApprovalDocumentType[] = ["methodRelease"];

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

export type RuleApprover = {
  name: string;
  /** Active as a user and as an employee of the rule's company. */
  active: boolean;
  isConsoleOperator: boolean;
};

/**
 * Whether an approval rule may name this person as an approver. A pending
 * invitee or a deactivated person cannot sign in to approve, and a Console
 * Operator account signs in to the MES only, so a request waiting on any of
 * them waits on nobody.
 */
export function canApproveByRule(
  person: Pick<RuleApprover, "active" | "isConsoleOperator">
): boolean {
  return person.active && !person.isConsoleOperator;
}

/**
 * `canApproveByRule` for a person from the ERP's people list, which carries
 * `employee.active` and knows a Console Operator account only by its email.
 */
export function listedPersonCanApprove(person: {
  active?: boolean;
  email?: string | null;
}): boolean {
  return canApproveByRule({
    active: person.active !== false,
    isConsoleOperator: isConsoleOperatorEmail(person.email)
  });
}

export type RuleApproverField = "approverGroupIds" | "defaultApproverId";

/**
 * Field errors for the approvers a rule names, empty when every one may
 * approve. `approverGroupIds` mixes groups and people: an id that is neither
 * one of `groupIds` nor a key of `people` (the company's employees) is not
 * found.
 */
export function ruleApproverFieldErrors(
  rule: {
    approverGroupIds?: string[] | null;
    defaultApproverId?: string | null;
  },
  groupIds: ReadonlySet<string>,
  people: ReadonlyMap<string, RuleApprover>
): Partial<Record<RuleApproverField, string>> {
  const errors: Partial<Record<RuleApproverField, string>> = {};
  const approvers = [...new Set(rule.approverGroupIds ?? [])].filter(
    (id) => !groupIds.has(id)
  );
  const approversError = approverError(approvers, people);
  if (approversError) errors.approverGroupIds = approversError;
  if (rule.defaultApproverId) {
    const defaultError = approverError([rule.defaultApproverId], people);
    if (defaultError) errors.defaultApproverId = defaultError;
  }
  return errors;
}

function approverError(
  ids: string[],
  people: ReadonlyMap<string, RuleApprover>
): string | null {
  const named: RuleApprover[] = [];
  for (const id of ids) {
    const person = people.get(id);
    if (!person) return "Approver not found";
    named.push(person);
  }
  const inactive = named.filter((p) => !p.active).map((p) => p.name);
  const consoleOperators = named
    .filter((p) => p.active && p.isConsoleOperator)
    .map((p) => p.name);
  const messages: string[] = [];
  if (inactive.length > 0) {
    messages.push(`Not an active employee: ${inactive.join(", ")}`);
  }
  if (consoleOperators.length > 0) {
    messages.push(
      `Console Operator accounts cannot approve: ${consoleOperators.join(", ")}`
    );
  }
  return messages.length > 0 ? messages.join(". ") : null;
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
  /** Scopes a `methodChangeRequest` rule to one item; empty is the fallback rule. */
  itemId: zfd.text(z.string().optional()),
  enabled: zfd.checkbox()
});

export const approvalStatusType = [
  "Pending",
  "Approved",
  "Rejected",
  "Cancelled"
] as const;
