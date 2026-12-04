// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Every database failure is classified here, once: PostgREST's `{ code,
// message, details, hint }`, node-postgres's thrown error, and the network
// under them. Code elsewhere reads a failure's `kind`, never a SQLSTATE: a
// conformance check keeps SQLSTATE literals in this file.
//
// A failure has a `kind` (what it means, for code to branch on) and, when the
// caller can act on it, a `reason` (why, as data the browser translates).
// Values are never repeated in a reason: only column, table and constraint
// names, which are the API's own field names.

import { TaggedError } from "better-result";

export type FailureReasonCode =
  | "duplicate"
  | "stillUsed"
  | "noMatch"
  | "required"
  | "breaksRule"
  | "badValue"
  | "forbidden"
  | "notFound"
  | "notApplied"
  | "raw";

export type FailureReason = {
  code: FailureReasonCode;
  values: Record<string, string>;
};

/**
 * What a database failure means. The first nine are refusals the caller can
 * fix, and carry a `reason` of the same code.
 */
export type DatabaseErrorKind =
  | "duplicate"
  | "stillUsed"
  | "noMatch"
  | "required"
  | "breaksRule"
  | "badValue"
  | "forbidden"
  | "notFound"
  | "notApplied"
  /** A RAISE in our SQL: its text was written for the person. */
  | "raised"
  /** Another transaction holds the row or won the race: a retry can succeed. */
  | "contention"
  /** The database, or the network to it, failed: not the request's fault. */
  | "unavailable"
  /**
   * The query names a column, table or function the database does not have:
   * our SQL is wrong, or the code runs ahead of its migration (a preview).
   */
  | "schemaMismatch"
  /** A statement after an earlier failure in its transaction: that one matters. */
  | "aborted"
  /** Our SQL or code is wrong: a bad cast, a division by zero, an unknown code. */
  | "defect";

export type Classification = {
  kind: DatabaseErrorKind;
  reason: FailureReason | null;
};

/**
 * PostgREST's code for a `.single()` that found no row, for code that answers
 * as PostgREST would (a test double, an early refusal). Read it with `classify`.
 */
export const NO_ROW_CODE = "PGRST116";

/** The code a write that changed no row is given (`requireAffected`, `.single()`). */
export const NOT_APPLIED_CODE = "CARBON_NOT_APPLIED";
export const NOT_APPLIED_TEXT =
  "You don't have permission to change this record, or it no longer exists.";

