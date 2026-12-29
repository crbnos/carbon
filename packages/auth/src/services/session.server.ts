// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import type { FailureReason } from "@carbon/utils/error-reason";
import { redirect } from "@carbon/utils/redirect";
import { Edition } from "@carbon/utils/types";
import type { AuthSession as SupabaseAuthSession } from "@supabase/supabase-js";
import {
  type CookieOptions,
  createCookie,
  createCookieSessionStorage,
  data
} from "react-router";

import {
  CarbonEdition,
  CONTROLLED_ENVIRONMENT,
  DOMAIN,
  REFRESH_ACCESS_TOKEN_THRESHOLD,
  SESSION_ABSOLUTE_MAX_MS,
  SESSION_IDLE_LOCK_MS,
  SESSION_KEY,
  SESSION_MAX_AGE,
  SESSION_SECRET
} from "../config/env";
import { isCrossSiteNavigation } from "../lib/security";
import type { AuthSession, Result } from "../types";
import { authCookieName, getCookieDomain } from "../utils/cookie";
import { getCurrentPath, makeRedirectToFromHere } from "../utils/http";
import { path } from "../utils/path";
import { ssoOwnsMfa } from "../utils/sso-session";
import {
  logAuthEvent,
  makeAuthSession,
  refreshAccessToken,
  verifyAuthSession
} from "./auth.server";
import { setCompanyId } from "./company.server";
import {
  getTotpFactors,
  userHasVerifiedTotpFactor,
  verifyTotpChallenge
} from "./mfa.server";

async function assertAuthSession(
  request: Request,
  { onFailRedirectTo }: { onFailRedirectTo?: string } = {}
) {
  const authSession = await getAuthSession(request);

  if (!authSession?.accessToken || !authSession?.refreshToken) {
    throw redirect(
      `${onFailRedirectTo || path.to.login}?${makeRedirectToFromHere(request)}`
    );
  }

  return authSession;
}

export const isTestEdition = CarbonEdition === Edition.Test;

const cookieDomain = isTestEdition ? undefined : getCookieDomain(DOMAIN);

const signedCookieOptions: CookieOptions = {
  httpOnly: true,
  path: "/",
  sameSite: isTestEdition ? "none" : "lax",
  secrets: [SESSION_SECRET!],
  secure: isTestEdition || !!cookieDomain,
  domain: cookieDomain
};

const sessionStorage = createCookieSessionStorage({
  cookie: { name: authCookieName("carbon"), ...signedCookieOptions }
});

const log = getLogger("auth", "session");

/**
 * The Web Push endpoint of this browser, set when the user enables browser
 * notifications. Signing out (clearAuthCookies) deletes the endpoint's
 * subscription rows, so a browser nobody is signed into stops receiving
 * pushes — whichever path signed it out.
 */
export const pushEndpointCookie = createCookie(authCookieName("carbon-push"), {
  ...signedCookieOptions,
  // Browsers cap a cookie's lifetime at 400 days.
  maxAge: 60 * 60 * 24 * 400
});

async function endBrowserPush(request: Request) {
  const endpoint = await pushEndpointCookie.parse(
    request.headers.get("Cookie")
  );
  if (typeof endpoint !== "string" || !endpoint) return null;
  // The login loader clears a dead session's cookies on a GET. A top-level
  // navigation from another site must not write (packages/auth/AGENTS.md), so
  // it leaves the rows and the cookie alone: they lapse once no session
  // refreshes them (notify skips stale rows), or the next sign-in replaces
  // them.
  if (isCrossSiteNavigation(request.headers)) return null;
  // Best effort: signing out must still succeed and clear its cookies, even
  // when the client cannot be built (missing Supabase URL) or the delete
  // fails. The next 404/410 from the push service cleans the row up.
  try {
    // Loaded here, not at module load: importing the session module must not
    // build a Supabase client.
    const { getCarbonServiceRole } =
      await import("../lib/supabase/client.server");
    // Every user's row for this browser: after sign-out nobody is signed in.
    const { error } = await getCarbonServiceRole()
      .from("pushSubscription")
      .delete()
      .eq("endpoint", endpoint);
    if (error) {
      log.error("Failed to delete push subscriptions on sign-out", { error });
    }
  } catch (error) {
    log.error("Failed to delete push subscriptions on sign-out", { error });
  }
  return pushEndpointCookie.serialize("", { maxAge: 0 });
}

