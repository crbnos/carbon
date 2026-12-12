// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  classify,
  isNetworkFailure,
  rawDatabaseError
} from "@carbon/database/database-error";
import { getLogger } from "@carbon/logger";
import { isZodError, summarizeZodIssues } from "@carbon/utils/error-reason";
import { databaseRefusal } from "./database-refusal";
import { ERROR_STATUS } from "./error-status";

const logger = getLogger("api");

/** `message` is empty when the failure came from the data layer, so raw
 *  constraint text never reaches a toast. `body` carries structured extras. */
export class ServerFnError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(
    message: string,
    status = 500,
    body: Record<string, unknown> = {},
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = new.target.name;
    this.status = status;
    this.body = body;
  }
}

export class InvalidInputError extends ServerFnError {
  constructor(message: string, body?: Record<string, unknown>) {
    super(message, 400, body);
  }
}

export class ForbiddenError extends ServerFnError {
  constructor(message = "Insufficient permissions") {
    super(message, 403);
  }
}

export class NotFoundError extends ServerFnError {
  constructor(message: string) {
    super(message, 404);
  }
}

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

export function toServerFnError(
  name: string,
  err: unknown,
  defaultStatus = 500
): ServerFnError {
  const error = toError(err, defaultStatus);
  // What a database failure means, so the log groups by it.
  const kind = classify(err)?.kind;
  // A refusal the caller caused (bad input, missing record, no permission) is
  // expected traffic; only a server failure is an error.
  if (failedOnServer(error, err)) {
    logger.error("{name} failed", { name, kind, error: err });
  } else {
    logger.warning("{name} refused", {
      name,
      status: error.status,
      kind,
      error: err
    });
  }
  return error;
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
 * A failure that is ours keeps its status and loses its message (logged by
 * `toServerFnError`): a programming error, or a thrown status of 500 or
 * more. A server failure ({@link isServerFailure}) is a 500 with no message,
 * whatever `defaultStatus` says. Any other plain `Error` with no status of its
 * own is an authored refusal and keeps its message at `defaultStatus`, as the
 * engines rely on.
 */
function toError(err: unknown, defaultStatus: number): ServerFnError {
  // The blanked error keeps the original as its `cause`: callers never see
  // it, but the log and an operator's own report can.
  if (err instanceof ServerFnError) {
    return err.status >= 500 && err.message
      ? new ServerFnError("", err.status, err.body, { cause: err })
      : err;
  }
  if (isZodError(err)) return new InvalidInputError(summarizeZodIssues(err));
  // A database failure a retry, a wait or a sign-in gets past answers with
  // its own status and says which: 409, 503 or 401.
  const kind = classify(err)?.kind;
  if (
    kind === "contention" ||
    kind === "unavailable" ||
    kind === "unauthenticated"
  ) {
    const refusal = databaseRefusal(err);
    if (refusal) {
      return new ServerFnError(
        refusal.message,
        ERROR_STATUS[refusal.category],
        {},
        { cause: err }
      );
    }
  }
  if (
    PROGRAMMING_ERRORS.some((type) => err instanceof type) ||
    isServerFailure(err)
  ) {
    return new ServerFnError("", 500, {}, { cause: err });
  }

  const { status, message } = (err ?? {}) as {
    status?: unknown;
    message?: unknown;
  };
  if (isHttpErrorStatus(status) && status >= 500) {
    return new ServerFnError("", status, {}, { cause: err });
  }
  const text = typeof err === "string" ? err : message;
  const shown = typeof text === "string" && !isDataLayerError(err);
  return new ServerFnError(
    shown ? text : "",
    isHttpErrorStatus(status) ? status : defaultStatus,
    {},
    shown ? undefined : { cause: err }
  );
}

function isHttpErrorStatus(status: unknown): status is number {
  return (
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
  );
}
