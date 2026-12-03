// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { admits, type Gate, userActor } from "@carbon/database/access";
import {
  ApiKeyNotFoundError,
  checkApiKeyRateLimit
} from "@carbon/database/ratelimit";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { addLogContext, oncePerRequest } from "@carbon/logger/context.server";
import { annotateRequestSpan } from "@carbon/logger/span";
import {
  getClientIp,
  originOf,
  type RequestOrigin
} from "@carbon/utils/headers";
import { reasonText } from "@carbon/utils/reason-text";
import { redirect, safePath } from "@carbon/utils/redirect";
import { Edition, Plan } from "@carbon/utils/types";
import {
  isAuthRetryableFetchError,
  type AuthSession as SupabaseAuthSession,
  type SupabaseClient
} from "@supabase/supabase-js";
import { createHash } from "crypto";
import { data } from "react-router";
import {
  CARBON_TEST_SIGN_IN,
  CarbonEdition,
  ERP_URL,
  IS_LOCAL_DEV,
  IS_VERCEL,
  MES_URL,
  REFRESH_ACCESS_TOKEN_THRESHOLD,
  STRIPE_BYPASS_COMPANY_IDS,
  SUPABASE_JWT_SECRET,
  SUPABASE_URL,
  VERCEL_URL
} from "../config/env";
import { getCarbon, getCarbonAPIKeyClient } from "../lib/supabase/client";
import {
  getCarbonForRequest,
  getCarbonServiceRole,
  getUserScopedClient,
  requestFetch
} from "../lib/supabase/client.server";
import type { AuthSession, CompanyRole, Permission } from "../types";
import { consoleRefusalBody } from "../utils/console-refusal";
import { allowsBypassSignIn } from "../utils/dev-bypass";
import { path } from "../utils/path";
import { error } from "../utils/result";
import {
  type ApiKeyRecord,
  getApiKeyRecord,
  hashApiKey
} from "./api-key.server";
import { logAuthEvent } from "./auth-events.server";
import { getCompanyPlanId, isCarbonOwnedCompany } from "./company.server";
import { resolveConsolePinIn } from "./console-pin.server";
import {
  postedFromPage,
  refusalOutcome,
  routeRefusalReason,
  sessionAccess,
  unpinnedRefusal
} from "./session-access";
import {
  destroyAuthSession,
  flash,
  requireAuthSession
} from "./session.server";
import { getCompaniesForUser } from "./users";
import { getUserClaims } from "./users.server";

const log = getLogger("auth");

export { logAuthEvent } from "./auth-events.server";
export { staysOnForm } from "./session-access";

// Each matched loader used to build its own Supabase client for identical
// credentials; `createClient` is not free and they are interchangeable. Both are
// bound to the request (`requestFetch`).
const serviceRoleForRequest = () =>
  oncePerRequest("carbon:service-role", () => getCarbonServiceRole());

export async function createEmailAuthAccount(
  email: string,
  password: string,
  meta?: Record<string, unknown>
) {
  const { data, error } = await getCarbonServiceRole().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: {
      ...meta
    }
  });

  if (!data.user || error) return null;

  return data.user;
}

export async function deleteAuthAccount(
  client: SupabaseClient<Database>,
  userId: string
) {
  // Sequential: a failed auth delete leaves both records intact and retryable.
  const supabaseDelete = await client.auth.admin.deleteUser(userId);
  if (supabaseDelete.error) return null;

  const carbonDelete = await client.from("user").delete().eq("id", userId);
  if (carbonDelete.error) {
    // Auth user is gone but the app row remains; log so it can be found and cleaned up.
    log.error(
      "deleteAuthAccount: user table cleanup failed after auth delete",
      {
        userId,
        error: carbonDelete.error
      }
    );
    return null;
  }

  return true;
}

export async function getAuthAccountByAccessToken(accessToken: string) {
  const { data, error } =
    await getCarbonServiceRole().auth.getUser(accessToken);

  if (!data.user || error) return null;

  return data.user;
}