// Console mode belongs to the browser: this cookie outlives every sign-out, and only
// console.toggle and the MES middleware (console mode off for the company) clear it.
const consoleDeviceCookie = createCookie(
  authCookieName("carbon-console-device"),
  {
    ...signedCookieOptions,
    // Browsers cap a cookie's lifetime at 400 days.
    maxAge: 60 * 60 * 24 * 365
  }
);

const CONSOLE_DEVICE_RENEW_MS = 1000 * 60 * 60 * 24 * 30;

type ConsoleDevice = { companyId: string; issuedAt: number | null };

export function setConsoleDevice(companyId: string) {
  return consoleDeviceCookie.serialize({ companyId, issuedAt: Date.now() });
}

export function clearConsoleDevice() {
  return consoleDeviceCookie.serialize("", { maxAge: 0 });
}

async function readConsoleDevice(
  request: Request
): Promise<ConsoleDevice | null> {
  const value = await consoleDeviceCookie.parse(request.headers.get("Cookie"));
  // A cookie set before the issue time was stored holds the company alone.
  if (typeof value === "string") {
    return value ? { companyId: value, issuedAt: null } : null;
  }
  if (value && typeof value.companyId === "string" && value.companyId) {
    return {
      companyId: value.companyId,
      issuedAt: typeof value.issuedAt === "number" ? value.issuedAt : null
    };
  }
  return null;
}

/** The company this browser is a console terminal for, or null (none, or not signed by us). */
export async function consoleDeviceCompany(
  request: Request
): Promise<string | null> {
  return (await readConsoleDevice(request))?.companyId ?? null;
}

/** Not on every read: a read in flight while leaving console mode would write the cookie back. */
export async function consoleDeviceNeedsRenewal(
  request: Request,
  companyId: string
): Promise<boolean> {
  const device = await readConsoleDevice(request);
  if (device?.companyId !== companyId || device.issuedAt === null) return true;
  return Date.now() - device.issuedAt > CONSOLE_DEVICE_RENEW_MS;
}

export async function setAuthSession(
  request: Request,
  {
    authSession
  }: {
    authSession?: AuthSession | null;
  } = {}
) {
  const session = await getSession(request);

  if (authSession !== undefined) {
    // Every sign-in mints its session here, so none on this company's terminal starts outside console mode.
    const deviceCompany = authSession
      ? await consoleDeviceCompany(request)
      : null;
    session.set(
      SESSION_KEY,
      authSession && deviceCompany === authSession.companyId
        ? { ...authSession, console: deviceCompany }
        : authSession
    );
    // Issuing (or clearing) a full session always ends any in-flight MFA
    // challenge — the pending tokens are single-purpose.
    session.unset(MFA_SESSION_KEY);
  }

  return sessionStorage.commitSession(session, { maxAge: SESSION_MAX_AGE });
}

// The half-authenticated state between a successful first factor and the TOTP
// challenge. Lives in the same cookie session under its own key — never under
// SESSION_KEY, so `requireAuthSession` keeps failing until the challenge passes.
const MFA_SESSION_KEY = "mfa";
const PENDING_MFA_MAX_AGE_MS = 10 * 60 * 1000;

export type PendingMfaSession = {
  authSession: AuthSession;
  redirectTo?: string;
  createdAt: number;
};

export async function setPendingMfaSession(
  request: Request,
  {
    authSession,
    redirectTo
  }: {
    authSession: AuthSession;
    redirectTo?: string;
  }
) {
  const session = await getSession(request);
  session.set(MFA_SESSION_KEY, {
    authSession,
    redirectTo,
    createdAt: Date.now()
  } satisfies PendingMfaSession);

  return sessionStorage.commitSession(session, { maxAge: SESSION_MAX_AGE });
}

export async function getPendingMfaSession(
  request: Request
): Promise<PendingMfaSession | null> {
  const session = await getSession(request);
  const pending = session.get(MFA_SESSION_KEY) as PendingMfaSession | undefined;

  if (!pending?.authSession?.accessToken || !pending?.authSession?.refreshToken)
    return null;

  if (Date.now() - pending.createdAt > PENDING_MFA_MAX_AGE_MS) return null;

  return pending;
}

