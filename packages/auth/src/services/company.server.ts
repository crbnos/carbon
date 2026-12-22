// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ownsCompany } from "@carbon/database/access";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { oncePerRead } from "@carbon/logger/context.server";
import { isInternalEmail } from "@carbon/utils/const";
import { companyPlanCacheKey, Edition } from "@carbon/utils/types";
import * as cookie from "cookie";
import { CarbonEdition, DOMAIN } from "../config/env";
import { getCarbonServiceRole } from "../lib/supabase/client.server";
import { authCookieName, getCookieDomain } from "../utils/cookie";

const logger = getLogger("auth", "company");

const cookieName = authCookieName("companyId");
const isTestEdition = CarbonEdition === Edition.Test;
const cookieDomain = isTestEdition ? undefined : getCookieDomain(DOMAIN);
// The same SameSite/Secure rules as the session cookie.
const attributes = {
  domain: cookieDomain,
  sameSite: isTestEdition ? ("none" as const) : ("lax" as const),
  secure: isTestEdition || !!cookieDomain
};

export function getCompanyId(request: Request): string | null {
  const cookieHeader = request.headers.get("Cookie");
  if (!cookieHeader) return null;
  return cookie.parse(cookieHeader)[cookieName] || null;
}

export function setCompanyId(companyId: string | null) {
  if (!companyId) {
    return cookie.serialize(cookieName, "", {
      path: "/",
      expires: new Date(0),
      ...attributes
    });
  }

  return cookie.serialize(cookieName, companyId, {
    path: "/",
    maxAge: 31536000, // 1 year
    ...attributes
  });
}

// Both plan lookups below run on almost every request, so they are cached in
// Redis and memoized per read request. The Stripe sync clears the plan key when
// it writes a row; the TTL covers every other writer.
const PLAN_CACHE_TTL_SECONDS = 5 * 60;
const carbonOwnedCacheKey = (companyId: string) => `carbonOwned:${companyId}`;

/**
 * The company's `companyPlan.planId`, or null when it has no plan row.
 *
 * Read via service role: `companyPlan`'s SELECT policy needs an authenticated
 * `auth.uid()`, which the anon `carbon-key` API-key client does not have, so a
 * read through the caller's client returns no row for a paying company.
 *
 * A failed read returns null without being cached. Callers treat null as the
 * lowest plan, so a transient failure must not stick for the whole TTL.
 */
export async function getCompanyPlanId(
  companyId: string
): Promise<string | null> {
  const plan = await readCompanyPlanId(companyId);
  return plan.ok ? plan.planId : null;
}

/** A company's plan as read: `ok: false` when the read failed, never "no plan". */
export type PlanRead = { ok: true; planId: string | null } | { ok: false };

/** The plan read itself: `ok: false` when it failed (logged), not "no plan". */
export function readCompanyPlanId(companyId: string): Promise<PlanRead> {
  return oncePerRead(`companyPlan:${companyId}`, () =>
    loadCompanyPlanId(companyId)
  );
}

/**
 * Decodes the cached value: `undefined` is a miss, `null` a cached "no plan row"
 * (stored as ""). Redis being down resolves null, so it reads as a miss.
 */
export function planIdFromCache(
  cached: string | null
): string | null | undefined {
  if (typeof cached !== "string") return undefined;
  return cached || null;
}

async function loadCompanyPlanId(companyId: string): Promise<PlanRead> {
  const cacheKey = companyPlanCacheKey(companyId);
  const cached = planIdFromCache(await redis.get(cacheKey));
  if (cached !== undefined) return { ok: true, planId: cached };

  const result = await getCarbonServiceRole()
    .from("companyPlan")
    .select("planId")
    .eq("id", companyId)
    .maybeSingle();

  const plan = toPlanRead(result);
  if (!plan.ok) {
    logger.error("Failed to read company plan", {
      companyId,
      error: result.error
    });
    return plan;
  }

  await redis.set(cacheKey, plan.planId ?? "", "EX", PLAN_CACHE_TTL_SECONDS);
  return plan;
}