export function hashOAuthSecret(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

// The API-key record cache lives in its own module; re-exported here so
// `@carbon/auth/auth.server` stays the only subpath consumers import.
export {
  type ApiKeyRecord,
  apiKeyCacheKey,
  bustApiKeyCache,
  getApiKeyRecord,
  hashApiKey
} from "./api-key.server";

/** Why an API key was turned away, as the HTTP answer to give. */
export type ApiKeyRefusal = {
  status: 401 | 403 | 429;
  message: string;
  headers?: Record<string, string>;
};

/**
 * A raw API key authenticated: its record (through the cache), unexpired,
 * within its rate limit, and its company on a plan with API access. Every
 * caller presenting a key goes through it: `authorize` and the postings'
 * caller check. Once per request, so the rate limit counts a request once
 * however many gates it meets; safe for a credential, since nothing inside the
 * request can revoke the key and then expect the same request to see it.
 */
export function authenticateApiKey(
  rawKey: string
): Promise<
  { key: ApiKeyRecord; refusal: null } | { key: null; refusal: ApiKeyRefusal }
> {
  return oncePerRequest(`apikey:authenticate:${hashApiKey(rawKey)}`, () =>
    loadAuthenticatedApiKey(rawKey)
  );
}

async function loadAuthenticatedApiKey(
  rawKey: string
): Promise<
  { key: ApiKeyRecord; refusal: null } | { key: null; refusal: ApiKeyRefusal }
> {
  const refuse = (refusal: ApiKeyRefusal) => ({ key: null, refusal }) as const;
  const key = await getApiKeyRecord(rawKey);
  if (!key) return refuse({ status: 401, message: "Invalid API key" });

  if (key.expiresAt && new Date(key.expiresAt) < new Date()) {
    return refuse({ status: 401, message: "API key has expired" });
  }

  let rl: Awaited<ReturnType<typeof checkApiKeyRateLimit>>;
  try {
    rl = await checkApiKeyRateLimit(
      getCarbonServiceRole(),
      key.id,
      key.rateLimit,
      key.rateLimitWindow
    );
  } catch (err) {
    // The key was deleted while its auth record was still cached — that is a
    // revoked credential, not a server error.
    if (err instanceof ApiKeyNotFoundError) {
      return refuse({ status: 401, message: "Invalid API key" });
    }
    throw err;
  }
  if (!rl.success) {
    return refuse({
      status: 429,
      message: "Rate limit exceeded",
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-RateLimit-Limit": rl.limit.toString(),
        "X-RateLimit-Remaining": rl.remaining.toString(),
        "X-RateLimit-Reset": rl.resetAt.toString(),
        "Retry-After": Math.ceil((rl.resetAt - Date.now()) / 1000).toString()
      }
    });
  }

  // API access is a Business-tier feature. Self-hosted editions and
  // bypass-listed companies are never gated.
  if (CarbonEdition === Edition.Cloud) {
    const isBypass = STRIPE_BYPASS_COMPANY_IDS
      ? STRIPE_BYPASS_COMPANY_IDS.split(",")
          .map((id: string) => id.trim())
          .includes(key.companyId)
      : false;
    if (
      !isBypass &&
      (await getCompanyPlanId(key.companyId)) === Plan.Starter &&
      !(await isCarbonOwnedCompany(key.companyId))
    ) {
      return refuse({
        status: 403,
        message:
          "API access requires the Business plan and above. Please upgrade your plan to use API keys."
      });
    }
  }

  return { key, refusal: null };
}