/**
 * Verify a TOTP code for the `/mfa` route and mint the full session cookie.
 *
 * Two entry states, one exit: a login flow parked tokens in the pending-MFA
 * key, or an already-issued session predates enrollment and got bounced here
 * by `requireAuthSession`. Either way a passed challenge rotates the tokens
 * to AAL2, so the returned cookie must be set on the response — the source
 * refresh token is dead after GoTrue's reuse interval.
 */
export async function completeMfaChallenge(
  request: Request,
  code: string
): Promise<
  | {
      success: true;
      authSession: AuthSession;
      sessionCookie: string;
      redirectTo?: string;
    }
  | { success: false; reason: "no-session" | "invalid-code" }
> {
  const pending = await getPendingMfaSession(request);
  const source = pending?.authSession ?? (await getAuthSession(request));

  if (!source?.accessToken || !source?.refreshToken) {
    return { success: false, reason: "no-session" };
  }

  const factors = await getTotpFactors(source.userId);
  const verifiedFactors = factors.filter((f) => f.status === "verified");

  // Nearly always one factor; on the rare multi-factor account, try the code
  // against each until one accepts it.
  let supabaseSession: SupabaseAuthSession | null = null;
  for (const factor of verifiedFactors) {
    supabaseSession = await verifyTotpChallenge(
      { accessToken: source.accessToken, refreshToken: source.refreshToken },
      factor.id,
      code
    );
    if (supabaseSession) break;
  }

  if (!supabaseSession) {
    logAuthEvent("mfa_challenge_failed", { userId: source.userId });
    return { success: false, reason: "invalid-code" };
  }

  const authSession = makeAuthSession(
    supabaseSession,
    source.companyId,
    source.companyGroupId,
    { mfaVerified: true }
  );

  if (!authSession) {
    return { success: false, reason: "invalid-code" };
  }

  if (source.console) {
    authSession.console = source.console;
  }

  const sessionCookie = await setAuthSession(request, { authSession });

  logAuthEvent("mfa_challenge_success", { userId: authSession.userId });

  return {
    success: true,
    authSession,
    sessionCookie,
    redirectTo: pending?.redirectTo
  };
}

export async function clearAuthCookies(request: Request) {
  const session = await getSession(request);
  const sessionCookie = await sessionStorage.destroySession(session);
  const companyIdCookie = setCompanyId(null);
  const pushCookie = await endBrowserPush(request);
  // Loaded here, not at module load: the console module builds a Supabase
  // client when imported.
  const { clearConsolePinIns } = await import("./console-pin.server");
  const pinInCookies = await clearConsolePinIns(request);
  return [
    ["Set-Cookie", sessionCookie] as [string, string],
    ["Set-Cookie", companyIdCookie] as [string, string],
    ...(pushCookie ? [["Set-Cookie", pushCookie] as [string, string]] : []),
    ...pinInCookies.map((cookie) => ["Set-Cookie", cookie] as [string, string])
  ];
}

/**
 * `reason` is a slug naming why the session was destroyed (e.g. "no-claims"),
 * echoed to the browser console by login.tsx — a forced logout is otherwise
 * invisible client-side, since the browser sees nothing but a 302 to /login.
 *
 * It reaches the client in every environment, so it must stay a fixed set of
 * internal state names: nothing user-identifying, and nothing that reveals
 * whether an account exists. Identifying detail goes in the server log instead.
 */
export async function destroyAuthSession(request: Request, reason?: string) {
  const headers = await clearAuthCookies(request);
  const destination = reason
    ? `${path.to.login}?reason=${encodeURIComponent(reason)}`
    : path.to.login;

  return redirect(destination, {
    headers
  });
}

export async function flash(request: Request, result: Result) {
  const session = await getSession(request);
  if (typeof result.success === "boolean") {
    session.flash("success", result.success);
    session.flash("message", result.message);
    if (result.description) {
      session.flash("description", result.description);
    }
    if (result.reason) {
      session.flash("reason", result.reason);
    }
    if (result.flash) {
      session.flash("flash", result.flash);
    }
  }

  // The flash shares the session cookie: without maxAge this write would turn
  // the signed-in session into one that ends when the browser closes.
  return {
    headers: {
      "Set-Cookie": await sessionStorage.commitSession(session, {
        maxAge: SESSION_MAX_AGE
      })
    }
  };
}

/** An action response that stays on the page: `value` as its data, with the flash. */
export async function flashData<T>(request: Request, result: Result, value: T) {
  return data(value, await flash(request, result));
}

