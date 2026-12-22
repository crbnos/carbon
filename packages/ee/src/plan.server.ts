// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  getCompanyPlanId,
  isCarbonOwnedCompany,
  isCarbonOwnedCompanyOrThrow,
  readCompanyPlanId
} from "@carbon/auth/company.server";
import { flash } from "@carbon/auth/session.server";
// `@carbon/env`, not the `@carbon/auth` barrel: that one brings React and the
// form kit into every module the plan gate guards.
import {
  CarbonEdition,
  INTEGRATION_EARLY_ACCESS_USER_IDS,
  STRIPE_BYPASS_COMPANY_IDS
} from "@carbon/env";
import { flags } from "@carbon/env/flags.server";
import { redirect } from "@carbon/utils/redirect";
import { Edition, normalizePlanId, Plan } from "@carbon/utils/types";
import {
  defaultUpgradeMessage,
  type GateSpec,
  isListedUserId,
  planGateState,
  planMeetsRequirement,
  resolveRequirement
} from "./plan";

function isBypassCompany(companyId: string): boolean {
  if (!STRIPE_BYPASS_COMPANY_IDS) return false;
  return STRIPE_BYPASS_COMPANY_IDS.split(",")
    .map((id) => id.trim())
    .includes(companyId);
}

/**
 * Whether this user may install an `internalOnly` integration on Carbon Cloud
 * without a Carbon email (`isIntegrationComingSoon`): the
 * `integration-early-access` flag is on for their email in this company, or their id
 * is listed in `INTEGRATION_EARLY_ACCESS_USER_IDS`. The flag's rules name the
 * users and their company, because each user also needs access to the app on
 * the provider's side (the Onshape app, in Onshape). The env list stays as a
 * fallback until a flags source is live; remove it once the users it lists
 * have flag rules.
 */
export async function hasIntegrationEarlyAccess({
  companyId,
  userId,
  email
}: {
  companyId: string;
  userId: string;
  email: string;
}): Promise<boolean> {
  return (
    isListedUserId(INTEGRATION_EARLY_ACCESS_USER_IDS, userId) ||
    flags.bool("integration-early-access", { companyId, email })
  );
}

// The plan read is `getCompanyPlanId` (`@carbon/auth`): service role, cached, and
// shared with the API-key plan gate in `authorize`. A failed read
// normalizes to the lowest plan, which turns plan-gated ENFORCEMENT (storage/sales
// rules) off — fail-open. Callers are UI gates and evaluators that should not 500
// on a transient blip.
async function getCompanyPlan(companyId: string): Promise<Plan> {
  return normalizePlanId(await getCompanyPlanId(companyId));
}

/**
 * The plan id to feed CLIENT-SIDE gating (`usePlanGate` / `usePlan`). It reads
 * the SAME durable source the server enforces here — `companyPlan` — plus the
 * bypass/carbon-owned grants, so the UI can never disagree with enforcement.
 *
 * The old `/x` loader sourced this from the Stripe/Redis customer cache
 * (`getStripeCustomerByCompanyId().planId`), which can go stale and gate a
 * customer whose real plan is correct — e.g. a live Partner shown an "Upgrade to
 * Business" overlay with their API keys hidden, while their keys still worked
 * because the API auth path reads `companyPlan` directly.
 *
 * Precedence mirrors `companyPlanState`: bypass → companyPlan → carbon-owned.
 * Returns `null` off Cloud (the client neutralizes gating there anyway).
 */
export async function getPlan(companyId: string): Promise<string | null> {
  if (CarbonEdition !== Edition.Cloud) return null;
  if (isBypassCompany(companyId)) return Plan.Partner;

  // Reads via service role for the same reason as `getCompanyPlan` — the read
  // must not depend on the caller's RLS scope.
  const planId = await getCompanyPlanId(companyId);
  if (planId) return planId;

  // No durable plan row (never subscribed). Carbon-owned companies still get
  // Business-tier access; everyone else resolves to Unknown → gated.
  if (await isCarbonOwnedCompany(companyId)) return Plan.Business;
  return null;
}

