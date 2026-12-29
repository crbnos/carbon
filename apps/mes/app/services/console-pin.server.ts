// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { AuthSession } from "@carbon/auth";
import { logAuthEvent } from "@carbon/auth/auth.server";
import {
  getCarbonServiceRole,
  pinnedOperatorAccessToken
} from "@carbon/auth/client.server";
import { loadPinEligibility } from "@carbon/auth/console-pin.server";
import { employeesWithPin, verifyEmployeePin } from "@carbon/ee/console.server";
import { AccountLockout, Ratelimit, redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { getClientIp } from "@carbon/utils/headers";
import { getDatabaseClient } from "#/services/database.server";
import type { ConsoleOperator } from "#/types";

/**
 * A PIN is four digits — 10,000 values — so the verifier, not the PIN, is what
 * stops a guess-every-code attack. Two layers, both in Redis, and unlike
 * login they fail CLOSED: without Redis nothing counts, and an uncounted
 * four-digit PIN falls to a script in minutes.
 * - per OPERATOR (`AccountLockout`): 5 wrong PINs in 15 min lock that operator's
 *   pin-in with exponential backoff, however many terminals the guesses come from;
 * - per TERMINAL (`Ratelimit`): caps how many WRONG PINs one console session can
 *   submit across all operators, so spreading guesses across people does not
 *   reset the budget: 30 in 15 min, and 100 a day, so a patient terminal gets
 *   about a 1 % chance a day at someone's PIN, not 25 %. Only failures count —
 *   a busy shift change must not lock the kiosk.
 * Both are CONSUMED before the PIN is checked and given back when the request
 * turns out not to be a wrong guess. Checking first and recording only on
 * failure let a parallel burst all pass the check before any failure landed,
 * so the limit capped nothing. Every console PIN check (pin-in, leaving console
 * mode, a scrap approver's sign-off) shares both budgets, so a guess at one
 * counts at the others.
 */
export const pinLockout = new AccountLockout({
  redis,
  prefix: "@carbon/console-pin",
  maxAttempts: 5,
  window: "15 m"
});

const terminalLimits = [
  new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(30, "15 m"),
    prefix: "@carbon/console-pin:terminal"
  }),
  new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(100, "24 h"),
    prefix: "@carbon/console-pin:terminal-day"
  })
];

/** Gives the terminal's attempt back to every limit. */
export const refundTerminal = (key: string) =>
  Promise.all(terminalLimits.map((limit) => limit.refund(key)));

/**
 * Counts one PIN attempt against every limit of the terminal. A refusal gives
 * back the limits that counted: `unavailable` when Redis could not count it,
 * `limited` when a limit is spent.
 */
export async function countTerminalAttempt(
  terminalKey: string
): Promise<"counted" | "limited" | "unavailable"> {
  // The Lua script counts and refuses in one step, so of N concurrent requests
  // at most the remaining budget get past here.
  const terminal = await Promise.all(
    terminalLimits.map((limit) => limit.limit(terminalKey))
  );
  const refused = terminal.some((limit) => limit.unavailable)
    ? "unavailable"
    : terminal.some((limit) => !limit.success)
      ? "limited"
      : null;
  if (!refused) return "counted";
  await Promise.all(
    terminalLimits.map((limit, i) =>
      terminal[i]!.success ? limit.refund(terminalKey) : null
    )
  );
  return refused;
}

/** The per-person lockout key of `userId`'s PIN in `companyId`. */
export const pinLockoutKey = (companyId: string, userId: string) =>
  `${companyId}:${userId}`;

/** The per-terminal key of the console session `sessionUserId`. */
export const pinTerminalKey = (companyId: string, sessionUserId: string) =>
  `${companyId}:${sessionUserId}`;

export const UNAVAILABLE_PIN_ERROR =
  "PIN checks are unavailable. Try again shortly.";

const log = getLogger("mes", "console-pin-in");

export const GENERIC_PIN_ERROR = "Incorrect PIN";
export const LOCKED_PIN_ERROR =
  "Too many incorrect PINs. Please wait a few minutes and try again.";

