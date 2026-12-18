// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Every database failure is classified here, once: PostgREST's `{ code,
// message, details, hint }`, node-postgres's thrown error, and the network
// under them. Code elsewhere reads a failure's `kind`, never a SQLSTATE: a
// conformance check keeps SQLSTATE literals in this file.
//
// A failure has a `kind` (what it means, for code to branch on) and, when the
// caller can act on it, a `reason` (why, as data), whose words `describeReason`
// gives and `reasonText` joins when something reads them.
// Values are never repeated in a reason: only column, table and constraint
// names, which are the API's own field names.

import { TaggedError } from "better-result";
import { needsAccessText } from "./access/needs-access";
import type { NeedsAccessReason } from "./access/refusal";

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
  | "contention"
  | "unavailable"
  | "unauthenticated"
  /** The pages a refused caller needs (`refusalReason`, `./access`). */
  | "needsAccess"
  /** A shop-floor console with no operator pinned in. */
  | "consoleUnpinned"
  /** Console mode needs a server setting this deployment lacks. */
  | "consoleUnavailable"
  | "raw";

/** A reason whose values are names (columns, a table, a constraint, text): every code but `needsAccess`. */
export type ValueReason = {
  code: Exclude<FailureReasonCode, "needsAccess">;
  values: Record<string, string>;
};

export type { NeedsAccessReason };

export type FailureReason = ValueReason | NeedsAccessReason;

