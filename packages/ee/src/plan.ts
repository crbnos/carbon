// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { isInternalEmail } from "@carbon/utils/const";
import { Edition, Plan } from "@carbon/utils/types";
import type { IntegrationID } from "./index";

/**
 * Source of truth: which plans grant which feature. Both client
 * (`usePlanGate`) and server (`plan.server.ts`) read from here.
 */
export const FEATURE_PLANS = {
  API_KEYS: [Plan.Business, Plan.Partner],
  WEBHOOKS: [Plan.Business, Plan.Partner],
  // The MCP server (POST /api/mcp) — machine/agent access to the ERP tools.
  // Off on Community/Starter; enforced at the single route choke point via
  // companyHasFeature, covering both the OAuth-connector and carbon-key paths.
  MCP: [Plan.Business, Plan.Partner],
  INTEGRATIONS: [Plan.Business, Plan.Partner],
  SALES_RULES: [Plan.Business, Plan.Partner],
  AUDIT_LOG: [Plan.Business, Plan.Partner],
  EMAIL_NOTIFICATIONS: [Plan.Business, Plan.Partner],
  STORAGE_RULES: [Plan.Business, Plan.Partner],
  CUSTOMER_PORTALS: [Plan.Business, Plan.Partner],
  AI_AGENT: [Plan.Business, Plan.Partner],
  WORKFLOWS: [Plan.Business, Plan.Partner],
  FORECAST: [Plan.Business, Plan.Partner],
  TWO_FACTOR: [Plan.Business, Plan.Partner],
  // Authoring RBAC — creating/editing employee types, editing an individual
  // user's permissions, and console (kiosk) mode. Community ships an
  // "everyone is an admin" experience: you can add users but not author roles
  // or modify permissions.
  PERMISSIONS: [Plan.Business, Plan.Partner],
  // Tiered document-approval rules (POs by amount, quality docs, suppliers).
  APPROVAL_RULES: [Plan.Business, Plan.Partner],
  // Company backup / restore (self-service export + restore of company data).
  BACKUPS: [Plan.Business, Plan.Partner],
  // Projects Phase 3: planning groups pool projects with project stock into
  // one MRP netting segment, with live pegging and distribution at receipt.
  PLANNING_GROUPS: [Plan.Business, Plan.Partner],
  // Cost Plus billing, Percent Complete revenue and the contract loss provision.
  PROJECT_REVENUE: [Plan.Business, Plan.Partner],
  // Indirect rates, burden, earned value and project budget control.
  GOVERNMENT_CONTRACTING: [Plan.Business, Plan.Partner],
  // SCIM 2.0 provisioning: an identity provider adds, updates and removes
  // employees at /scim/v2 (`@carbon/ee/scim.server`).
  SCIM: [Plan.Business, Plan.Partner]
} as const satisfies Record<string, Plan[]>;

export type Feature = keyof typeof FEATURE_PLANS;

/**
 * Integration ids that bypass the `INTEGRATIONS` plan gate. Add ids here for
 * integrations that should remain available on every plan.
 */
export const INTEGRATION_WHITELIST = new Set<IntegrationID>(["email"]);

export function isIntegrationWhitelisted(id: string) {
  return INTEGRATION_WHITELIST.has(id as IntegrationID);
}

/**
 * Whether this user sees an `internalOnly` integration as "Coming soon" and
 * cannot install it. Carbon staff (`isInternalEmail`) can, in any company, and
 * so can a user with early access (`hasIntegrationEarlyAccess`, `plan.server`).
 * Only Carbon Cloud gates it: a self-hosted instance configures its own OAuth
 * app and has no Carbon staff to install it.
 *
 * It gates the install only. A company where it was installed keeps it, so
 * its own admins can open, reconnect and uninstall it.
 */
export function isIntegrationComingSoon(
  integration: { id: string; internalOnly?: boolean },
  {
    edition,
    email,
    hasEarlyAccess
  }: {
    edition: Edition;
    email: string | null | undefined;
    hasEarlyAccess: boolean;
  }
): boolean {
  return (
    integration.internalOnly === true &&
    edition === Edition.Cloud &&
    !isInternalEmail(email) &&
    !hasEarlyAccess
  );
}

/**
 * Whether `userId` is an entry of a comma-separated id list. Spaces and quotes
 * around an entry are ignored, so a list pasted with them still matches.
 */
export function isListedUserId(
  list: string | null | undefined,
  userId: string | null | undefined
): boolean {
  if (!list || !userId) return false;
  return list
    .split(",")
    .some((entry) => entry.replace(/^[\s"']+|[\s"']+$/g, "") === userId);
}

export type PlanRequirement = Plan | Plan[];

export type GateSpec =
  | { feature: Feature; plan?: never }
  | { feature?: never; plan: PlanRequirement };

export function resolveRequirement(spec: GateSpec): Plan[] {
  if (spec.feature) return [...FEATURE_PLANS[spec.feature]];
  return Array.isArray(spec.plan) ? spec.plan : [spec.plan];
}

export function planMeetsRequirement(
  current: Plan,
  requirement: Plan[]
): boolean {
  if (requirement.length === 0) return true;
  return requirement.includes(current);
}

/** A failed plan read is unknown, never refused: a caller that tears something down on `false` must not on a blip. */
export function planGateState(
  passes: boolean,
  readOk: boolean
): boolean | null {
  if (passes) return true;
  return readOk ? false : null;
}

export function defaultUpgradeMessage(requirement: Plan[]): string {
  if (requirement.length === 1 && requirement[0] === Plan.Business) {
    return "Upgrade to the Business plan to enable this feature.";
  }
  return "Upgrade your plan to enable this feature.";
}