// A SQLSTATE (class + subclass) or a PostgREST code. A code a building block
// wrote by hand is neither, and is not a database failure.
const DATABASE_CODE =
  /^(?:(?:[0-9][0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}|PGRST\d{3})$/;
// A RAISE in our own SQL: its message was written for the person.
const RAISE_CODES = new Set(["P0001", "55000"]);
// Codes a RAISE also uses (ERRCODE = check_violation, …) with its own text.
const AUTHORABLE_CODES = new Set(["23514", "23503", "42501"]);
const POSTGRES_WORDING = /violates|permission denied/i;
// Class 40 is a rolled-back transaction (serialization, deadlock); 55P03 a
// `NOWAIT` or `lock_timeout` lock that was held.
const CONTENTION_CLASS = "40";
const LOCK_NOT_AVAILABLE = "55P03";
// The server's own failure: connection, insufficient resources, operator
// intervention (a cancelled or timed-out statement), system, internal.
const UNAVAILABLE_CLASSES = new Set(["08", "53", "57", "58", "XX"]);
/** PostgREST's code for a `.single()` that found no row (or several). */
const NO_ROW = NO_ROW_CODE;
// PostgREST could not reach the database, or is reloading its schema cache.
const POSTGREST_UNAVAILABLE = new Set([
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST003"
]);
// An undefined column, table or function, from Postgres or PostgREST's
// schema cache (a relationship, function, column or table it does not know).
const SCHEMA_MISMATCH = new Set([
  "42703",
  "42P01",
  "42883",
  "PGRST200",
  "PGRST202",
  "PGRST204",
  "PGRST205"
]);
const IN_FAILED_TRANSACTION = "25P02";

/** The plain `Error`s `pg` and `pg-pool` throw when the database cannot be
 *  reached or stops answering. */
const CONNECTION_FAILURES = new Set([
  "timeout exceeded when trying to connect",
  "timeout expired",
  "Connection terminated",
  "Connection terminated unexpectedly",
  "Connection terminated due to connection timeout",
  "Cannot use a pool after calling end on the pool",
  "Client has encountered a connection error and is not queryable",
  "Client was closed and is not queryable",
  "Query read timeout",
  "The server does not support SSL connections",
  "There was an error establishing an SSL connection"
]);

const RAW_TEXT_LIMIT = 300;
const IDENTITY_COLUMNS = new Set(["companyId", "companyGroupId"]);

type Fields = {
  code: string;
  message: string;
  details: string;
  column?: string;
  table?: string;
  constraint?: string;
};

/** The code and text of a PostgREST or node-postgres error, else null. */
function databaseFields(error: unknown): Fields | null {
  if (error === null || typeof error !== "object") return null;
  const e = error as Record<string, unknown>;
  if (
    typeof e.code !== "string" ||
    (e.code !== NOT_APPLIED_CODE && !DATABASE_CODE.test(e.code))
  ) {
    return null;
  }
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    code: e.code,
    message: text(e.message),
    // PostgREST names it `details`; node-postgres `detail`.
    details: text(e.details) || text(e.detail),
    column: text(e.column) || undefined,
    // PostgREST sends only the message, which names both.
    table:
      text(e.table) ||
      quoted(/on table "([^"]+)"/, text(e.message)) ||
      undefined,
    constraint:
      text(e.constraint) ||
      quoted(/constraint "([^"]+)"/, text(e.message)) ||
      undefined
  };
}

/**
 * A failure to reach the database or of the network under it: a Node system
 * error (`connect ECONNREFUSED 10.0.0.5:5432`), or a `pg` connection failure.
 */
function isConnectionFailure(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  // Node's system errors (ECONNREFUSED, ETIMEDOUT, ENOTFOUND, …) name their syscall.
  if (typeof (error as { syscall?: unknown }).syscall === "string") return true;
  // A connect to every address of a host failing at once.
  if (error instanceof AggregateError) {
    return error.errors.some(isConnectionFailure);
  }
  return error instanceof Error && CONNECTION_FAILURES.has(error.message);
}

/** The columns of `Key (a, b)=(…)` in a constraint's detail, identity columns left out. */
function keyColumns(details: string): string[] {
  const match = /Key \(([^)]+)\)=/.exec(details);
  if (!match) return [];
  return match[1]!
    .split(",")
    .map((column) => column.trim().replace(/^"|"$/g, ""))
    .filter((column) => !IDENTITY_COLUMNS.has(column));
}

function quoted(pattern: RegExp, text: string): string | undefined {
  return pattern.exec(text)?.[1];
}

function list(columns: string[]): string {
  return columns.map((column) => `"${column}"`).join(", ");
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/\.$/, "");
}

function reason(
  code: FailureReasonCode,
  values: Record<string, string | undefined> = {}
): FailureReason {
  const defined: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value) defined[key] = value;
  }
  return { code, values: defined };
}

/** Text that cannot be translated (a RAISE, an exception's message), cut to 300 characters. */
export function rawReason(text: string): FailureReason {
  return reason("raw", {
    text:
      text.length > RAW_TEXT_LIMIT
        ? `${text.slice(0, RAW_TEXT_LIMIT - 1)}…`
        : text
  });
}