export async function getAuthSession(
  request: Request
): Promise<AuthSession | null> {
  const session = await getSession(request);
  return session.get(SESSION_KEY);
}

export async function getOrRefreshAuthSession(
  request: Request
): Promise<AuthSession | null> {
  const session = await getAuthSession(request);
  if (!session) return null;

  if (isExpiringSoon(session.expiresAt)) {
    return refreshAuthSession(request);
  }

  return session;
}

export async function getSessionFlash(request: Request) {
  const session = await getSession(request);

  const result: Result = {
    success: session.get("success") === true,
    message: session.get("message"),
    description: session.get("description"),
    reason: session.get("reason") as FailureReason | undefined,
    flash: session.get("flash") as "success" | "error" | undefined
  };

  if (!result.message) return null;

  const headers = {
    "Set-Cookie": await sessionStorage.commitSession(session, {
      maxAge: SESSION_MAX_AGE
    })
  };

  return { result, headers };
}

async function getSession(request: Request) {
  const cookie = request.headers.get("Cookie");
  return sessionStorage.getSession(cookie);
}

function isExpiringSoon(expiresAt: number) {
  return (expiresAt - REFRESH_ACCESS_TOKEN_THRESHOLD) * 1000 < Date.now();
}

/**
 * Absolute session cap (NIST 800-171 3.1.11). A missing `createdAt` counts as
 * "never expired" — a session minted before this shipped gets stamped on its
 * next mint/refresh rather than being force-terminated on sight.
 */
export function isSessionExpiredAbsolute(session: AuthSession): boolean {
  if (!session.createdAt) return false;
  return Date.now() - session.createdAt > SESSION_ABSOLUTE_MAX_MS;
}

/**
 * Idle session lock (NIST 800-171 3.1.10). A missing `lastActiveAt` counts as
 * "not locked" (back-compat) — the heartbeat/unlock stamps it going forward.
 */
export function isSessionIdleLocked(session: AuthSession): boolean {
  if (!session.lastActiveAt) return false;
  return Date.now() - session.lastActiveAt > SESSION_IDLE_LOCK_MS;
}

export async function requireAuthSession(
  request: Request,
  {
    onFailRedirectTo,
    verify
  }: {
    onFailRedirectTo?: string;
    verify: boolean;
  } = { verify: false }
): Promise<AuthSession> {
  let authSession = await assertAuthSession(request, {
    onFailRedirectTo
  });

  // An SSO session from before `ssoCompanyId` cannot say where its IdP owns
  // MFA: sign in again.
  if (authSession.ssoProviderId && !authSession.ssoCompanyId) {
    throw await destroyAuthSession(request);
  }

  const isValidSession = verify ? await verifyAuthSession(authSession) : true;

  if (!isValidSession || isExpiringSoon(authSession.expiresAt)) {
    authSession = await refreshAuthSession(request);
  }

  // NIST 800-171 3.1.10 (session lock) / 3.1.11 (session termination) — enforced
  // only in a controlled (ITAR/CUI) environment. Console DEVICE sessions are
  // exempt: their lock is the operator pin-in (see console.server), and a shared
  // shop-floor kiosk must not be force-logged-out mid-shift.
  if (CONTROLLED_ENVIRONMENT && !authSession.console) {
    // Absolute cap (3.1.11): terminate — destroy the session, force full re-login.
    if (isSessionExpiredAbsolute(authSession)) {
      throw await destroyAuthSession(request);
    }
    // Idle lock (3.1.10): the session is PRESERVED; re-auth at /unlock to resume.
    if (isSessionIdleLocked(authSession)) {
      throw redirect(`${path.to.unlock}?${makeRedirectToFromHere(request)}`);
    }
  }

  // Active MFA re-check: a session minted before the user enrolled a TOTP
  // factor (or on another device) is not trusted just because it exists —
  // send it through the challenge. Sessions issued after a passed challenge
  // carry `mfaVerified` and skip the lookup's Redis/GoTrue cost entirely. An
  // SSO session skips it in its connection's company only.
  if (
    !authSession.mfaVerified &&
    !ssoOwnsMfa(authSession) &&
    (await userHasVerifiedTotpFactor(authSession.userId))
  ) {
    throw redirect(`${path.to.mfa}?${makeRedirectToFromHere(request)}`);
  }

  return authSession;
}