export function makeAuthSession(
  supabaseSession: SupabaseAuthSession | null,
  companyId: string,
  companyGroupId: string,
  options?: { mfaVerified?: boolean }
): AuthSession | null {
  if (!supabaseSession) return null;

  if (!supabaseSession.refresh_token)
    throw new Error("User should have a refresh token");

  if (!supabaseSession.user?.email)
    throw new Error("User should have an email");

  return {
    accessToken: supabaseSession.access_token,
    companyId,
    companyGroupId,
    refreshToken: supabaseSession.refresh_token,
    userId: supabaseSession.user.id,
    email: supabaseSession.user.email,
    expiresIn:
      (supabaseSession.expires_in ?? 3000) - REFRESH_ACCESS_TOKEN_THRESHOLD,
    expiresAt: supabaseSession.expires_at ?? -1,
    // Session-lock/termination clocks (NIST 3.1.10/3.1.11). Stamped at every mint
    // AND on the refresh rebuild; refreshAuthSession then re-preserves the original
    // createdAt/lastActiveAt so a silent token refresh never resets either clock.
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    ...(options?.mfaVerified ? { mfaVerified: true } : {})
  };
}

let missingSecretLogged = false;

/**
 * Console mode is read from the auth session; the pin-in from the SIGNED
 * `console-pin-{companyId}` cookie, re-validated against the database on every
 * request (`resolveConsolePinIn`): a forged, legacy, stale or foreign cookie,
 * a pinned user who is not an active employee of this company, or console mode
 * switched off for the company all read as nobody pinned in. Without
 * `SUPABASE_JWT_SECRET` no operator client can be signed: `"unavailable"`.
 */
async function getPinnedOperator(
  request: Request,
  companyId: string,
  sessionUserId: string,
  consoleMode: boolean
): Promise<string | null | "unavailable"> {
  if (!consoleMode) return null;
  if (!SUPABASE_JWT_SECRET) {
    // Logged once per process: every request of a terminal lands here.
    if (!missingSecretLogged) {
      missingSecretLogged = true;
      log.error(
        "Console mode is on but SUPABASE_JWT_SECRET is not set: no operator can pin in",
        { companyId }
      );
    }
    return "unavailable";
  }
  const pinIn = await resolveConsolePinIn(request, companyId, sessionUserId);
  return pinIn?.userId ?? null;
}

/** How a gate authenticates, beside the pages it needs. */
export type GateOptions = {
  /** A service-role client for an employee, instead of the user's RLS client. */
  bypassRls?: boolean;
  /**
   * Also admit a signed-in user who is not an employee of the company: a
   * customer or supplier portal account, or a user with no role there
   * (onboarding before their first company). Only for routes that act on the
   * user's own identity; everything else holds company data they must not
   * reach.
   */
  allowPortalAccounts?: boolean;
  /** Admit a console terminal with nobody pinned in: only for routes that keep it running and write no business data. */
  consoleUnpinned?: true;
};

/** The caller `authorize` authenticated. */
export type Caller = {
  client: SupabaseClient<Database>;
  companyId: string;
  companyGroupId: string;
  email: string;
  userId: string;
  sessionUserId: string;
  consoleMode: boolean;
  caller: "session" | "apiKey";
  /**
   * The acting user's claims (`userId`'s: the pinned operator on a console
   * terminal, else the session user), or the API key's grants, per page.
   */
  permissions: Record<string, Permission>;
  /** The acting user's role in the company; `null` for an API key. */
  role: CompanyRole | null;
  /** Where the request came from: the operations read it as `ctx.origin`. */
  origin: RequestOrigin;
};

/**
 * A raw API key as a caller, refused unless it holds `gate`. A refusal is
 * thrown as the HTTP answer (401, 403 or 429): a caller presenting a key is
 * on the machine path, never the /login redirect a session gets.
 */
export async function authorizeApiKey(
  rawKey: string,
  gate: Gate,
  request: Request
): Promise<Caller> {
  const { key, refusal } = await authenticateApiKey(rawKey);
  if (refusal) {
    throw new Response(refusal.message, {
      status: refusal.status,
      headers: refusal.headers
    });
  }
  // Lets traces tell a script from a person at the keyboard.
  annotateRequestSpan({ "carbon.caller": "apiKey" });
  const { companyId, companyGroupId, createdBy: userId } = key;
  addLogContext({ companyId, userId });

  if (
    !admits({ type: "apiKey", permissions: key.permissions }, companyId, gate)
  ) {
    throw new Response("API key lacks required permissions", {
      status: 403
    });
  }

  return {
    client: getCarbonAPIKeyClient(rawKey, requestFetch(request)),
    companyId,
    companyGroupId,
    userId,
    sessionUserId: userId,
    email: "",
    consoleMode: false,
    caller: "apiKey",
    permissions: key.permissions,
    role: null,
    origin: originOf(request)
  };
}