/** A console PIN check: the person it verified, or the sentence and status to answer with. */
export type ConsolePinCheck =
  | { ok: true; person: { name: string; avatarUrl: string | null } }
  | { ok: false; error: string; status: 400 | 429 | 503 };

/**
 * Checks `userId`'s console PIN at the terminal `sessionUserId` is signed in
 * on, under the per-person lockout and the per-terminal limit on wrong PINs.
 * A pin-in checks the operator's; leaving console mode checks the station
 * account's own.
 */
export async function verifyConsolePin(
  request: Request,
  {
    companyId,
    sessionUserId,
    userId,
    pin
  }: { companyId: string; sessionUserId: string; userId: string; pin: string }
): Promise<ConsolePinCheck> {
  const ip = getClientIp(request) ?? undefined;
  const lockoutKey = pinLockoutKey(companyId, userId);
  const terminalKey = pinTerminalKey(companyId, sessionUserId);

  const terminal = await countTerminalAttempt(terminalKey);
  if (terminal === "unavailable") {
    log.error("Redis is unavailable: refusing console PIN checks", {
      companyId
    });
    return { ok: false, error: UNAVAILABLE_PIN_ERROR, status: 503 };
  }
  if (terminal === "limited") {
    logAuthEvent("login_rate_limited", {
      userId: sessionUserId,
      companyId,
      ip,
      reason: "console pin-in terminal rate limit"
    });
    return { ok: false, error: LOCKED_PIN_ERROR, status: 429 };
  }

  // The rule every later request re-checks (`resolveConsolePinIn`), so a pin-in that passes here stands.
  const eligible = await loadPinEligibility(
    getCarbonServiceRole(),
    userId,
    companyId
  );

  if (eligible.error) {
    // Not a PIN guess: give the terminal's attempt back.
    await refundTerminal(terminalKey);
    log.error("Failed to check a console pin-in", {
      companyId,
      userId,
      error: eligible.error
    });
    return {
      ok: false,
      error: "Could not check this person. Try again.",
      status: 503
    };
  }

  if (!eligible.data) {
    await refundTerminal(terminalKey);
    return {
      ok: false,
      error: "This person is not set up in this company. Ask an admin.",
      status: 400
    };
  }

  // Counts this attempt against the person. Same atomic window, so a burst
  // gets at most `maxAttempts` PIN checks; the one after engages the lock.
  const attempt = await pinLockout.recordFailure(lockoutKey);
  if (attempt.unavailable) {
    await refundTerminal(terminalKey);
    log.error("Redis is unavailable: refusing console PIN checks", {
      companyId
    });
    return { ok: false, error: UNAVAILABLE_PIN_ERROR, status: 503 };
  }
  if (attempt.locked) {
    await refundTerminal(terminalKey);
    logAuthEvent("login_locked", {
      userId,
      companyId,
      ip,
      reason: "console pin-in locked",
      retryAfterSeconds: attempt.retryAfterSeconds,
      terminalUserId: sessionUserId
    });
    return { ok: false, error: LOCKED_PIN_ERROR, status: 429 };
  }

  // PINs are bcrypt hashes in `employeePin`, which no API role can read — the
  // check runs in the database over the server's direct connection.
  let pinCheck: Awaited<ReturnType<typeof verifyEmployeePin>>;
  try {
    pinCheck = await verifyEmployeePin(getDatabaseClient(), {
      employeeId: userId,
      companyId,
      pin
    });
  } catch (error) {
    // Not a PIN guess: give this attempt back to both budgets, so a database
    // error never locks an operator out; earlier wrong PINs still count.
    await Promise.all([
      pinLockout.refund(lockoutKey),
      refundTerminal(terminalKey)
    ]);
    log.error("Failed to check a console PIN", { companyId, userId, error });
    return {
      ok: false,
      error: "Could not check this PIN. Try again.",
      status: 503
    };
  }

  if (!pinCheck.hasPin) {
    // Nothing to guess: give both attempts back.
    await Promise.all([
      pinLockout.reset(lockoutKey),
      refundTerminal(terminalKey)
    ]);
    return {
      ok: false,
      error: "No PIN set. Ask an admin to set a console PIN for you.",
      status: 400
    };
  }

  if (!pinCheck.valid) {
    // Both attempts were already counted above; a wrong PIN keeps them.
    logAuthEvent("login_failed", {
      userId,
      companyId,
      ip,
      reason: "console pin-in: incorrect PIN",
      terminalUserId: sessionUserId
    });
    return { ok: false, error: GENERIC_PIN_ERROR, status: 400 };
  }

  // A correct PIN counts against neither budget.
  await Promise.all([
    pinLockout.reset(lockoutKey),
    refundTerminal(terminalKey)
  ]);
  logAuthEvent("login_success", {
    userId,
    companyId,
    ip,
    method: "console-pin",
    terminalUserId: sessionUserId
  });
  return {
    ok: true,
    person: { name: eligible.data.name, avatarUrl: eligible.data.avatarUrl }
  };
}