/** A `companyPlan` read as a plan: `ok: false` when it failed, never "no plan". */
export function toPlanRead(result: {
  data: { planId: string | null } | null;
  error: unknown;
}): PlanRead {
  if (result.error) return { ok: false };
  return { ok: true, planId: result.data?.planId ?? null };
}

/**
 * Whether the user owns the company (`ownsCompany`: its group's `ownerId`), read
 * past RLS. The one server check behind billing; a failed read is no owner.
 */
export async function isCompanyOwner(
  companyId: string,
  userId: string | null
): Promise<boolean> {
  if (!userId) return false;
  const owner = await readCompanyOwnerId(companyId);
  return owner.ok && ownsCompany(owner.ownerId, userId);
}

/**
 * The company's owner: its group's `ownerId`, read past RLS. `ok: false` when
 * the read failed (logged); `ownerId: null` when the group has no owner.
 */
async function readCompanyOwnerId(
  companyId: string
): Promise<{ ok: true; ownerId: string | null } | { ok: false }> {
  const company = await getCarbonServiceRole()
    .from("company")
    .select("companyGroup(ownerId)")
    .eq("id", companyId)
    .maybeSingle();
  if (company.error) {
    logger.error("Failed to read company owner", {
      companyId,
      error: company.error
    });
    return { ok: false };
  }
  return { ok: true, ownerId: company.data?.companyGroup?.ownerId ?? null };
}

/**
 * Refuse, with a 403, a route caller who does not own the company
 * (`isCompanyOwner`).
 */
export async function requireCompanyOwner(auth: {
  companyId: string;
  userId: string;
}): Promise<void> {
  if (!(await isCompanyOwner(auth.companyId, auth.userId))) {
    throw new Response("Only the company owner can manage billing", {
      status: 403
    });
  }
}

/**
 * True when the company's group owner has a Carbon-internal email. These
 * companies get top-tier plan access without billing — the runtime analogue of
 * the `STRIPE_BYPASS_COMPANY_IDS` list, keyed on owner identity instead of a
 * hardcoded id. Use only as a fallback after the normal plan check.
 */
export async function isCarbonOwnedCompany(
  companyId: string
): Promise<boolean> {
  return (await carbonOwnedState(companyId)) ?? false;
}

/**
 * `isCarbonOwnedCompany` for enforcement that must fail closed: a failed owner
 * read throws instead of reading as not Carbon-owned.
 *
 * @throws Error when the company or its owner cannot be read.
 */
export async function isCarbonOwnedCompanyOrThrow(
  companyId: string
): Promise<boolean> {
  const owned = await carbonOwnedState(companyId);
  if (owned === null) throw new Error("Failed to read company owner");
  return owned;
}

function carbonOwnedState(companyId: string): Promise<boolean | null> {
  return oncePerRead(`carbonOwned:${companyId}`, () =>
    loadCarbonOwnedState(companyId)
  );
}

/** Null when the company or its owner could not be read. */
async function loadCarbonOwnedState(
  companyId: string
): Promise<boolean | null> {
  const cacheKey = carbonOwnedCacheKey(companyId);
  const cached = await redis.get(cacheKey);
  if (cached === "1" || cached === "0") return cached === "1";

  const company = await readCompanyOwnerId(companyId);
  if (!company.ok) return null;

  let owned = false;
  const { ownerId } = company;
  if (ownerId) {
    const owner = await getCarbonServiceRole()
      .from("user")
      .select("email")
      .eq("id", ownerId)
      .maybeSingle();
    if (owner.error) {
      logger.error("Failed to read company owner email", {
        companyId,
        error: owner.error
      });
      return null;
    }
    owned = isInternalEmail(owner.data?.email);
  }

  await redis.set(cacheKey, owned ? "1" : "0", "EX", PLAN_CACHE_TTL_SECONDS);
  return owned;
}