let loaderRefusal: "in-place" | "redirect" = "redirect";

/**
 * Called once at server start: `"in-place"` answers a refused GET with a 403 on the same URL;
 * the default sends the person home.
 */
export function registerLoaderRefusal(mode: "in-place" | "redirect") {
  loaderRefusal = mode;
}

async function requirePermissions(
  request: Request,
  gate: Gate,
  options: GateOptions
): Promise<Caller> {
  const apiKey = request.headers.get("carbon-key");
  if (apiKey) return authorizeApiKey(apiKey, gate, request);

  const authSession = await requireAuthSession(request);
  const { accessToken, companyId, companyGroupId, email, userId } = authSession;
  addLogContext({ companyId, userId });
  const consoleMode = authSession.console === companyId;

  const [sessionClaims, pinned] = await Promise.all([
    getUserClaims(userId, companyId),
    getPinnedOperator(request, companyId, userId, consoleMode)
  ]);
  const pinnedOperator = pinned === "unavailable" ? null : pinned;
  const effectiveUserId = pinnedOperator ?? userId;

  if (
    unpinnedRefusal({
      consoleMode,
      pinnedIn: pinnedOperator !== null,
      optedIn: options.consoleUnpinned === true
    })
  ) {
    // A 403, never a sign-out: the terminal stays signed in and the MES shell shows the PIN pad, or why it cannot.
    throw data(
      consoleRefusalBody(
        pinned === "unavailable" ? "consoleUnavailable" : "consoleUnpinned"
      ),
      { status: 403 }
    );
  }

  const { claims: myClaims, refusedBy } = sessionAccess(
    companyId,
    gate,
    options,
    sessionClaims,
    effectiveUserId === userId
      ? null
      : await getUserClaims(effectiveUserId, companyId)
  );

  if (refusedBy) {
    // A customer or supplier portal account is a member of the company too,
    // and holds a few permissions, but no route in the apps is theirs: portal
    // pages are share links served with the service role. A 403, not a
    // redirect: there is no page in the apps to send them to.
    const portal =
      refusedBy.role === "customer" || refusedBy.role === "supplier";
    logAuthEvent("permission_denied", {
      userId,
      actor: email,
      companyId,
      ip: getClientIp(request) ?? undefined,
      reason: portal
        ? `${refusedBy.role} portal account`
        : JSON.stringify({
            gate,
            ...options,
            ...(effectiveUserId !== userId ? { operator: effectiveUserId } : {})
          })
    });
    if (portal) throw new Response("Forbidden", { status: 403 });
    if (refusedBy.role === null) {
      throw redirect("/", await destroyAuthSession(request));
    }
    const reason = routeRefusalReason(
      gate,
      userActor(refusedBy),
      companyId,
      // The terminal's own account refused on `{}`: no page would help.
      effectiveUserId !== userId && refusedBy === sessionClaims
    );
    switch (
      refusalOutcome({
        method: request.method,
        fromPage: postedFromPage(request),
        inPlace: loaderRefusal === "in-place"
      })
    ) {
      case "in-place-403":
        // Plain text, so a resource route (a PDF link) shows a readable sentence too.
        throw new Response(reasonText(reason), {
          status: 403,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      case "back-to-page": {
        // A thrown non-redirect would replace the page with the error boundary, so go back to it.
        const page = new URL(request.headers.get("Referer")!);
        throw redirect(
          `${page.pathname}${page.search}`,
          await flash(request, error({ reason }, "Access Denied"))
        );
      }
      case "redirect":
        throw redirect(
          path.to.authenticatedRoot,
          await flash(request, error({ reason }, "Access Denied"))
        );
    }
  }

  return {
    client:
      options.bypassRls && myClaims.role === "employee"
        ? serviceRoleForRequest()
        : consoleMode && effectiveUserId !== userId
          ? // The pinned operator's own RLS client, so reads and writes are theirs.
            await oncePerRequest(`carbon:operator:${effectiveUserId}`, () =>
              getUserScopedClient(effectiveUserId)
            )
          : getCarbonForRequest(accessToken, request),
    companyId,
    companyGroupId,
    email,
    userId: effectiveUserId,
    sessionUserId: userId,
    consoleMode,
    caller: "session",
    permissions: myClaims.permissions,
    role: myClaims.role,
    origin: originOf(request)
  };
}

/**
 * The pages a route needs and the lowest level on each:
 * `{ "inventory.receipts": "Edit" }`. A list passes when any one gate does
 * (`anyOf`, `@carbon/database/access`).
 */
export type { Gate };

/** What a caller's operations need, as another gate can also state it. */
export type CallerAuth = Pick<
  Caller,
  | "client"
  | "companyId"
  | "companyGroupId"
  | "userId"
  | "caller"
  | "permissions"
  | "role"
  | "origin"
>;

/**
 * The app's operations, as `authorize` returns them. An app with service
 * functions states their type once:
 * `declare module "@carbon/auth/auth.server" { interface Register { api: Api<Router> } }`.
 */
export interface Register {}

type RegisteredApi = Register extends { api: infer A } ? A : never;

/** A caller, with the operations bound to them. */
export type Authorized<A extends CallerAuth> = A & { api: RegisteredApi };

let bindApi: ((auth: CallerAuth) => unknown) | null = null;

/** Called once at server start: how `api` is built for a caller. */
export function registerApi(bind: (auth: CallerAuth) => unknown) {
  bindApi = bind;
}

/** `authorize` for a caller another gate authenticated: the Onshape panel's bearer token (`authorizePanel`). */
export function authorize<A extends CallerAuth>(
  caller: A
): Promise<Authorized<A>>;
/**
 * The caller of this request, refused unless they hold `gate`, with the
 * operations bound to them:
 * `const { api, companyId } = await authorize(request, { "sales.customers": "View" })`.
 * With no gate, any employee or API key of the company passes (`admits`);
 * each call on `api` is still checked against its own permission. `options`
 * sets the service-role client and portal access.
 */
export function authorize(
  request: Request,
  gate?: Gate,
  options?: GateOptions
): Promise<Authorized<Caller>>;
export async function authorize(
  from: Request | CallerAuth,
  gate: Gate = {},
  options: GateOptions = {}
): Promise<Authorized<CallerAuth>> {
  const auth =
    from instanceof Request
      ? await requirePermissions(from, gate, options)
      : from;
  let api: unknown;
  // Bound on first read: most loaders never call a service function.
  return Object.defineProperty({ ...auth }, "api", {
    enumerable: true,
    get() {
      if (!bindApi) {
        throw new Error("authorize(): the app has not called registerApi");
      }
      api ??= bindApi(auth);
      return api;
    }
  }) as Authorized<CallerAuth>;
}

export async function resetPassword(accessToken: string, password: string) {
  const { error } = await getCarbon(accessToken).auth.updateUser({
    password
  });

  if (error) return null;

  return true;
}

export async function sendInviteByEmail(
  email: string,
  data?: Record<string, unknown>
) {
  return getCarbonServiceRole().auth.admin.inviteUserByEmail(email, {
    redirectTo: `${VERCEL_URL}/callback`,
    data
  });
}

export async function sendMagicLink(
  email: string,
  // The app's own origin. VERCEL_URL is only correct for the app it was set
  // for — in local dev crbn writes the ERP url (or a localhost fallback) into
  // .env.local, so an MES started outside `crbn up` would send its first-login
  // magic link back to the wrong origin. MES passes getMESUrl().
  origin?: string,
  // Where the user was headed before they were sent to log in.
  redirectTo?: string
) {
  const destination = safePath(redirectTo, "");
  return getCarbonServiceRole().auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: `${origin ?? VERCEL_URL}/callback${
        destination ? `?redirectTo=${encodeURIComponent(destination)}` : ""
      }`
    }
  });
}

