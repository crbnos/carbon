// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { oncePerRequest } from "@carbon/logger/context.server";
import { Edition } from "@carbon/utils/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Cookie, createCookie } from "react-router";
import {
  CarbonEdition,
  CONTROLLED_ENVIRONMENT,
  DOMAIN,
  SESSION_IDLE_LOCK_MS,
  SESSION_SECRET
} from "../config/env";
import { getCarbonServiceRole } from "../lib/supabase/client.server";
import { getCookieDomain } from "../utils/cookie";

/**
 * Console (shared MES kiosk) pin-in state.
 *
 * A console terminal is logged in as ONE session user; an operator "pins in"
 * with their PIN and every action is then attributed to them (`requirePermissions`
 * returns their id as `userId`). The pin-in lives in the `console-pin-<companyId>`
 * cookie, which is therefore an identity claim and must be:
 *
 * - SIGNED (`SESSION_SECRET`, like the `carbon` session cookie) so a hand-crafted
 *   value is rejected. A legacy unsigned value fails `unsign` and reads as
 *   "not pinned" — the operator simply pins in again.
 * - BOUND to the company and the terminal's session user, so a cookie copied to
 *   another company name or another terminal is ignored.
 * - RENEWED through a separate signed activity cookie, so an older heartbeat
 *   response cannot overwrite a new operator's identity cookie.
 * - RE-VALIDATED against the database on every request (`resolveConsolePinIn`,
 *   by `loadPinEligibility`, the rule the pin-in itself checks): the pinned user
 *   must still be an ACTIVE employee of THIS company and console mode must still
 *   be switched on. A signature only proves we issued the cookie, not that the
 *   operator is still allowed to act.
 */

const log = getLogger("auth", "console-pin");

const CONSOLE_PIN_PREFIX = "console-pin-";
const CONSOLE_PIN_ACTIVITY_PREFIX = "console-pin-activity-";
const SETTABLE_COOKIE_NAME = /^[\x21-\x7e]+$/;
const CONSOLE_PIN_MAX_AGE = 60 * 60; // 1 hour in seconds
const CONSOLE_PIN_MAX_AGE_MS = CONSOLE_PIN_MAX_AGE * 1000;

/**
 * A controlled environment (ITAR/CUI, NIST 3.1.10) drops a shared-console operator
 * to re-PIN after the standard idle-lock window instead of 1h. The separate
 * activity cookie is refreshed only on real user input.
 */
export const consolePinIdleMs = () =>
  CONTROLLED_ENVIRONMENT ? SESSION_IDLE_LOCK_MS : CONSOLE_PIN_MAX_AGE_MS;

export interface ConsolePinIn {
  userId: string;
  name: string;
  avatarUrl: string | null;
  pinnedAt: number; // latest server-observed activity, unix timestamp ms
  pinId: string;
}

interface StoredConsolePinIn extends ConsolePinIn {
  companyId: string;
  sessionUserId: string;
}

interface StoredConsolePinActivity {
  companyId: string;
  sessionUserId: string;
  pinId: string;
  lastActiveAt: number;
}

const isTestEdition = CarbonEdition === Edition.Test;
const secure = isTestEdition || !!getCookieDomain(DOMAIN);

// Built on each call and never kept: sign-out builds one for every pin-in name
// the request carries, and anyone can POST /logout, so a map of them would grow
// for the life of the process. Building one only allocates an object.
function getConsolePinCookie(companyId: string): Cookie {
  return createCookie(`${CONSOLE_PIN_PREFIX}${companyId}`, {
    httpOnly: true,
    path: "/",
    sameSite: isTestEdition ? "none" : "lax",
    secrets: [SESSION_SECRET!],
    secure
  });
}

function getConsoleActivityCookie(companyId: string): Cookie {
  return createCookie(`${CONSOLE_PIN_ACTIVITY_PREFIX}${companyId}`, {
    httpOnly: true,
    path: "/",
    sameSite: isTestEdition ? "none" : "lax",
    secrets: [SESSION_SECRET!],
    secure,
    maxAge: CONSOLE_PIN_MAX_AGE
  });
}

