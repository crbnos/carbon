// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { TaggedError } from "better-result";
import type { FailureReason } from "./error-reason.ts";

/** What PostgREST answers when a query fails, or what it builds for a failed fetch. */
export type PostgrestFailure = {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
};

/**
 * A query that failed, from either client: a PostgREST query's `Result`
 * (`./postgrest`), or what a Kysely query throws (`./client`). `reason` is set
 * when the caller can act on it (a duplicate, a missing reference, no row):
 * its text is safe to show and is `message`. `code` is the SQLSTATE or
 * PostgREST code. `cause` is the client's own error, for the log only: it
 * quotes Postgres and the schema.
 */
export class DatabaseError extends TaggedError("DatabaseError")<{
  message: string;
  reason: FailureReason | null;
  code: string;
  cause: PostgrestFailure | (Error & { code?: string });
}> {}

/**
 * The error a client raised: a `DatabaseError`'s cause, else the error
 * itself. For code that reads the driver's own fields (`detail`,
 * `constraint`, `severity`).
 */
export function rawDatabaseError(error: unknown): unknown {
  return DatabaseError.is(error) ? error.cause : error;
}