export {
  type BotProtection,
  botProtection,
  verifyBotProtection
} from "./bot-protection.server";

export function getMagicLinkErrorMessage(error: { code?: string }): string {
  switch (error.code) {
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return "Too many sign-in attempts. Please try again later.";
    default:
      return "Failed to send magic link";
  }
}

// DEV_BYPASS_EMAIL signs a developer in with no magic link, so it is a local
// stack's convenience and nothing else: refuse it anywhere the env says this
// is a real deployment (production, preview, or self-hosted), whatever the
// variable happens to be set to there. The browser tests run the production
// build on this machine, which is no deployment (`allowsBypassSignIn`).
export async function signInWithBypassEmail(
  email: string
): Promise<AuthSession | null> {
  if (
    !allowsBypassSignIn({
      isLocalDev: IS_LOCAL_DEV,
      isVercel: IS_VERCEL,
      testSignIn: CARBON_TEST_SIGN_IN,
      urls: [ERP_URL, MES_URL, SUPABASE_URL]
    })
  ) {
    log.error("DEV_BYPASS_EMAIL sign-in refused outside local development", {
      actor: email
    });
    return null;
  }
  const client = getCarbonServiceRole();

  const { data: linkData, error: linkError } =
    await client.auth.admin.generateLink({ type: "magiclink", email });

  if (linkError || !linkData?.properties?.hashed_token) return null;

  const { data: sessionData, error: verifyError } = await client.auth.verifyOtp(
    { token_hash: linkData.properties.hashed_token, type: "magiclink" }
  );

  if (verifyError || !sessionData?.session) return null;

  const companies = await getCompaniesForUser(
    client,
    sessionData.session.user.id
  );
  const { data: companyRecord } = await client
    .from("company")
    .select("companyGroupId")
    .eq("id", companies?.[0] ?? "")
    .single();

  // Local-dev shortcut only — never challenged, so mark it verified up front
  // or the MFA re-check would bounce a bypass user who has a factor enrolled.
  return makeAuthSession(
    sessionData.session,
    companies?.[0] ?? "",
    companyRecord?.companyGroupId ?? "",
    { mfaVerified: true }
  );
}

