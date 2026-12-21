// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash } from "node:crypto";
import {
  claimsFor,
  legacyGrants,
  REGISTRY_HASH
} from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { getCarbonServiceRole } from "../lib/supabase/client.server";
import type { Permission } from "../types";

const log = getLogger("auth");

// The registry hash retires records whose permissions a deploy reshaped.
const API_KEY_CACHE_PREFIX = `apikey:auth:${REGISTRY_HASH}:`;
// Short on purpose: the record carries the key's grants, expiry and rate limit,
// so a revoked or re-granted key can act for at most this long (saving or revoking
// a key, a grant write and a restore clear it at once). Negative results are cached too —
// a bad key hammering the endpoint must not hammer Postgres.
const API_KEY_CACHE_TTL_SECONDS = 30;

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export type ApiKeyRecord = {
  id: string;
  companyId: string;
  companyGroupId: string;
  createdBy: string;
  /** The key's grants, expanded per page for its company. */
  permissions: Record<string, Permission>;
  rateLimit: number;
  rateLimitWindow: "1m" | "1h" | "1d";
  expiresAt: string | null;
};

export function apiKeyCacheKey(keyHash: string): string {
  return `${API_KEY_CACHE_PREFIX}${keyHash}`;
}

/** The apiKey row for a raw key, through a ~30s Redis cache. */
export async function getApiKeyRecord(
  rawKey: string
): Promise<ApiKeyRecord | null> {
  const keyHash = hashApiKey(rawKey);
  try {
    const cached = await redis.get(apiKeyCacheKey(keyHash));
    // The literal string "null" is a cached negative — an unknown key we already
    // looked up. A Redis miss (null) falls through to the database.
    if (cached) return JSON.parse(cached) as ApiKeyRecord | null;
  } catch (e) {
    log.error("Failed to read api key cache", { error: e });
  }

  const { data, error } = await getCarbonServiceRole()
    .from("apiKey")
    .select(
      "id, companyId, ...company(companyGroupId), createdBy, rateLimit, rateLimitWindow, expiresAt, permission(companyId, module, page, level)"
    )
    .eq("keyHash", keyHash)
    .single();

  const record = data ? toApiKeyRecord(data) : null;

  if (!isApiKeyVerdict(error)) {
    const legacy = await loadLegacyApiKeyRecord(keyHash);
    if (legacy) return legacy;
    log.error("Failed to read api key record", { error });
    return null;
  }

  // Best-effort: a failed write (Redis down, fail-soft via @carbon/kv
  // withResilience) must never abort the request — we have the row from the DB.
  try {
    await redis.set(
      apiKeyCacheKey(keyHash),
      JSON.stringify(record),
      "EX",
      API_KEY_CACHE_TTL_SECONDS
    );
  } catch (e) {
    log.error("Failed to cache api key record", { error: e });
  }

  return record;
}

/**
 * Whether a lookup answered with the database's verdict on the key: found, or
 * "no rows" (PGRST116 from `.single()`). Only a verdict is cached: any other
 * error also yields a null row, and caching THAT would reject a valid key for
 * the full TTL over a momentary outage.
 */
export function isApiKeyVerdict(error: unknown): boolean {
  return !error || classify(error)?.kind === "notFound";
}

/**
 * TRANSITIONAL(#1958): the key's old `scopes` (`<module>_<action>: [companyIds]`)
 * as module grants, for a database the permission migrations have not reached
 * yet (no `permission` table to embed). Never cached: the next read after the
 * migrations must see the grants.
 */
async function loadLegacyApiKeyRecord(
  keyHash: string
): Promise<ApiKeyRecord | null> {
  const { data, error } = await getCarbonServiceRole()
    .from("apiKey")
    .select(
      "id, companyId, ...company(companyGroupId), createdBy, rateLimit, rateLimitWindow, expiresAt, scopes"
    )
    .eq("keyHash", keyHash)
    .single();
  if (error || !data) return null;
  return legacyApiKeyRecord(data);
}

/** TRANSITIONAL(#1958): a key row with its old `scopes`, as the record. */
export function legacyApiKeyRecord({
  scopes,
  ...key
}: ApiKeyRow & { scopes: unknown }): ApiKeyRecord {
  const keys =
    typeof scopes === "object" && scopes !== null && !Array.isArray(scopes)
      ? (scopes as Record<string, unknown>)
      : {};
  return {
    ...key,
    companyGroupId: key.companyGroupId as string,
    rateLimitWindow: key.rateLimitWindow as ApiKeyRecord["rateLimitWindow"],
    permissions: claimsFor(
      { grants: legacyGrants(keys, key.companyId, "key") },
      key.companyId
    ).permissions
  };
}

type ApiKeyRow = {
  id: string;
  companyId: string;
  companyGroupId: string | null;
  createdBy: string;
  rateLimit: number;
  rateLimitWindow: string;
  expiresAt: string | null;
};

/** A key row with its grants embedded, as the record: only its own company's grants count. */
export function toApiKeyRecord(
  row: ApiKeyRow & {
    permission: {
      companyId: string;
      module: string;
      page: string | null;
      level: string;
    }[];
  }
): ApiKeyRecord {
  const { permission, ...key } = row;
  const grants = permission
    .filter((grant) => grant.companyId === key.companyId)
    .map(({ module, page, level }) => ({
      subject: "key",
      module,
      page,
      level
    }));
  return {
    ...key,
    companyGroupId: key.companyGroupId as string,
    rateLimitWindow: key.rateLimitWindow as ApiKeyRecord["rateLimitWindow"],
    permissions: claimsFor({ grants }, key.companyId).permissions
  };
}

/** Drop the cached record for a key hash — call when the key is edited or revoked. */
export async function bustApiKeyCache(keyHash: string): Promise<void> {
  try {
    await redis.del(apiKeyCacheKey(keyHash));
  } catch (e) {
    log.error("Failed to bust api key cache", { error: e });
  }
}