function foreignKeyReason(f: Fields): FailureReason {
  // A caller that kept only the code and message still has the table: a delete
  // the key refuses names it last.
  const referencedBy =
    quoted(/still referenced from table "([^"]+)"/, f.details) ??
    quoted(/^update or delete on table .* on table "([^"]+)"/, f.message);
  if (referencedBy) return reason("stillUsed", { table: referencedBy });
  const columns = keyColumns(f.details);
  // Row-level security drops the key from the detail ("Key is not present
  // in table …"); the constraint lets the server look its columns up.
  return reason("noMatch", {
    columns: columns.length ? list(columns) : undefined,
    target: quoted(/not present in table "([^"]+)"/, f.details),
    ...(columns.length ? {} : { constraint: f.constraint, table: f.table })
  });
}

function dataReason(f: Fields): FailureReason {
  return reason("badValue", {
    text: f.message ? capitalize(f.message) : undefined
  });
}

// SQLSTATE → reason, for the refusals the caller can fix. Class 22 (data
// exception) is the caller's value: Postgres' own message names the type and
// is safe to show.
const REASONS: Record<string, (f: Fields) => FailureReason> = {
  "23505": (f) => {
    const columns = keyColumns(f.details);
    return reason("duplicate", {
      columns: columns.length ? list(columns) : undefined,
      ...(columns.length ? {} : { constraint: f.constraint, table: f.table })
    });
  },
  "23503": foreignKeyReason,
  "23502": (f) =>
    reason("required", {
      column: f.column ?? quoted(/column "([^"]+)"/, f.message)
    }),
  "23514": (f) =>
    reason("breaksRule", {
      constraint:
        f.constraint ?? quoted(/check constraint "([^"]+)"/, f.message)
    }),
  "22P02": dataReason,
  "22001": dataReason,
  "22003": dataReason,
  "22007": dataReason,
  "22008": dataReason,
  "42501": () => reason("forbidden"),
  [NO_ROW]: () => reason("notFound"),
  // A function's `RAISE … USING ERRCODE = 'no_data_found'`.
  P0002: () => reason("notFound"),
  [NOT_APPLIED_CODE]: () => reason("notApplied")
};

function classifyFields(f: Fields): Classification {
  const { code } = f;
  if (code.startsWith(CONTENTION_CLASS) || code === LOCK_NOT_AVAILABLE) {
    return { kind: "contention", reason: null };
  }
  if (
    UNAVAILABLE_CLASSES.has(code.slice(0, 2)) ||
    POSTGREST_UNAVAILABLE.has(code)
  ) {
    return { kind: "unavailable", reason: null };
  }
  if (SCHEMA_MISMATCH.has(code))
    return { kind: "schemaMismatch", reason: null };
  if (code === IN_FAILED_TRANSACTION) return { kind: "aborted", reason: null };
  if (RAISE_CODES.has(code) && f.message) {
    return { kind: "raised", reason: rawReason(f.message) };
  }
  const mapped = REASONS[code]?.(f);
  if (!mapped) return { kind: "defect", reason: null };
  const kind = mapped.code as Exclude<FailureReasonCode, "raw">;
  // A trigger that raised a constraint code wrote its text for the person,
  // and says more than the stock sentence for that code. One that raises
  // 23503 refuses a delete of a record still in use.
  if (
    AUTHORABLE_CODES.has(code) &&
    f.message &&
    !POSTGRES_WORDING.test(f.message)
  ) {
    return {
      kind: code === "23503" ? "stillUsed" : kind,
      reason: rawReason(f.message)
    };
  }
  return { kind, reason: mapped };
}

/**
 * What a database failure means, or null when `error` is not one. Reads a
 * `DatabaseError`, PostgREST's error, node-postgres's, a connection failure,
 * or an error that wraps one of them one `cause` deep.
 */
