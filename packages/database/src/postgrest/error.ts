// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { TaggedError } from "better-result";
import {
  authoredReason,
  databaseReason,
  type FailureReason,
  NOT_APPLIED_CODE,
  NOT_APPLIED_TEXT,
  reasonText
} from "../error-reason.ts";

/** What PostgREST answers when a query fails, or what it builds for a failed fetch. */
export type PostgrestFailure = {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
};

/**
 * A query that failed. `reason` is set when the caller can act on it (a
 * duplicate, a missing reference, no row): its text is safe to show and is
 * `message`. `cause` is PostgREST's own error, for the log only: it quotes
 * Postgres and the schema.
 */
export class DatabaseError extends TaggedError("DatabaseError")<{
  message: string;
  reason: FailureReason | null;
  code: string;
  cause: PostgrestFailure;
}> {}

/** PostgREST's code for a `.single()` that found no row (or several). */
const NO_ROW = "PGRST116";

const FAILED = "The database could not complete the request.";

/**
 * The `DatabaseError` for a failed query. A write's `.single()` that found no
 * row changed nothing: row-level security skipped it or the record is gone,
 * so it is `notApplied`, as `requireAffected` reports it.
 */
export function toDatabaseError(
  failure: PostgrestFailure,
  write: boolean
): DatabaseError {
  const code = failure.code ?? "";
  const cause =
    write && code === NO_ROW
      ? { ...failure, code: NOT_APPLIED_CODE, message: NOT_APPLIED_TEXT }
      : failure;
  const reason: FailureReason | null =
    cause.code === NOT_APPLIED_CODE
      ? { code: "notApplied", values: {} }
      : (authoredReason(cause) ?? databaseReason(cause));
  return new DatabaseError({
    message: reason ? reasonText(reason) : FAILED,
    reason,
    code,
    cause
  });
}