/**
 * Whether the company's plan meets `spec`; self-hosted and bypass-listed
 * companies always pass. `null` when the plan read failed: a caller that tears
 * something down on `false` must not on a blip.
 */
async function companyPlanState(
  companyId: string,
  spec: GateSpec,
  isCarbonOwned: (companyId: string) => Promise<boolean> = isCarbonOwnedCompany
): Promise<boolean | null> {
  if (CarbonEdition !== Edition.Cloud) return true;
  if (isBypassCompany(companyId)) return true;

  const plan = await readCompanyPlanId(companyId);
  const current = normalizePlanId(plan.ok ? plan.planId : null);
  if (planMeetsRequirement(current, resolveRequirement(spec))) return true;
  return planGateState(await isCarbonOwned(companyId), plan.ok);
}

type RequirePlanArgs = {
  request: Request;
  companyId: string;
  redirectTo: string;
  message?: string;
} & GateSpec;

/** Throws a redirect with flash error when the plan check fails. */
export async function requirePlan({
  request,
  companyId,
  redirectTo,
  message,
  ...spec
}: RequirePlanArgs): Promise<void> {
  if (CarbonEdition !== Edition.Cloud) return;
  if (isBypassCompany(companyId)) return;

  const requirement = resolveRequirement(spec as GateSpec);
  const current = await getCompanyPlan(companyId);

  if (
    !planMeetsRequirement(current, requirement) &&
    !(await isCarbonOwnedCompany(companyId))
  ) {
    throw redirect(
      redirectTo,
      await flash(request, {
        success: false,
        message: message ?? defaultUpgradeMessage(requirement)
      })
    );
  }
}

/**
 * Whether the company's plan meets `spec`, with the **Community** edition ALWAYS
 * gated: it has no license, so a plan-gated feature is off regardless of the
 * (absent) plan row. Enterprise/Test self-hosted PASS; Cloud is plan-based;
 * bypass-listed and carbon-owned companies pass.
 *
 * Use this (not `requirePlan`) for features that must be BLOCKED on Community —
 * RBAC authoring, console/kiosk mode — rather than merely paywalled on Cloud.
 * `requirePlan` deliberately passes every non-Cloud edition (a self-hosted
 * feature toggle), which is wrong for these.
 *
 * A failed plan read answers false, so a runtime path degrades. A lock that
 * must report a failed read as an error, not as "not entitled", reads
 * `companyFeatureState` (`subjectEntitlement`, `canRunBulkAction`).
 */
export async function companyHasFeature(
  companyId: string,
  spec: GateSpec
): Promise<boolean> {
  return (await companyFeatureState(companyId, spec)) === true;
}

/** `companyHasFeature`, but `null` when the plan could not be read. */
export async function companyFeatureState(
  companyId: string,
  spec: GateSpec
): Promise<boolean | null> {
  if (CarbonEdition === Edition.Community) return false;
  return companyPlanState(companyId, spec);
}

/**
 * `companyHasFeature` for enforcement that must fail closed: a failed plan or
 * Carbon-owner read throws instead of reading as the lowest plan, which would
 * turn the feature's rules off.
 *
 * @throws Error when the plan or the company's owner cannot be read.
 */
export async function companyHasFeatureOrThrow(
  companyId: string,
  spec: GateSpec
): Promise<boolean> {
  if (CarbonEdition === Edition.Community) return false;
  const state = await companyPlanState(
    companyId,
    spec,
    isCarbonOwnedCompanyOrThrow
  );
  if (state === null) throw new Error("Failed to read company plan");
  return state;
}

/** Throws a redirect with flash when `companyHasFeature` is false. */
export async function requireFeature({
  request,
  companyId,
  redirectTo,
  message,
  ...spec
}: RequirePlanArgs): Promise<void> {
  if (await companyHasFeature(companyId, spec as GateSpec)) return;

  throw redirect(
    redirectTo,
    await flash(request, {
      success: false,
      message:
        message ?? defaultUpgradeMessage(resolveRequirement(spec as GateSpec))
    })
  );
}