export function classify(error: unknown): Classification | null {
  if (DatabaseError.is(error))
    return { kind: error.kind, reason: error.reason };
  let found: Classification | null = null;
  for (const candidate of [error, causeOf(error)]) {
    if (isConnectionFailure(candidate)) {
      return { kind: "unavailable", reason: null };
    }
    const fields = databaseFields(candidate);
    if (!fields) continue;
    const classified = classifyFields(fields);
    // A wrapper's own code says less than the driver error it wraps.
    if (classified.kind !== "defect") return classified;
    found ??= classified;
  }
  return found;
}

function causeOf(error: unknown): unknown {
  return (error as { cause?: unknown } | null | undefined)?.cause;
}

/** The English text of a reason. */
export function reasonText({ code, values }: FailureReason): string {
  switch (code) {
    case "duplicate":
      return values.columns
        ? `A record with this ${values.columns} already exists.`
        : "A record with these values already exists.";
    case "stillUsed":
      return `It is still used by a "${values.table}" record; remove that first.`;
    case "noMatch":
      if (values.columns && values.target) {
        return `${values.columns} does not match an existing "${values.target}".`;
      }
      return values.columns
        ? `${values.columns} does not match an existing record.`
        : "A referenced record does not exist.";
    case "required":
      return values.column
        ? `"${values.column}" is required.`
        : "A required field was missing.";
    case "breaksRule":
      return values.constraint
        ? `The values break the rule "${values.constraint}".`
        : "The values break a rule on this record.";
    case "badValue":
      return values.text ? `${values.text}.` : "A value is not valid.";
    case "forbidden":
      return "You do not have permission to do this";
    case "notFound":
      return "No matching record was found.";
    case "notApplied":
      return NOT_APPLIED_TEXT;
    case "raw":
      return values.text ?? "";
    default: {
      const unknown: never = code;
      return unknown;
    }
  }
}

/** What PostgREST answers when a query fails, or what it builds for a failed fetch. */
export type PostgrestFailure = {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
};

/**
 * A query that failed, from either client: a PostgREST query's `Result`
 * (`./postgrest`), or what a Kysely query throws (`./client`). `kind` says
 * what it means. `reason` is set when the caller can act on it: its text is
 * safe to show and is `message`. `code` is the SQLSTATE or PostgREST code.
 * `cause` is the client's own error, for the log only: it quotes Postgres and
 * the schema.
 */
export class DatabaseError extends TaggedError("DatabaseError")<{
  message: string;
  kind: DatabaseErrorKind;
  reason: FailureReason | null;
  code: string;
  cause: PostgrestFailure | (Error & { code?: string });
}> {}

const FAILED = "The database could not complete the request.";

/**
 * The `DatabaseError` for what a client raised. A write's `.single()` that
 * found no row changed nothing: row-level security skipped it or the record
 * is gone, so it is `notApplied`, as `requireAffected` reports it. PostgREST
 * gives every error it answers a code: one without is a request that never
 * got an answer (a dropped connection, a gateway's error page).
 */
export function toDatabaseError(
  error: unknown,
  {
    write = false,
    postgrest = false
  }: { write?: boolean; postgrest?: boolean } = {}
): DatabaseError {
  if (DatabaseError.is(error)) return error;
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === "string" ? raw : "";
  const cause =
    write && code === NO_ROW
      ? {
          ...(error as PostgrestFailure),
          code: NOT_APPLIED_CODE,
          message: NOT_APPLIED_TEXT
        }
      : error !== null && typeof error === "object"
        ? (error as PostgrestFailure | Error)
        : { message: String(error) };
  const { kind, reason } = classify(cause) ?? {
    kind: postgrest && code === "" ? "unavailable" : "defect",
    reason: null
  };
  return new DatabaseError({
    message: reason ? reasonText(reason) : FAILED,
    kind,
    reason,
    code,
    cause
  });
}

/**
 * The error a client raised: a `DatabaseError`'s cause, else the error
 * itself. For code that reads the driver's own fields (`detail`,
 * `constraint`, `severity`).
 */
export function rawDatabaseError(error: unknown): unknown {
  return DatabaseError.is(error) ? error.cause : error;
}