/**
 * What a database failure means. The first nine are refusals the caller can
 * fix, and `contention`, `unavailable` and `unauthenticated` ones a retry, a
 * wait or a sign-in gets past: each carries a `reason` of the same code.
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
  /** PostgREST refused the caller's token: missing, malformed or expired. */
  | "unauthenticated"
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
  /** What it means: branch on this. */
  kind: DatabaseErrorKind;
  /**
   * Why, for the person to read. Not for branching: a trigger's own text is a
   * `raw` reason under any kind (a unit's taken code is `duplicate`, `raw`).
   */
  reason: ValueReason | null;
  /** The constraint Postgres named, for a caller that tells two of a table's keys apart. */
  constraint?: string;
  /** For `schemaMismatch`, the column the database does not have. */
  column?: string;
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
  /^(?:(?:[0-9][0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}|PGRST[0-9X][0-9]{2})$/;

// Every SQLSTATE class Postgres defines (`src/backend/utils/errcodes.txt`)
// and what a code in it means, unless `CODES` says otherwise. A class that
// is not here (a later Postgres) is a defect until it is added.
const CLASSES: Record<string, DatabaseErrorKind> = {
  "00": "defect", // successful completion: never an error
  "01": "defect", // warning
  "02": "defect", // no data
  "03": "defect", // statement not yet complete
  "08": "unavailable", // connection exception
  "09": "defect", // triggered action exception
  "0A": "defect", // feature not supported
  "0B": "defect", // invalid transaction initiation
  "0F": "defect", // locator exception
  "0L": "defect", // invalid grantor
  "0P": "defect", // invalid role specification
  "0Z": "defect", // diagnostics exception
  "20": "defect", // case not found
  "21": "defect", // cardinality violation
  "22": "defect", // data exception: ours, unless CODES names it the caller's
  "23": "breaksRule", // integrity constraint violation
  "24": "defect", // invalid cursor state
  "25": "defect", // invalid transaction state
  "26": "defect", // invalid statement name
  "27": "defect", // triggered data change violation
  "28": "unavailable", // invalid authorization: the server's own credentials
  "2B": "defect", // dependent privilege descriptors still exist
  "2D": "defect", // invalid transaction termination
  "2F": "defect", // SQL routine exception
  "34": "defect", // invalid cursor name
  "38": "defect", // external routine exception
  "39": "defect", // external routine invocation exception
  "3B": "defect", // savepoint exception
  "3D": "unavailable", // invalid catalog name: the database is not there
  "3F": "schemaMismatch", // invalid schema name
  "40": "contention", // transaction rollback
  "42": "defect", // syntax error or access rule violation
  // WITH CHECK OPTION violation: the schema defines no such view, so one is
  // ours to fix (the test suite's withRefusedWrites raises it on purpose).
  "44": "defect",
  "53": "unavailable", // insufficient resources
  "54": "defect", // program limit exceeded
  "55": "defect", // object not in prerequisite state
  "57": "unavailable", // operator intervention: a cancel, a timeout, a shutdown
  "58": "unavailable", // system error
  "72": "contention", // snapshot too old
  F0: "unavailable", // configuration file error
  HV: "defect", // foreign data wrapper error
  P0: "defect", // PL/pgSQL error
  XX: "unavailable" // internal error
};

// The codes that mean something other than their class.
const CODES: Record<string, DatabaseErrorKind> = {
  // A value the caller typed that its column cannot hold: Postgres' own text
  // names the type and the value, and is safe to show.
  "22001": "badValue", // string_data_right_truncation
  "22003": "badValue", // numeric_value_out_of_range
  "22007": "badValue", // invalid_datetime_format
  "22008": "badValue", // datetime_field_overflow
  "22018": "badValue", // invalid_character_value_for_cast
  "22021": "badValue", // character_not_in_repertoire
  "22P02": "badValue", // invalid_text_representation
  "22P05": "badValue", // untranslatable_character
  "23001": "stillUsed", // restrict_violation: an ON DELETE RESTRICT key
  "23502": "required",
  "23505": "duplicate",
  "23514": "breaksRule",
  "23P01": "duplicate", // exclusion_violation: overlaps an existing row
  "25006": "unavailable", // read_only_sql_transaction: a standby, or maintenance
  "25P02": "aborted", // in_failed_sql_transaction
  "25P03": "unavailable", // idle_in_transaction_session_timeout
  "25P04": "unavailable", // transaction_timeout
  "40002": "breaksRule", // a deferred constraint failed at commit
  "40003": "unavailable", // statement_completion_unknown
  "42501": "forbidden", // insufficient_privilege, row-level security
  "42703": "schemaMismatch", // undefined_column
  "42704": "schemaMismatch", // undefined_object
  "42883": "schemaMismatch", // undefined_function
  "42P01": "schemaMismatch", // undefined_table
  "55000": "raised", // our guards' RAISE … USING ERRCODE = '55000'
  "55006": "contention", // object_in_use
  "55P03": "contention", // lock_not_available: NOWAIT, lock_timeout
  P0001: "raised", // raise_exception
  P0002: "notFound", // no_data_found
  [NOT_APPLIED_CODE]: "notApplied",
  // PostgREST (docs/references/errors.rst). 1xx is a request we built wrong.
  PGRST000: "unavailable", // cannot connect
  PGRST001: "unavailable", // cannot connect, internal
  PGRST002: "unavailable", // cannot build the schema cache
  PGRST003: "unavailable", // timed out waiting for a pool connection
  PGRST103: "badValue", // a range past the rows: the caller's offset
  PGRST116: "notFound", // .single() found no row, or several
  PGRST200: "schemaMismatch", // a relationship the schema cache lacks
  PGRST202: "schemaMismatch", // a function the schema cache lacks
  PGRST204: "schemaMismatch", // a column the schema cache lacks
  PGRST205: "schemaMismatch", // a table the schema cache lacks
  PGRST300: "unavailable", // no JWT secret configured
  PGRST301: "unauthenticated", // a JWT that cannot be decoded
  PGRST302: "unauthenticated", // no token, and anonymous access is off
  PGRST303: "unauthenticated", // a JWT whose claims fail, an expired one
  PGRSTX00: "unavailable" // the connection library's own failure
};

// A failure before the statement reached the database: nothing was written.
const NEVER_REACHED = new Set([
  "08001", // sqlclient_unable_to_establish_sqlconnection
  "08004", // sqlserver_rejected_establishment_of_sqlconnection
  "53300", // too_many_connections
  "57P03", // cannot_connect_now
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST003"
]);

// A RAISE in our SQL under one of these codes wrote its text for the person:
// Postgres' own text for them says "violates", "permission denied", ….
const AUTHORABLE = /^(?:23|42501$|P0002$)/;
const POSTGRES_WORDING =
  /violates|permission denied|conflicting key value|query returned no rows/i;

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

/** A `pg` or `pg-pool` failure to reach the database or keep its connection. */
function isConnectionFailure(error: unknown): boolean {
  return error instanceof Error && CONNECTION_FAILURES.has(error.message);
}

/**
 * A Node system error (`connect ECONNREFUSED 10.0.0.5:5432`), or a connect to
 * every address of a host failing at once. Only the driver's are the
 * database's: the same error from `fetch` is another service's.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  if (typeof (error as { syscall?: unknown }).syscall === "string") return true;
  return error instanceof AggregateError && error.errors.some(isNetworkFailure);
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
  code: ValueReason["code"],
  values: Record<string, string | undefined> = {}
): ValueReason {
  const defined: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value) defined[key] = value;
  }
  return { code, values: defined };
}

/** Text that cannot be translated (a RAISE, an exception's message), cut to 300 characters. */
export function rawReason(text: string): ValueReason {
  return reason("raw", {
    text:
      text.length > RAW_TEXT_LIMIT
        ? `${text.slice(0, RAW_TEXT_LIMIT - 1)}…`
        : text
  });
}

function keyReason(
  code: "duplicate" | "noMatch",
  f: Fields,
  values: Record<string, string | undefined> = {}
): ValueReason {
  const columns = keyColumns(f.details);
  // Row-level security drops the key from the detail ("Key is not present
  // in table …"); the constraint lets the server look its columns up.
  return reason(code, {
    columns: columns.length ? list(columns) : undefined,
    ...values,
    ...(columns.length ? {} : { constraint: f.constraint, table: f.table })
  });
}

/** The table that still references a row a delete was refused for, if the error names it. */
function referencedBy(f: Fields): string | undefined {
  // A caller that kept only the code and message still has the table: a
  // delete the key refuses names it last.
  return (
    quoted(/referenced from table "([^"]+)"/, f.details) ??
    quoted(/^update or delete on table .* on table "([^"]+)"/, f.message)
  );
}

