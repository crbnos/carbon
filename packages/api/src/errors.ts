// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  classify,
  isNetworkFailure,
  rawDatabaseError
} from "@carbon/database/database-error";
import { databaseRefusal } from "@carbon/database/database-refusal";
import { categoryOfStatus } from "@carbon/database/error-status";
import {
  InternalFailure,
  isServiceError,
  refusal,
  type ServiceError,
  ValidationRefusal
} from "@carbon/database/refusal";
import { isZodError, summarizeZodIssues } from "@carbon/utils/error-reason";

/**
 * A failure of the database or a network, not of the request (the database
 * `unavailable`, or `contention` a retry can get past; a Node network error
 * from any service), or Kysely's `NoResultError` (a `…OrThrow` read our code
 * expected to find a row). Its text is for the log.
 */
export function isServerFailure(error: unknown): boolean {
  const kind = classify(error)?.kind;
  if (kind === "unavailable" || kind === "contention") return true;
  const err = rawDatabaseError(error);
  if (isNetworkFailure(err)) return true;
  // Kysely's NoResultError keeps the default name; its query node marks it.
  return err instanceof Error && err.message === "no result" && "node" in err;
}

/** Whether a failure's text is the data layer's, not written for the person:
 *  every database failure but a RAISE in our SQL. */
export function isDataLayerError(error: unknown): boolean {
  const failure = classify(error);
  if (failure) return failure.kind !== "raised";
  if (isServerFailure(error)) return true;
  // supabase-js's error for a request that got no answer has no database
  // code (`ECONNREFUSED`, or none): its documented keys say whose it is.
  const err = rawDatabaseError(error);
  if (err === null || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  return (
    typeof e.code === "string" &&
    "details" in e &&
    "hint" in e &&
    "message" in e
  );
}

/**
 * Whether a failure is the server's to watch: a 5xx, or contention (a
 * deadlock, a serialization failure, a lock timeout), which answers 409 but
 * whose rate is ours, as the service functions' log reads it (`logLevel`).
 */
export function failedOnServer(
  error: { status: number },
  cause: unknown
): boolean {
  return error.status >= 500 || classify(cause)?.kind === "contention";
}

/** A defect, not a refusal: its message is about our code, never the caller's. */
const PROGRAMMING_ERRORS = [TypeError, ReferenceError, RangeError, SyntaxError];

/**
 * What a posting engine's throw stands for: the refusal its caller gets, and
 * the status its failure is logged at.
 *
 * - A refusal the engine threw goes back as it is, but an internal one loses
 *   its message, as any failure of ours does (next).
 * - A database failure a retry, a wait or a sign-in gets past answers with its
 *   own category: 409, 503 or 401.
 * - A programming error, a server failure, a thrown 5xx, or the data layer's
 *   own text is internal, with no message: the operation that reads it names
 *   the failure (`withFailureMessage`, or its own words), and the log has the
 *   cause.
 * - An error with its own 4xx `status` is the refusal that status names, with
 *   its message: `MoveRefusedError` and the others from packages that cannot
 *   import the refusals.
 * - Any other plain `Error` (or string) is an authored refusal, and its
 *   message is shown as a validation refusal. `defaultStatus` says only
 *   whether the engine expects one: 400 logs it as a warning, 500 as an error.
 */
export function engineRefusal(
  err: unknown,
  defaultStatus = 500
): { error: ServiceError; status: number } {
  if (isServiceError(err)) {
    return err.category === "internal" && err.message
      ? internal(err, err.status)
      : { error: err, status: err.status };
  }
  if (isZodError(err)) {
    return refused(
      new ValidationRefusal({ message: summarizeZodIssues(err), cause: err })
    );
  }
  const kind = classify(err)?.kind;
  if (
    kind === "contention" ||
    kind === "unavailable" ||
    kind === "unauthenticated"
  ) {
    const known = databaseRefusal(err);
    if (known) {
      return refused(
        refusal(known.category, {
          message: known.message,
          reason: known.reason,
          cause: rawDatabaseError(err)
        })
      );
    }
  }
  if (
    PROGRAMMING_ERRORS.some((type) => err instanceof type) ||
    isServerFailure(err)
  ) {
    return internal(err, 500);
  }

  const { status, message } = (err ?? {}) as {
    status?: unknown;
    message?: unknown;
  };
  const own = isHttpErrorStatus(status) ? status : null;
  if (own !== null && own >= 500) return internal(err, own);
  const text = typeof err === "string" ? err : message;
  if (typeof text !== "string" || text === "" || isDataLayerError(err)) {
    return internal(err, own ?? defaultStatus);
  }
  return {
    error: refusal(own === null ? "validation" : categoryOfStatus(own), {
      message: text,
      cause: err
    }),
    status: own ?? defaultStatus
  };
}

function refused(error: ServiceError) {
  return { error, status: error.status };
}

/**
 * Internal, with no message, logged at `status` (a 400 the engine expects
 * stays a warning). The engines' callers name such a failure themselves.
 */
function internal(cause: unknown, status: number) {
  return {
    error: new InternalFailure({ message: "", cause }),
    status
  };
}

function isHttpErrorStatus(status: unknown): status is number {
  return (
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
  );
}