function isStoredConsolePinIn(value: unknown): value is StoredConsolePinIn {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.userId === "string" &&
    v.userId.length > 0 &&
    typeof v.companyId === "string" &&
    typeof v.sessionUserId === "string" &&
    typeof v.name === "string" &&
    (v.avatarUrl === null || typeof v.avatarUrl === "string") &&
    typeof v.pinnedAt === "number" &&
    Number.isFinite(v.pinnedAt) &&
    typeof v.pinId === "string" &&
    v.pinId.length > 0
  );
}

function isStoredConsolePinActivity(
  value: unknown
): value is StoredConsolePinActivity {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.companyId === "string" &&
    typeof v.sessionUserId === "string" &&
    typeof v.pinId === "string" &&
    typeof v.lastActiveAt === "number" &&
    Number.isFinite(v.lastActiveAt)
  );
}

/**
 * Read the pin-in cookie WITHOUT touching the database: signature, shape,
 * company/terminal binding and idle window. Exported for its tests only — use
 * `resolveConsolePinIn` for any identity decision.
 */
export async function readConsolePinInCookieUnverified(
  request: Request,
  companyId: string,
  sessionUserId: string
): Promise<ConsolePinIn | null> {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  let parsed: unknown;
  try {
    parsed = await getConsolePinCookie(companyId).parse(cookieHeader);
  } catch {
    return null;
  }

  if (!isStoredConsolePinIn(parsed)) return null;
  if (parsed.companyId !== companyId) return null;
  if (parsed.sessionUserId !== sessionUserId) return null;
  let activity: unknown;
  try {
    activity = await getConsoleActivityCookie(companyId).parse(cookieHeader);
  } catch {
    // A missing or malformed activity cookie cannot extend the pin-in.
  }
  const lastActiveAt =
    isStoredConsolePinActivity(activity) &&
    activity.companyId === companyId &&
    activity.sessionUserId === sessionUserId &&
    activity.pinId === parsed.pinId
      ? Math.max(parsed.pinnedAt, activity.lastActiveAt)
      : parsed.pinnedAt;
  if (Date.now() - lastActiveAt > consolePinIdleMs()) return null;

  return {
    userId: parsed.userId,
    name: parsed.name,
    avatarUrl: parsed.avatarUrl,
    pinnedAt: lastActiveAt,
    pinId: parsed.pinId
  };
}

export type PinEligibility = { name: string; avatarUrl: string | null };

type EligibilityRow = {
  userToCompany: {
    user: { fullName: string | null; avatarUrl: string | null };
  }[];
};

/** Who a pin-in names, from the eligibility read; a failed or empty read never pins anyone in. */
export function pinEligibilityOf(read: {
  data: EligibilityRow | null;
  error: unknown;
}): PinEligibility | null {
  if (read.error || !read.data) return null;
  const user = read.data.userToCompany[0]?.user;
  return user ? { name: user.fullName ?? "", avatarUrl: user.avatarUrl } : null;
}

/**
 * The one rule of who may be pinned in, for the pin-in and every request
 * after it: an active employee of the company, with an active user and an
 * employee membership, while the company's console flag is on. One statement;
 * `error` is set when the read failed.
 */
export async function loadPinEligibility(
  serviceRole: SupabaseClient<Database>,
  userId: string,
  companyId: string
): Promise<{ data: PinEligibility | null; error: unknown }> {
  const read = await serviceRole
    .from("company")
    .select(
      "id, companySettings!companySettings_companyId_fkey!inner(consoleEnabled), employee!inner(id), userToCompany!inner(user!userToCompany_userId_fkey!inner(fullName, avatarUrl))"
    )
    .eq("id", companyId)
    .eq("companySettings.consoleEnabled", true)
    .eq("employee.id", userId)
    .eq("employee.active", true)
    .eq("userToCompany.userId", userId)
    .eq("userToCompany.role", "employee")
    .eq("userToCompany.user.active", true)
    .maybeSingle();
  return {
    data: pinEligibilityOf({
      data: read.data as unknown as EligibilityRow | null,
      error: read.error
    }),
    error: read.error
  };
}