/** Longest a pinned operator's browser token lives; the client refreshes it 10 minutes before. */
const PINNED_TOKEN_SECONDS = 15 * 60;

/** Whether the operator picker offers "Exit console mode": the station account has a console PIN. A failed read offers it, as `console.toggle` checks the PIN itself. */
export async function loadCanExitWithPin(
  companyId: string,
  sessionUserId: string
): Promise<boolean> {
  try {
    const withPin = await employeesWithPin(getDatabaseClient(), {
      companyId,
      employeeIds: [sessionUserId]
    });
    return withPin.has(sessionUserId);
  } catch (error) {
    log.warning("Failed to check whether the station has a console PIN", {
      companyId,
      error
    });
    return true;
  }
}

/**
 * The people the operator picker lists: those whose job is at the terminal's
 * location, or everyone when nobody's is, plus the station account, which the
 * picker shows apart. Read on the server because the browser has no token to
 * read people with while nobody is pinned in, and a kiosk clears what it stored.
 */
export async function loadConsoleOperators({
  companyId,
  locationId,
  sessionUserId
}: {
  companyId: string;
  locationId: string | undefined;
  sessionUserId: string;
}): Promise<ConsoleOperator[]> {
  try {
    const people = await getDatabaseClient()
      .selectFrom("employees")
      .select(["id", "name", "avatarUrl", "locationId"])
      .where("companyId", "=", companyId)
      .orderBy("name")
      .execute();
    const atLocation = people.some(
      (person) => locationId && person.locationId === locationId
    );
    return people
      .filter(
        (person) =>
          !atLocation ||
          person.locationId === locationId ||
          person.id === sessionUserId
      )
      .map(({ id, name, avatarUrl }) => ({
        id: id!,
        name: name ?? "",
        avatarUrl
      }));
  } catch (error) {
    log.error("Failed to read the operator picker's people", {
      companyId,
      error
    });
    return [];
  }
}

/**
 * The token the browser's client acts with. On a console terminal it is never
 * the terminal account's: the pinned operator's own, or none while nobody is
 * pinned in, so devtools at the kiosk reach no more than the PIN pad does.
 */
export async function browserSession(
  { accessToken, expiresAt, expiresIn, console: terminalCompany }: AuthSession,
  {
    consoleMode,
    pinnedUserId
  }: { consoleMode: boolean; pinnedUserId: string | null }
): Promise<{ accessToken: string; expiresAt: number; expiresIn: number }> {
  if (!terminalCompany) return { accessToken, expiresAt, expiresIn };
  if (!consoleMode || !pinnedUserId) {
    return { accessToken: "", expiresAt, expiresIn };
  }
  // The session's own expiry, or the cap when that comes first.
  const now = Date.now() / 1000;
  const capped = expiresAt - now > PINNED_TOKEN_SECONDS;
  const until = capped ? now + PINNED_TOKEN_SECONDS : expiresAt;
  return {
    accessToken: await pinnedOperatorAccessToken(pinnedUserId, {
      companyId: terminalCompany,
      expiresAt: capped ? `${PINNED_TOKEN_SECONDS}s` : expiresAt
    }),
    expiresAt: until,
    expiresIn: until - now
  };
}
