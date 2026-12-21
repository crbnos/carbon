// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Resolve an incoming Carbon API request to an AuthedContext.
//
// v1 and the MCP endpoint accept an API key, sent as `Authorization: Bearer crbn_…`
// (the convention the rest.carbon.ms proxy uses) or the raw `carbon-key` header, and
// a user's OAuth access token as `Authorization: Bearer …`. A key acts as its
// creator; a token acts as its user, which is what the shop-floor operations need
// (a key can't say which operator did the work). The per-operation check is the
// service function's gate, which reads the permissions the key or user holds.
import { originOf } from "@carbon/api/service-fn.server";
import { authorizeApiKey, hashOAuthSecret } from "@carbon/auth/auth.server";
import {
  getCarbonServiceRole,
  getUserScopedClient
} from "@carbon/auth/client.server";
import { getUserClaims } from "@carbon/auth/users.server";
import { admits, userActor } from "@carbon/database/access";
import { Ratelimit, redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import type { AuthedContext } from "./base.server";
import { requestCredential } from "./credential";

const logger = getLogger("erp", "api", "authenticate");

/**
 * A raw API key as an AuthedContext. Shared by the v1 HTTP transport and the
 * MCP endpoint's carbon-key branch. No gate: each operation's service
 * function checks the key's grants in its own gate.
 */
export async function apiKeyContext(
  request: Request,
  rawKey: string
): Promise<AuthedContext> {
  const { client, companyId, companyGroupId, userId, permissions, origin } =
    await authorizeApiKey(rawKey, {}, request);

  return {
    client,
    companyId,
    companyGroupId,
    userId,
    authKind: "api-key",
    permissions,
    role: null,
    origin
  };
}

/**
 * OAuth requests a user may make in a minute, on each surface (v1, MCP).
 * Keyed by user, not by token, so minting extra tokens does not multiply it;
 * an API key's own limit is checked in `authorizeApiKey`. Redis, not the
 * Postgres limiter: `apiKeyRateLimit` has a foreign key to `apiKey`, so it
 * cannot count a user.
 */
const OAUTH_RATE_LIMIT = 60;

/**
 * The OAuth limiter. Each surface counts under its own key prefix
 * (`v1-oauth:`, `mcp-oauth:`), so one does not spend the other's budget.
 */
export const oauthRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(OAUTH_RATE_LIMIT, "1 m")
});

/** The 429 an OAuth caller over its limit gets, with when to retry. */
export function oauthRateLimitResponse(
  { reset, remaining }: { reset: number; remaining: number },
  headers: Record<string, string> = {}
): Response {
  const retryAfterSeconds = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
    status: 429,
    headers: {
      "X-RateLimit-Limit": OAUTH_RATE_LIMIT.toString(),
      "X-RateLimit-Remaining": remaining.toString(),
      "X-RateLimit-Reset": reset.toString(),
      "Retry-After": retryAfterSeconds.toString(),
      ...headers
    }
  });
}

/** The v1 caller: an API key, or a user's OAuth access token. */
export async function resolveApiContext(
  request: Request
): Promise<AuthedContext> {
  const credential = requestCredential(request.headers);
  if (!credential) {
    throw new Response(
      "Unauthorized: send your API key or OAuth access token as `Authorization: Bearer …`.",
      { status: 401 }
    );
  }
  if (credential.scheme === "apiKey") {
    return apiKeyContext(request, credential.key);
  }

  const identity = await findOAuthToken(credential.token);
  if (!identity) {
    throw new Response(
      "Unauthorized: the API key or OAuth access token is not valid.",
      { status: 401 }
    );
  }
  const limited = await oauthRatelimit.limit(`v1-oauth:${identity.userId}`);
  if (!limited.success) throw oauthRateLimitResponse(limited);

  const context = await oauthContext(identity, request);
  if (!context) {
    throw new Response(
      "Unauthorized: this OAuth access token's user is no longer an employee of its company.",
      { status: 401 }
    );
  }
  return context;
}

/** Who an OAuth access token was issued to, and for which company. */
export type OAuthIdentity = { userId: string; companyId: string };

/**
 * The identity behind an OAuth (MCP connector) access token, or null when the
 * token is unknown or expired. Only the token is read — the caller rate-limits
 * on the identity before `oauthContext` does the heavier work.
 */
export async function findOAuthToken(
  accessToken: string
): Promise<OAuthIdentity | null> {
  const token = await getCarbonServiceRole()
    .from("oauthToken")
    .select("userId, companyId, expiresAt")
    .eq("accessToken", hashOAuthSecret(accessToken))
    .maybeSingle();

  if (!token.data) return null;
  if (new Date(token.data.expiresAt) < new Date()) return null;
  return { userId: token.data.userId, companyId: token.data.companyId };
}

/**
 * The AuthedContext an OAuth token acts with, or null when its user may no
 * longer use it.
 *
 * A token carries no permissions of its own. It acts as its user does NOW in
 * the token's company: an employee there (a user removed from the company, or
 * turned into a customer/supplier portal account, loses the connector with it),
 * gated per operation on that user's live permissions.
 */
export async function oauthContext(
  { userId, companyId }: OAuthIdentity,
  request: Request
): Promise<AuthedContext | null> {
  const [company, claims, client] = await Promise.all([
    getCarbonServiceRole()
      .from("company")
      .select("companyGroupId")
      .eq("id", companyId)
      .single(),
    getUserClaims(userId, companyId),
    getUserScopedClient(userId)
  ]);

  if (!admits(userActor(claims), companyId, "employee")) {
    return null;
  }
  if (!company.data) {
    logger.error("Failed to read the OAuth token's company", {
      companyId,
      userId,
      error: company.error
    });
    throw new Error(`Failed to read company ${companyId} for an OAuth token`);
  }

  return {
    client,
    companyId,
    // A company with no group carries "", as a session does.
    companyGroupId: company.data.companyGroupId ?? "",
    userId,
    authKind: "oauth",
    permissions: claims.permissions,
    // `admits(…, "employee")` passed only for the employee role.
    role: "employee",
    origin: originOf(request)
  };
}