export async function signInWithEmail(email: string, password: string) {
  const client = getCarbonServiceRole();
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password
  });

  if (!data.session || error) return null;
  const companies = await getCompaniesForUser(client, data.user.id);

  const { data: companyRecord } = await client
    .from("company")
    .select("companyGroupId")
    .eq("id", companies?.[0] ?? "")
    .single();

  return makeAuthSession(
    data.session,
    companies?.[0] ?? "",
    companyRecord?.companyGroupId ?? ""
  );
}

export async function refreshAccessToken(
  refreshToken?: string,
  companyId?: string,
  companyGroupId?: string
): Promise<AuthSession | null> {
  if (!refreshToken) return null;

  const session = await refreshSessionOnce(refreshToken);
  if (!session) return null;

  return makeAuthSession(session, companyId!, companyGroupId!);
}

// A page's parallel requests all refresh the same token and hit GoTrue's per-IP
// limit: share one refresh in-process, then via Redis for GoTrue's reuse interval.
const SHARED_REFRESH_TTL_SECONDS = 10;
const refreshesInFlight = new Map<
  string,
  Promise<SupabaseAuthSession | null>
>();

function getSharedRefreshKey(refreshToken: string) {
  return `auth:refresh:${createHash("sha256")
    .update(refreshToken)
    .digest("hex")}`;
}

