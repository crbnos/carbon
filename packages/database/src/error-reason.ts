// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Why a call failed, as data the browser renders, translated, as the toast's
// second line. A database failure's reason comes from `./database-error.ts`,
// where every database failure is classified; this reads it from whatever a
// caller holds. `raw` carries text that cannot be translated (a trigger's
// RAISE, an exception's message).

import {
  classify,
  isDriverError,
  DatabaseError,
  type FailureReason,
  rawReason
} from "./database-error.ts";

export type { NeedsAccessReason } from "./access/needs-access.ts";
export {
  type FailureReason,
  type FailureReasonCode,
  NOT_APPLIED_CODE,
  NOT_APPLIED_TEXT,
  reasonText,
  type ValueReason
} from "./database-error.ts";

export function isFailureReason(value: unknown): value is FailureReason {
  const r = value as { code?: unknown; values?: unknown } | null | undefined;
  return (
    typeof r?.code === "string" &&
    typeof r.values === "object" &&
    r.values !== null
  );
}

export type ZodLikeError = {
  name: "ZodError";
  issues: Array<{ path?: unknown[]; message?: unknown }>;
};

export function isZodError(err: unknown): err is ZodLikeError {
  const e = err as { name?: unknown; issues?: unknown } | null;
  return e?.name === "ZodError" && Array.isArray(e.issues);
}

/** A zod error as one line: the first 5 issues, each with its path. */
export function summarizeZodIssues({ issues }: ZodLikeError): string {
  const shown = issues.slice(0, 5).map(({ path, message }) => {
    const text = typeof message === "string" ? message : "invalid";
    return Array.isArray(path) && path.length > 0
      ? `${path.join(".")}: ${text}`
      : text;
  });
  const more = issues.length - shown.length;
  return `Invalid input — ${shown.join("; ")}${more > 0 ? `; +${more} more` : ""}`;
}

/**
 * Why a call failed, from whatever its caller holds: a Supabase or Postgres
 * error, a thrown `Error`, a zod error, a string, or a failed result that
 * already carries its reason. Null when there is nothing to say (no cause, or
 * a value that is not an error).
 */
export function describeCause(cause: unknown): FailureReason | null {
  if (cause === null || cause === undefined) return null;
  if (typeof cause === "string") return cause ? rawReason(cause) : null;
  if (typeof cause !== "object") return null;
  // Without a reason, a DatabaseError's own text is a placeholder: the
  // driver's error says what happened.
  if (DatabaseError.is(cause))
    return cause.reason ?? describeCause(cause.cause);

  const e = cause as Record<string, unknown>;
  if (isFailureReason(e.reason)) return e.reason;
  // A service function's error as it reached the browser: no reason, so its
  // message (a rule or validation refusal written for the person) is the why.
  if (typeof e.category === "string" && typeof e.message === "string") {
    return e.message ? rawReason(e.message) : null;
  }

  const known = classify(cause)?.reason;
  if (known) return known;
  // The rest of Postgres' and PostgREST's text names tables, columns and
  // functions: logged with the cause, never shown.
  if (isDriverError(cause)) return null;

  if (isZodError(cause)) return rawReason(summarizeZodIssues(cause));
  // A plain `{ message }` is the error a building block wrote by hand.
  if (
    typeof e.message === "string" &&
    e.message !== "" &&
    (cause instanceof Error ||
      typeof e.code === "string" ||
      Object.getPrototypeOf(cause) === Object.prototype)
  ) {
    return rawReason(e.message);
  }
  return null;
}