/** The kind of a code: its own entry, else its class's. */
function kindOf(f: Fields): DatabaseErrorKind {
  // A foreign key refuses a delete of a row still in use, which names the
  // table that uses it, or a write that points at nothing. A trigger that
  // refuses a delete raises restrict_violation (23001) instead.
  if (f.code === "23503") return referencedBy(f) ? "stillUsed" : "noMatch";
  return CODES[f.code] ?? CLASSES[f.code.slice(0, 2)] ?? "defect";
}

/** Why, for a kind the caller can act on; null for one whose text is for the log. */
function reasonOf(kind: DatabaseErrorKind, f: Fields): ValueReason | null {
  switch (kind) {
    case "duplicate":
      return keyReason("duplicate", f);
    case "noMatch":
      return keyReason("noMatch", f, {
        target: quoted(/not present in table "([^"]+)"/, f.details)
      });
    case "stillUsed":
      return reason("stillUsed", { table: referencedBy(f) });
    case "required":
      return reason("required", {
        column: f.column ?? quoted(/column "([^"]+)"/, f.message)
      });
    case "breaksRule":
      return reason("breaksRule", { constraint: f.constraint });
    // Postgres' own message for a data exception names the type and the
    // caller's value, and is safe to show.
    case "badValue":
      return reason("badValue", {
        text: f.message ? capitalize(f.message) : undefined
      });
    // A retry, a wait or a sign-in gets past these: the reason says which.
    case "forbidden":
    case "notFound":
    case "notApplied":
    case "contention":
    case "unavailable":
    case "unauthenticated":
      return reason(kind);
    // Our own SQL's words, written for the person: kept whole.
    case "raised":
      return f.message ? reason("raw", { text: f.message }) : null;
    case "schemaMismatch":
    case "aborted":
    case "defect":
      return null;
    default: {
      const unknown: never = kind;
      return unknown;
    }
  }
}

/** The column an undefined-column error names, from Postgres or PostgREST. */
function missingColumn(message: string): string | undefined {
  return (
    // Postgres: `column "quantity" does not exist`, `column t.quantity does not exist`.
    quoted(/column (?:[^\s.]+\.)?"?([^\s."]+)"? does not exist/, message) ??
    // PostgREST: `Could not find the 'quantity' column of 'x' in the schema cache`.
    quoted(/find the '([^']+)' column/, message)
  );
}