function refreshSessionOnce(
  refreshToken: string
): Promise<SupabaseAuthSession | null> {
  const key = getSharedRefreshKey(refreshToken);
  const inFlight = refreshesInFlight.get(key);
  if (inFlight) return inFlight;

  const refresh = refreshSessionShared(key, refreshToken);
  refreshesInFlight.set(key, refresh);
  const clear = () => {
    refreshesInFlight.delete(key);
  };
  refresh.then(clear, clear);
  return refresh;
}

async function refreshSessionShared(
  key: string,
  refreshToken: string
): Promise<SupabaseAuthSession | null> {
  try {
    const shared = await redis.get(key);
    if (shared) return JSON.parse(shared) as SupabaseAuthSession;
  } catch (e) {
    log.error("Failed to read shared session refresh", { error: e });
  }

  const client = getCarbonServiceRole();

  const { data, error } = await client.auth.refreshSession({
    refresh_token: refreshToken
  });

  // Sign-in unreachable or busy (auth-js has already retried the first
  // while it could) is not a dead session: answer 503 and keep the cookie.
  // Only a token sign-in turns away ends the session.
  if (error && (isAuthRetryableFetchError(error) || error.status === 429)) {
    throw new Response(
      "Carbon could not reach sign-in. Try again in a moment.",
      {
        status: 503
      }
    );
  }
  if (!data.session || error) return null;

  // Only a success is shared: a refused token is refused again on its own.
  try {
    await redis.set(
      key,
      JSON.stringify(data.session),
      "EX",
      SHARED_REFRESH_TTL_SECONDS
    );
  } catch (e) {
    log.error("Failed to share session refresh", { error: e });
  }

  return data.session;
}

// `requireAuthSession(request, { verify: true })` costs a full GoTrue round-trip
// on the critical path of every authenticated request, and the ERP/MES shells
// re-run it on every navigation. 60s takes it off the hot path while bounding
// how long a revoked account keeps being accepted. (Signing out doesn't revoke
// an access token either way — a JWT stays valid until it expires — so the
// window that actually matters here is admin deletion/deactivation.)
const AUTH_VERIFY_CACHE_TTL_SECONDS = 60;

function getAuthVerifyCacheKey(accessToken: string) {
  return `auth:verify:${createHash("sha256")
    .update(accessToken)
    .digest("hex")}`;
}

export async function verifyAuthSession(authSession: AuthSession) {
  const cacheKey = getAuthVerifyCacheKey(authSession.accessToken);

  try {
    if (await redis.get(cacheKey)) return true;
  } catch (e) {
    log.error("Failed to read cached auth verification", { error: e });
  }

  const authAccount = await getAuthAccountByAccessToken(
    authSession.accessToken
  );
  const isValid = Boolean(authAccount);

  // Only positive verdicts are cached. `getAuthAccountByAccessToken` also
  // returns null on a transient network error, so caching a failure would turn
  // one blip into a minute of forced logouts.
  if (isValid) {
    try {
      await redis.set(cacheKey, "1", "EX", AUTH_VERIFY_CACHE_TTL_SECONDS);
    } catch (e) {
      log.error("Failed to cache auth verification", { error: e });
    }
  }

  return isValid;
}

export async function signInWithPasskey(
  userId: string,
  email: string
): Promise<AuthSession | null> {
  const serviceRole = getCarbonServiceRole();

  // Generate a one-time magic link without sending an email
  const { data: linkData, error: linkError } =
    await serviceRole.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: VERCEL_URL }
    });

  if (linkError || !linkData.properties?.hashed_token) return null;

  const { data: sessionData, error: sessionError } =
    await serviceRole.auth.verifyOtp({
      token_hash: linkData.properties.hashed_token,
      type: "magiclink"
    });

  if (sessionError || !sessionData.session) return null;

  const companies = await getCompaniesForUser(serviceRole, userId);
  const { data: companyRecord } = await serviceRole
    .from("company")
    .select("companyGroupId")
    .eq("id", companies?.[0] ?? "")
    .single();

  return makeAuthSession(
    sessionData.session,
    companies?.[0] ?? "",
    companyRecord?.companyGroupId ?? ""
  );
}
