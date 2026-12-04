// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  getCompanyPlanId,
  getCompanyPlanIdOrThrow,
  isCarbonOwnedCompany,
  isCarbonOwnedCompanyOrThrow
} from "@carbon/auth/company.server";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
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
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  defaultUpgradeMessage,
  type GateSpec,
  isListedUserId,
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
// shared with the API-key plan gate in `requirePermissions`. A failed read
// normalizes to the lowest plan, which turns plan-gated ENFORCEMENT (storage/sales
// rules) off — fail-open. Callers are UI gates and evaluators that should not 500
// on a transient blip; enforcement that must fail closed uses
// `companyHasFeatureOrThrow`.
//
// The `_client` param is kept for call-site compatibility; the read never goes
// through the caller's client, whose RLS scope can hide the plan row.
async function getCompanyPlan(
  _client: SupabaseClient<Database>,
  companyId: string
): Promise<Plan> {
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
 * Precedence mirrors `companyHasPlan`: bypass → companyPlan → carbon-owned.
 * Returns `null` off Cloud (the client neutralizes gating there anyway).
 */
export async function getPlan(
  _client: SupabaseClient<Database>,
  companyId: string
): Promise<string | null> {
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

/** Self-hosted and bypass-listed companies always pass. */
export async function companyHasPlan(
  _client: SupabaseClient<Database>,
  companyId: string,
  spec: GateSpec
): Promise<boolean> {
  return meetsPlan(companyId, spec, {
    planId: getCompanyPlanId,
    carbonOwned: isCarbonOwnedCompany
  });
}

// The precedence every plan check shares: self-hosted, bypass list, the plan
// row, Carbon-owned. The readers decide what a failed read becomes.
async function meetsPlan(
  companyId: string,
  spec: GateSpec,
  read: {
    planId: (companyId: string) => Promise<string | null>;
    carbonOwned: (companyId: string) => Promise<boolean>;
  }
): Promise<boolean> {
  if (CarbonEdition !== Edition.Cloud) return true;
  if (isBypassCompany(companyId)) return true;

  const current = normalizePlanId(await read.planId(companyId));
  if (planMeetsRequirement(current, resolveRequirement(spec))) return true;
  return read.carbonOwned(companyId);
}

type RequirePlanArgs = {
  request: Request;
  client: SupabaseClient<Database>;
  companyId: string;
  redirectTo: string;
  message?: string;
} & GateSpec;

/** Throws a redirect with flash error when the plan check fails. */
export async function requirePlan({
  request,
  client,
  companyId,
  redirectTo,
  message,
  ...spec
}: RequirePlanArgs): Promise<void> {
  if (CarbonEdition !== Edition.Cloud) return;
  if (isBypassCompany(companyId)) return;

  const requirement = resolveRequirement(spec as GateSpec);
  const current = await getCompanyPlan(client, companyId);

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
 * Like `companyHasPlan`, but the **Community** edition is ALWAYS gated: it has no
 * license, so a plan-gated feature is off regardless of the (absent) plan row.
 * Enterprise/Test self-hosted PASS; Cloud is plan-based; bypass/carbon-owned as
 * in `companyHasPlan`.
 *
 * Use this (not `companyHasPlan`/`requirePlan`) for features that must be BLOCKED
 * on Community — RBAC authoring, console/kiosk mode — rather than merely paywalled
 * on Cloud. `companyHasPlan` deliberately returns true for every non-Cloud edition
 * (a self-hosted feature toggle), which is wrong for these.
 */
export async function companyHasFeature(
  client: SupabaseClient<Database>,
  companyId: string,
  spec: GateSpec
): Promise<boolean> {
  if (CarbonEdition === Edition.Community) return false;
  return companyHasPlan(client, companyId, spec);
}

/**
 * `companyHasFeature` for enforcement that must fail closed: on Cloud a failed
 * plan read, or a failed Carbon-owned read, throws instead of reading as the
 * lowest plan, which would turn the feature's rules off. Reads that succeed
 * answer as `companyHasFeature` does.
 */
export async function companyHasFeatureOrThrow(
  _client: SupabaseClient<Database>,
  companyId: string,
  spec: GateSpec
): Promise<boolean> {
  if (CarbonEdition === Edition.Community) return false;
  return meetsPlan(companyId, spec, {
    planId: getCompanyPlanIdOrThrow,
    carbonOwned: isCarbonOwnedCompanyOrThrow
  });
}

/** Throws a redirect with flash when `companyHasFeature` is false. */
export async function requireFeature({
  request,
  client,
  companyId,
  redirectTo,
  message,
  ...spec
}: RequirePlanArgs): Promise<void> {
  if (await companyHasFeature(client, companyId, spec as GateSpec)) return;

  throw redirect(
    redirectTo,
    await flash(request, {
      success: false,
      message:
        message ?? defaultUpgradeMessage(resolveRequirement(spec as GateSpec))
    })
  );
}