export async function refreshAuthSession(
  request: Request
): Promise<AuthSession> {
  const authSession = await getAuthSession(request);

  const refreshedAuthSession = await refreshAccessToken(
    authSession?.refreshToken,
    authSession?.companyId,
    authSession?.companyGroupId
  );

  // Preserve console mode and MFA verification across token refresh —
  // `makeAuthSession` rebuilds the payload from the Supabase session alone.
  if (refreshedAuthSession && authSession?.console) {
    refreshedAuthSession.console = authSession.console;
  }
  if (refreshedAuthSession && authSession?.mfaVerified) {
    refreshedAuthSession.mfaVerified = authSession.mfaVerified;
  }
  if (refreshedAuthSession && authSession?.ssoProviderId) {
    refreshedAuthSession.ssoProviderId = authSession.ssoProviderId;
    refreshedAuthSession.ssoCompanyId = authSession.ssoCompanyId;
  }
  // Preserve session age + last-activity across a silent token refresh — a
  // refresh is neither a re-auth nor user activity, so it must not reset the
  // absolute-cap clock (3.1.11) or the idle clock (3.1.10).
  if (refreshedAuthSession && authSession?.createdAt) {
    refreshedAuthSession.createdAt = authSession.createdAt;
  }
  if (refreshedAuthSession && authSession?.lastActiveAt) {
    refreshedAuthSession.lastActiveAt = authSession.lastActiveAt;
  }

  if (!refreshedAuthSession) {
    const redirectUrl = `${path.to.login}?${makeRedirectToFromHere(request)}`;

    const sessionCookie = await setAuthSession(request, {
      authSession: null
    });
    const companyIdCookie = setCompanyId(null);

    throw redirect(redirectUrl, {
      headers: [
        ["Set-Cookie", sessionCookie],
        ["Set-Cookie", companyIdCookie]
      ]
    });
  }

  if (request.method === "GET") {
    const sessionCookie = await setAuthSession(request, {
      authSession: refreshedAuthSession
    });
    const companyIdCookie = setCompanyId(refreshedAuthSession.companyId);

    throw redirect(getCurrentPath(request), {
      headers: [
        ["Set-Cookie", sessionCookie],
        ["Set-Cookie", companyIdCookie]
      ]
    });
  }

  return refreshedAuthSession;
}

/**
 * Re-commit the session cookie with `lastActiveAt = now`. Called by the activity
 * heartbeat (an active session pings this well within the idle window) and on a
 * successful unlock. Returns the Set-Cookie string, or null if there is no
 * session to touch. Only the idle clock moves — `createdAt` (the absolute-cap
 * clock) is left untouched.
 */
export async function touchAuthSession(
  request: Request
): Promise<string | null> {
  const session = await getSession(request);
  const authSession = await getAuthSession(request);
  if (!authSession) return null;
  session.set(SESSION_KEY, { ...authSession, lastActiveAt: Date.now() });
  return sessionStorage.commitSession(session, { maxAge: SESSION_MAX_AGE });
}

export async function updateSessionConsole(
  request: Request,
  consoleCompanyId: string | undefined
) {
  const session = await getSession(request);
  const authSession = await getAuthSession(request);

  if (authSession) {
    session.set(SESSION_KEY, {
      ...authSession,
      console: consoleCompanyId
    });
  }

  return sessionStorage.commitSession(session, { maxAge: SESSION_MAX_AGE });
}

export async function updateCompanySession(
  request: Request,
  companyId: string,
  companyGroupId: string
) {
  const session = await getSession(request);
  const authSession = await getAuthSession(request);

  // No claims clear: the cache holds one field per company, and a switch
  // changes no grant or membership.
  if (authSession?.console && authSession.console !== companyId) {
    // A terminal stays in its company: leaving console mode takes the
    // station's PIN, and a switch away would leave it without one.
    return sessionStorage.commitSession(session, { maxAge: SESSION_MAX_AGE });
  }
  if (authSession !== undefined) {
    // Switching into the company this browser is a terminal for enters console
    // mode, as a sign-in into it does.
    const deviceCompany = await consoleDeviceCompany(request);
    session.set(SESSION_KEY, {
      ...authSession,
      companyId,
      companyGroupId,
      ...(deviceCompany === companyId ? { console: companyId } : {})
    });
  }

  return sessionStorage.commitSession(session, { maxAge: SESSION_MAX_AGE });
}
