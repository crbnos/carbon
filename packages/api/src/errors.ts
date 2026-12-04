// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { classify, rawDatabaseError } from "@carbon/database/database-error";
import { getLogger } from "@carbon/logger";
import { isZodError, summarizeZodIssues } from "@carbon/utils/error-reason";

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

/** The text of a RAISE in our own SQL, written for the person; else null. */
export function raisedMessage(error: unknown): string | null {
  const failure = classify(error);
  return failure?.kind === "raised"
    ? (failure.reason?.values.text ?? null)
    : null;
}

/**
 * A failure of the database or the network under it, not of the request
 * (`unavailable`, or `contention` a retry can get past), or Kysely's
 * `NoResultError` (a `…OrThrow` read our code expected to find a row). Its
 * text is for the log.
 */
export function isServerFailure(error: unknown): boolean {
  const kind = classify(error)?.kind;
  if (kind === "unavailable" || kind === "contention") return true;
  // Kysely's NoResultError keeps the default name; its query node marks it.
  const err = rawDatabaseError(error);
  return err instanceof Error && err.message === "no result" && "node" in err;
}

/** Structural (plus `pg`'s fixed connection messages): an authored message
 *  naming a table is still shown. */
export function isDataLayerError(error: unknown): boolean {
  const kind = classify(error)?.kind;
  if (kind === "raised") return false;
  if (isServerFailure(error)) return true;
  const err = rawDatabaseError(error);
  if (err === null || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  // supabase-js PostgrestError: exactly these documented keys.
  if (
    typeof e.code === "string" &&
    "details" in e &&
    "hint" in e &&
    "message" in e
  ) {
    return true;
  }
  // node-postgres DatabaseError (SQLSTATE plus protocol fields), thrown by Kysely.
  return typeof e.code === "string" && typeof e.severity === "string";
}

export function toServerFnError(
  name: string,
  err: unknown,
  defaultStatus = 500
): ServerFnError {
  const error = toError(err, defaultStatus);
  // A refusal the caller caused (bad input, missing record, no permission) is
  // expected traffic; only a server failure is an error.
  if (error.status >= 500) logger.error("{name} failed", { name, error: err });
  else
    logger.warning("{name} refused", {
      name,
      status: error.status,
      error: err
    });
  return error;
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