function classifyFields(f: Fields): Classification {
  const kind = kindOf(f);
  // A trigger that raised a constraint code wrote its text for the person,
  // and says more than the stock sentence for that code.
  const authored =
    AUTHORABLE.test(f.code) &&
    f.message !== "" &&
    !POSTGRES_WORDING.test(f.message);
  const column =
    kind === "schemaMismatch" ? missingColumn(f.message) : undefined;
  return {
    kind,
    reason: authored ? reason("raw", { text: f.message }) : reasonOf(kind, f),
    ...(f.constraint && { constraint: f.constraint }),
    ...(column && { column })
  };
}

/**
 * What a database failure means, or null when `error` is not one. Reads a
 * `DatabaseError`, PostgREST's error, node-postgres's, a connection failure,
 * or an error that wraps one of them one `cause` deep.
 */
export function classify(error: unknown): Classification | null {
  if (DatabaseError.is(error)) {
    const fields = databaseFields(error.cause);
    const column =
      error.kind === "schemaMismatch" && fields
        ? missingColumn(fields.message)
        : undefined;
    return {
      kind: error.kind,
      reason: error.reason,
      ...(fields?.constraint && { constraint: fields.constraint }),
      ...(column && { column })
    };
  }
  // A DatabaseError's own fields are our text, not Postgres': read its kind.
  const cause = causeOf(error);
  if (DatabaseError.is(cause)) return classify(cause);
  let found: Classification | null = null;
  for (const candidate of [error, cause]) {
    if (isConnectionFailure(candidate)) {
      return { kind: "unavailable", reason: reason("unavailable") };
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

/** A piece of a message: its words, or a value the reason carries, by name. */
export type MessagePart = string | { name: string; value: string };

type Words = (
  strings: TemplateStringsArray,
  ...names: string[]
) => MessagePart[];

// What each reason says. A template names the values it shows, so a caller
// can render them its own way (`reasonText`'s `formatValue`); nothing is
// joined until something reads it.
const MESSAGES: {
  [C in ValueReason["code"]]: (
    values: Record<string, string>,
    words: Words
  ) => MessagePart[];
} = {
  duplicate: (v, w) =>
    v.columns
      ? w`A record with this ${"columns"} already exists.`
      : w`A record with these values already exists.`,
  stillUsed: (v, w) =>
    v.table
      ? w`It is still used by a "${"table"}" record; remove that first.`
      : w`It is still used by another record; remove that first.`,
  noMatch: (v, w) =>
    v.columns && v.target
      ? w`${"columns"} does not match an existing "${"target"}".`
      : v.columns
        ? w`${"columns"} does not match an existing record.`
        : w`A referenced record does not exist.`,
  required: (v, w) =>
    v.column ? w`"${"column"}" is required.` : w`A required field was missing.`,
  breaksRule: (v, w) =>
    v.constraint
      ? w`The values break the rule "${"constraint"}".`
      : w`The values break a rule on this record.`,
  badValue: (v, w) => (v.text ? w`${"text"}.` : w`A value is not valid.`),
  forbidden: (_, w) => w`You do not have permission to do this`,
  notFound: (_, w) => w`No matching record was found.`,
  notApplied: () => [NOT_APPLIED_TEXT],
  contention: (_, w) =>
    w`Another change was saved at the same time. Try again.`,
  unavailable: (_, w) =>
    w`The database is not available right now. Try again in a moment.`,
  unauthenticated: (_, w) => w`Your session has ended. Sign in again.`,
  consoleUnpinned: (_, w) => w`Pin in to continue.`,
  consoleUnavailable: (_, w) =>
    w`Console mode is unavailable: the server is missing a setting.`,
  raw: (_, w) => w`${"text"}`
};

/** What a reason says, as its words and the values in them: nothing joined yet. */
export function describeReason(reason: FailureReason): MessagePart[] {
  if (reason.code === "needsAccess") return [needsAccessText(reason.values)];
  const { code, values } = reason;
  const words: Words = (strings, ...names) =>
    strings.flatMap((text, i) => {
      const name = names[i];
      const parts: MessagePart[] = text ? [text] : [];
      if (name !== undefined) parts.push({ name, value: values[name] ?? "" });
      return parts;
    });
  return MESSAGES[code](values, words);
}

/**
 * The text of a reason. `formatValue` renders each value it names (a column,
 * a table, a constraint); by default, as it is.
 */
export function reasonText(
  reason: FailureReason,
  formatValue: (part: { name: string; value: string }) => string = (part) =>
    part.value
): string {
  return describeReason(reason)
    .map((part) => (typeof part === "string" ? part : formatValue(part)))
    .join("");
}

/** What PostgREST answers when a query fails, or what it builds for a failed fetch. */
export type PostgrestFailure = {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
};

type DatabaseErrorProps = {
  kind: DatabaseErrorKind;
  reason: ValueReason | null;
  code: string;
  cause: PostgrestFailure | (Error & { code?: string });
};

const FAILED = "The database could not complete the request.";

/**
 * A query that failed, from either client: a PostgREST query's `Result`
 * (`./postgrest`), or what a Kysely query throws (`./client`). `kind` says
 * what it means. `reason` is set when the caller can act on it: its text is
 * safe to show and is `message`. `code` is the SQLSTATE or PostgREST code.
 * `cause` is the client's own error, for the log only: it quotes Postgres and
 * the schema.
 */
export class DatabaseError extends TaggedError(
  "DatabaseError"
)<DatabaseErrorProps> {
  constructor(props: DatabaseErrorProps) {
    super(props);
    // `message` is read, not stored: the reason's text, else a placeholder
    // (the cause says what happened, for the log). An own enumerable
    // accessor, so a spread or a log that copies the error keeps it.
    const message = () => (this.reason ? reasonText(this.reason) : FAILED);
    Object.defineProperty(this, "message", {
      configurable: true,
      enumerable: true,
      get: message
    });
    // The stack's first line was written before `message` could be read.
    const stack = this.stack;
    if (stack) {
      Object.defineProperty(this, "stack", {
        configurable: true,
        writable: true,
        value: stack.replace(/^.*/, `${this.name}: ${message()}`)
      });
    }
  }
}

/** Where an error came from, when `classify` cannot read it alone. */
type Source =
  /** PostgREST, with the HTTP status of its answer (0: no answer). */
  | { from: "postgrest"; status: number }
  /** The `pg` driver under Kysely. */
  | { from: "pg" }
  | { from?: undefined };

// PostgREST's answer without a database code: the request got none (0), or a
// gateway in front of it could not reach it.
const NO_ANSWER = new Set([0, 502, 503, 504]);

/** The kind of an error `classify` cannot read, from where it came from. */
function unclassified(cause: unknown, source: Source): Classification {
  const unavailable =
    source.from === "postgrest"
      ? NO_ANSWER.has(source.status)
      : source.from === "pg" && isNetworkFailure(cause);
  return unavailable
    ? { kind: "unavailable", reason: reason("unavailable") }
    : { kind: "defect", reason: null };
}

/**
 * The `DatabaseError` for what a client raised. A write's `.single()` that
 * found no row changed nothing: row-level security skipped it or the record
 * is gone, so it is `notApplied`, as `requireAffected` reports it. Without a
 * database code, `source` decides: a PostgREST request that got no answer,
 * or a network failure under the driver, is `unavailable`.
 */
export function toDatabaseError(
  error: unknown,
  { write = false, ...source }: { write?: boolean } & Source = {}
): DatabaseError {
  if (DatabaseError.is(error)) return error;
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === "string" ? raw : "";
  const cause =
    write && code === NO_ROW_CODE
      ? {
          ...(error as PostgrestFailure),
          code: NOT_APPLIED_CODE,
          message: NOT_APPLIED_TEXT
        }
      : error !== null && typeof error === "object"
        ? (error as PostgrestFailure | Error)
        : { message: String(error) };
  const { kind, reason: why } =
    classify(cause) ?? unclassified(cause, source as Source);
  return new DatabaseError({ kind, reason: why, code, cause });
}

/**
 * Whether a failure means nothing was written, so the same write can run
 * again: a rolled-back transaction, or a request that never reached the
 * database. A connection lost mid-request is not: it may have committed.
 */
export function nothingWritten(error: unknown): boolean {
  if (classify(error)?.kind === "contention") return true;
  const code = databaseFields(rawDatabaseError(error))?.code;
  return code !== undefined && NEVER_REACHED.has(code);
}

/**
 * The error a client raised: a `DatabaseError`'s cause, else the error
 * itself. For code that reads the driver's own fields (`detail`,
 * `constraint`, `severity`).
 */
export function rawDatabaseError(error: unknown): unknown {
  return DatabaseError.is(error) ? error.cause : error;
}