async function loadConsolePinIn(
  request: Request,
  companyId: string,
  sessionUserId: string
): Promise<ConsolePinIn | null> {
  const pinIn = await readConsolePinInCookieUnverified(
    request,
    companyId,
    sessionUserId
  );
  if (!pinIn) return null;
  const eligible = await loadPinEligibility(
    getCarbonServiceRole(),
    pinIn.userId,
    companyId
  );
  if (eligible.error) {
    log.warning("Console pin-in could not be checked; nobody is pinned in", {
      companyId,
      error: eligible.error
    });
  }
  return eligible.data ? pinIn : null;
}

// A pin-in or pin-out changes who is pinned in during its own request.
const PIN_CHANGES = new Set(["/x/console/pin-in", "/x/console/pin-out"]);

function changesPinIn(request: Request): boolean {
  return PIN_CHANGES.has(new URL(request.url).pathname.replace(/\.data$/, ""));
}

/**
 * The operator pinned in at this console terminal, or null. Null whenever the
 * cookie is missing, forged, legacy (unsigned), bound to another company or
 * terminal, idle past its window, or `loadPinEligibility` refuses its operator.
 *
 * Memoized per request, writes included (the middleware and `authorize` both
 * resolve it), except on the pin-in and pin-out themselves.
 */
export function resolveConsolePinIn(
  request: Request,
  companyId: string,
  sessionUserId: string
): Promise<ConsolePinIn | null> {
  const load = () => loadConsolePinIn(request, companyId, sessionUserId);
  if (changesPinIn(request)) return load();
  return oncePerRequest(`console-pin:${companyId}:${sessionUserId}`, load);
}

export function setConsolePinIn(
  companyId: string,
  sessionUserId: string,
  data: Omit<ConsolePinIn, "pinId">
): Promise<string> {
  return getConsolePinCookie(companyId).serialize({
    ...data,
    pinId: crypto.randomUUID(),
    companyId,
    sessionUserId
  } satisfies StoredConsolePinIn);
}

/** Activity can renew a PIN session without ever rewriting its identity cookie. */
export function setConsolePinActivity(
  companyId: string,
  sessionUserId: string,
  pinId: string
): Promise<string> {
  return getConsoleActivityCookie(companyId).serialize({
    companyId,
    sessionUserId,
    pinId,
    lastActiveAt: Date.now()
  } satisfies StoredConsolePinActivity);
}

export function clearConsolePinIn(companyId: string): Promise<string> {
  return getConsolePinCookie(companyId).serialize("", { maxAge: 0 });
}

/**
 * Clears every pin-in this browser holds, one per company. Sign-out calls it:
 * a pin-in outlives the session otherwise, and the next sign-in that turns
 * console mode on gets the same operator back without a PIN.
 */
export function clearConsolePinIns(request: Request): Promise<string[]> {
  const companyIds = new Set(
    (request.headers.get("Cookie") ?? "")
      .split(";")
      .map((pair) => pair.split("=")[0]!.trim())
      .filter(
        (name) =>
          name.startsWith(CONSOLE_PIN_PREFIX) &&
          !name.startsWith(CONSOLE_PIN_ACTIVITY_PREFIX)
      )
      // A Set-Cookie name is printable ASCII without a space (`;` and `=` are
      // split off above). Serializing any other name throws, and this server
      // never issued one.
      .filter((name) => SETTABLE_COOKIE_NAME.test(name))
      .map((name) => name.slice(CONSOLE_PIN_PREFIX.length))
  );
  return Promise.all([...companyIds].map(clearConsolePinIn));
}
