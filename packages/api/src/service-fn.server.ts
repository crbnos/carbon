// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type AccessRequirement,
  admits,
  type ExpandedClaims,
  type PageGate,
  refusalReason,
  widenReads
} from "@carbon/database/access";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import type { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { describeCause, type FailureReason } from "@carbon/utils/error-reason";
import { NO_ORIGIN, originOf, type RequestOrigin } from "@carbon/utils/headers";
import { reasonText } from "@carbon/utils/reason-text";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  databaseRefusal,
  reasonColumns,
  withCallerValues,
  withConstraintColumns
} from "./database-refusal";
import { ForbiddenError, NotFoundError } from "./errors";
import {
  type PermissionRule,
  type Requirement,
  type RowsToRead,
  readGate,
  requirementOfRows,
  resolvePermissions
} from "./permissions";

const logger = getLogger("api", "service-fn");

/** Every way a service function refuses, and the HTTP status it maps to. */
export const ERROR_STATUS = {
  validation: 400,
  unauthenticated: 401,
  entitlement: 402,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  rule: 422,
  rateLimited: 429,
  internal: 500,
  unavailable: 503
} as const;

export type ErrorCategory = keyof typeof ERROR_STATUS;

/**
 * The one error a service function returns. `message` is written for the
 * user; `cause` is the underlying failure and is logged. An `internal`
 * failure also carries `title` (the operation's own message) and `reason`
 * (what the cause says, as data — a trigger's RAISE, an exception's message),
 * which the toast shows as its second line.
 */
export class CarbonError<
  C extends ErrorCategory = ErrorCategory
> extends Error {
  readonly category: C;
  override readonly cause?: unknown;
  readonly title?: string;
  readonly reason?: FailureReason;

  constructor(
    category: C,
    message: string,
    cause?: unknown,
    detail?: { title?: string; reason?: FailureReason }
  ) {
    // A refusal is an expected outcome (returned, or thrown by `requireAccess`):
    // nobody reads its stack, and capturing one is most of what creating it costs.
    const limit = Error.stackTraceLimit;
    if (category !== "internal") Error.stackTraceLimit = 0;
    super(message);
    Error.stackTraceLimit = limit;
    this.category = category;
    this.cause = cause;
    const reason =
      detail?.reason ??
      (category === "internal" ? describeCause(cause) : null) ??
      undefined;
    this.reason = reason;
    this.title = detail?.title ?? (reason ? message : undefined);
  }

  get status(): (typeof ERROR_STATUS)[C] {
    return ERROR_STATUS[this.category];
  }
}
CarbonError.prototype.name = "CarbonError";

export type Result<T, E extends CarbonError = CarbonError> =
  | { data: T; error: null }
  | { data: null; error: E };

/**
 * Who made the call, and what they hold. Stated by the entry point that
 * authenticated it; the gate checks every entry call against it.
 */
export type Actor =
  | {
      type: "user";
      userId: string;
      permissions: ExpandedClaims;
      /** The user's role in the company: a portal account is not an employee. */
      role: Database["public"]["Enums"]["role"] | null;
    }
  | { type: "apiKey"; createdBy: string; permissions: ExpandedClaims }
  | { type: "system"; onBehalfOf: string };

type Kv = typeof redis;

export type { RequestOrigin };
export { NO_ORIGIN, originOf };

export type ServiceContext = {
  actor: Actor;
  company: { id: string; groupId: string };
  /**
   * Where the request came from, read by the entry point that authenticated
   * it, never from the input, so the IP in an audit record is our proxy's.
   * `NO_ORIGIN` when no request made the call: a job, a workflow, a posting.
   */
  origin: RequestOrigin;
  /**
   * Runs as the caller: row-level security applies. Not part of a
   * transaction: inside `ctx.transaction` reading it throws.
   */
  asCaller: { supabase: SupabaseClient<Database> };
  /** Bypasses row-level security: every query scopes by `company.id` itself. */
  asSystem: {
    supabase: SupabaseClient<Database>;
    pg: Kysely<KyselyDatabase>;
  };
  kv: Kv;
  /** The user id audit columns record: the user, a key's creator, or the user a job acts for. */
  auditUserId: string;
  /**
   * Whether the actor also passes `required` (`admits`): for a permission that
   * depends on the data, which the entry gate cannot know. The system actor
   * passes all. The check is exact: the entry gate's `readGate` is the one
   * place a data read widens.
   */
  can(required: AccessRequirement): boolean;
  /**
   * Refuses unless `can(gate)` passes: throws the `forbidden` refusal naming
   * the pages the actor lacks, which the service function logs and returns as
   * its error, rolling back a `ctx.transaction` it is in. A catch between it
   * and the service function may wrap it as a `cause`, but one that swallows
   * the throw must rethrow it (`isAccessRefusal`).
   */
  requireAccess(gate: AccessRequirement): void;
  error<C extends ErrorCategory>(
    category: C,
    message: string,
    cause?: unknown
  ): CarbonError<C>;
  /**
   * Runs `fn` in one transaction on `asSystem.pg`. A returned refusal (a
   * `CarbonError`, or a service function's `{ data, error }` with one) rolls
   * back, as a throw does, and is returned as the error. Called inside a
   * transaction, it joins it: the refusal is returned and the outer
   * transaction rolls back when its own body returns it.
   */
  transaction<R>(fn: (tx: ServiceContext) => Promise<R>): Promise<Settled<R>>;
};

/** The refusal a transaction's body can return: bare, or a service function's error. */
type Refusal<R> =
  | Extract<R, CarbonError>
  | (R extends { data: unknown; error: infer E }
      ? Extract<E, CarbonError>
      : never);

/** A transaction's result: the body's value, or the refusal that rolled it back. */
export type Settled<R> = Result<
  Exclude<R, CarbonError | { data: unknown; error: CarbonError }>,
  Refusal<R>
>;

type Handles = {
  actor: Actor;
  company: { id: string; groupId: string };
  origin?: RequestOrigin;
  caller: SupabaseClient<Database>;
  system: () => SupabaseClient<Database>;
  pg: () => Kysely<KyselyDatabase>;
  kv: () => Kv;
};

class Rollback {
  readonly error: CarbonError;
  constructor(error: CarbonError) {
    this.error = error;
  }
}

function auditUserIdOf(actor: Actor): string {
  if (actor.type === "user") return actor.userId;
  if (actor.type === "apiKey") return actor.createdBy;
  return actor.onBehalfOf;
}

function refusalIn(out: unknown): CarbonError | null {
  if (out instanceof CarbonError) return out;
  if (out !== null && typeof out === "object" && "data" in out) {
    const { error } = out as { error?: unknown };
    if (error instanceof CarbonError) return error;
  }
  return null;
}

function settle<R>(out: R): Settled<R> {
  const error = refusalIn(out);
  return (
    error ? { data: null, error } : { data: out, error: null }
  ) as Settled<R>;
}

// Classes, not object literals with getters: a context is built for every
// request, and this way it costs a few field writes, with the accessors and
// methods shared on the prototype instead of allocated per context.
class CallerHandles {
  private readonly client: SupabaseClient<Database>;
  private readonly inTransaction: boolean;

  constructor(client: SupabaseClient<Database>, inTransaction: boolean) {
    this.client = client;
    this.inTransaction = inTransaction;
  }

  get supabase() {
    if (this.inTransaction) {
      throw new Error(
        "The caller's client is not part of the transaction: use asSystem.pg"
      );
    }
    return this.client;
  }
}

class SystemHandles {
  private readonly handles: Handles;

  constructor(handles: Handles) {
    this.handles = handles;
  }

  get supabase() {
    return this.handles.system();
  }

  get pg() {
    return this.handles.pg();
  }
}

class Context implements ServiceContext {
  readonly actor: Actor;
  readonly company: { id: string; groupId: string };
  readonly origin: RequestOrigin;
  readonly asCaller: CallerHandles;
  readonly asSystem: SystemHandles;
  readonly auditUserId: string;
  /**
   * Set on the context a service function's `run` receives. A call made from
   * inside a service function was authorized by that function's gate (a
   * system-only function is still checked).
   */
  readonly nested: boolean;
  private readonly handles: Handles;
  private readonly inTransaction: boolean;

  constructor(handles: Handles, nested: boolean, inTransaction: boolean) {
    this.actor = handles.actor;
    this.company = handles.company;
    this.origin = handles.origin ?? NO_ORIGIN;
    this.asCaller = new CallerHandles(handles.caller, inTransaction);
    this.asSystem = new SystemHandles(handles);
    this.auditUserId = auditUserIdOf(handles.actor);
    this.nested = nested;
    this.handles = handles;
    this.inTransaction = inTransaction;
  }

  get kv() {
    return this.handles.kv();
  }

  can(required: AccessRequirement): boolean {
    return admits(this.actor, this.company.id, required);
  }

  requireAccess(gate: AccessRequirement): void {
    if (this.can(gate)) return;
    // Not logged here: the service function logs it once where it lands.
    throw refused(refusalReason(gate, this.actor, this.company.id));
  }

  inside(): Context {
    return this.nested
      ? this
      : new Context(this.handles, true, this.inTransaction);
  }

  error<C extends ErrorCategory>(
    category: C,
    message: string,
    cause?: unknown
  ): CarbonError<C> {
    return new CarbonError(category, message, cause);
  }

  async transaction<R>(
    fn: (tx: ServiceContext) => Promise<R>
  ): Promise<Settled<R>> {
    const pg = this.handles.pg();
    if (pg.isTransaction) {
      return settle(
        await fn(
          this.inTransaction
            ? this
            : new Context(this.handles, this.nested, true)
        )
      );
    }

    try {
      return settle(
        await pg.transaction().execute(async (trx) => {
          const tx = new Context(
            { ...this.handles, pg: () => trx },
            this.nested,
            true
          );
          const out = await fn(tx);
          const refusal = refusalIn(out);
          if (refusal) throw new Rollback(refusal);
          return out;
        })
      );
    } catch (err) {
      if (err instanceof Rollback) {
        return { data: null, error: err.error } as Settled<R>;
      }
      throw err;
    }
  }
}

export function createServiceContext(handles: Handles): ServiceContext {
  return new Context(handles, false, false);
}

/**
 * What the rows a row rule names require, read in ONE query: `from` by the
 * ids, joined hop by hop along `path`, every table in `companyId`. Throws
 * `NotFoundError` for an id with no row and `ForbiddenError` for a row no
 * case matches. The postings' caller check reads through it too.
 */
export async function readRowRequirement(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  rows: RowsToRead
): Promise<PageGate> {
  const { from, path = [], cases } = rows.row;
  // Tables and columns come from the rule, which is code; Kysely quotes them
  // and binds every value.
  const k = db as unknown as Kysely<any>;
  let query = k
    .selectFrom(`${from} as t0`)
    .where("t0.id", "in", rows.ids)
    .where("t0.companyId", "=", companyId);
  path.forEach(([fk, table], hop) => {
    const prev = `t${hop}`;
    const next = `t${hop + 1}`;
    query = query.innerJoin(`${table} as ${next}`, (join) =>
      join
        .onRef(`${next}.id`, "=", `${prev}.${fk}`)
        .on(`${next}.companyId`, "=", companyId)
    );
  });
  const last = `t${path.length}`;
  const columns = [...new Set(cases.map((rowCase) => rowCase.column))];
  const found = await query
    .select([
      "t0.id as id",
      ...columns.map((column) => `${last}.${column} as ${column}`)
    ])
    .execute();
  return requirementOfRows(rows, found);
}

const FORBIDDEN_MESSAGE = "You do not have permission to do this";

/** The message is the reason's sentence; the title keeps the plain one, so a toast shows the translated reason under it. */
function refused(reason: FailureReason | null): CarbonError<"forbidden"> {
  return reason
    ? new CarbonError("forbidden", reasonText(reason), undefined, {
        title: FORBIDDEN_MESSAGE,
        reason
      })
    : new CarbonError("forbidden", FORBIDDEN_MESSAGE);
}

function forbidden(
  ctx: ServiceContext,
  required: unknown,
  reason: FailureReason | null
): CarbonError<"forbidden"> {
  logger.warning("Service function refused: {actor}", {
    actor: ctx.actor.type,
    companyId: ctx.company.id,
    required
  });
  return refused(reason);
}

/**
 * A thrown access refusal (`ctx.requireAccess`). The service function returns
 * it as `forbidden` when it is thrown, or carried as the `cause` of another
 * error (`carriedRefusal`); a catch that swallows throws rethrows it.
 */
export function isAccessRefusal(err: unknown): err is CarbonError<"forbidden"> {
  return err instanceof CarbonError && err.category === "forbidden";
}

/**
 * The access refusal `err` is or wraps along its `cause` chain, or null: a
 * catch that turned it into its own error (`ctx.error("internal", msg, err)`)
 * still refused for a missing page.
 */
function carriedRefusal(err: unknown): CarbonError<"forbidden"> | null {
  const seen = new Set<unknown>();
  let at = err;
  while (at !== null && typeof at === "object" && !seen.has(at)) {
    if (isAccessRefusal(at)) return at;
    seen.add(at);
    at = (at as { cause?: unknown }).cause;
  }
  return null;
}

type Refused = CarbonError<
  "validation" | "forbidden" | "notFound" | "internal"
> | null;

/**
 * The refusal `rule` gives the context's actor for `input`, or null: the
 * check of a permission only `run` can name (an id that can be an item or one
 * of its make methods). It checks `rule` as written, not widened. A row rule
 * reads its rows as the system; the system actor holds everything and reads
 * nothing.
 */
export function refusalOf<I>(
  ctx: ServiceContext,
  rule: PermissionRule<I>,
  input: I
): Promise<Refused> {
  return gate(ctx, rule, input, false, false);
}

/**
 * The entry gate of every service function: `rule` as its author wrote it,
 * its reads widened when `widen` (`readGate`). A refusal names the pages as
 * written. For a nested call (one an outer function's gate already
 * authorized) only the rule that survives nesting: no one but the system
 * passes a system-only function.
 */
async function gate<I>(
  ctx: ServiceContext,
  rule: PermissionRule<I>,
  input: I,
  nested: boolean,
  widen: boolean
): Promise<Refused> {
  let resolved: Requirement | RowsToRead;
  try {
    resolved = resolvePermissions(rule, input);
  } catch (err) {
    // A keyed value with no rule, or a row rule's field with no id: bad
    // input, not a 403.
    return new CarbonError(
      "validation",
      err instanceof Error ? err.message : "Invalid input"
    );
  }
  if (ctx.actor.type === "system") return null;
  if (nested) {
    return resolved === "system" ? forbidden(ctx, resolved, null) : null;
  }
  const { actor, company } = ctx;
  if (typeof resolved === "object" && "ids" in resolved) {
    const { row } = resolved;
    let required: PageGate;
    try {
      required = await readRowRequirement(
        ctx.asSystem.pg,
        company.id,
        resolved
      );
    } catch (err) {
      if (err instanceof NotFoundError) {
        return new CarbonError("notFound", err.message);
      }
      if (err instanceof ForbiddenError) {
        // No case matched the row: any case's page would be the one.
        const cases = { anyOf: row.cases.map((rowCase) => rowCase.then) };
        return forbidden(ctx, row, refusalReason(cases, actor, company.id));
      }
      logger.error("Service function permission read failed: {error}", {
        companyId: company.id,
        error: err
      });
      return new CarbonError("internal", "Something went wrong", err);
    }
    if (admits(actor, company.id, required)) return null;
    return forbidden(ctx, required, refusalReason(required, actor, company.id));
  }
  const checked =
    widen && typeof resolved === "object" ? widenReads(resolved) : resolved;
  if (admits(actor, company.id, checked)) return null;
  return forbidden(ctx, checked, refusalReason(resolved, actor, company.id));
}

/** What a failure log says of the input: its keys. Values can be files, notes, emails. */
function keysOf(input: unknown): string[] | string {
  return input !== null && typeof input === "object"
    ? Object.keys(input)
    : typeof input;
}

function failed<R>(error: CarbonError) {
  return { data: null, error } as Outcome<R>;
}

type Outcome<R> = Result<
  Exclude<R, CarbonError>,
  | Extract<R, CarbonError>
  | CarbonError<"internal" | "validation" | "forbidden" | "notFound">
>;

export type ServiceFn<I extends z.ZodType, R> = {
  (ctx: ServiceContext, input: z.input<I>): Promise<Outcome<R>>;
  input: I;
  permission: PermissionRule<z.output<I>>;
};

/**
 * Define an operation once: its input, who may run it, and what it does.
 *
 * `run` returns its value, or `ctx.error(...)` to refuse. Callers always get
 * `{ data, error }` and never an exception: a `forbidden` refusal
 * (`ctx.requireAccess`) comes back as itself, logged as a warning, whether
 * thrown or carried as the `cause` of an error `run` returned or threw;
 * anything else `run` throws comes back as an `internal` error with the
 * detail logged and withheld.
 *
 * Every entry call is checked against `permission` for its actor. A call made
 * from inside another service function's `run` is not checked again, except
 * that a system-only function still admits only the system actor.
 */
export function defineServiceFn<I extends z.ZodType, R>(definition: {
  input: I;
  permission: PermissionRule<z.output<I>>;
  run(ctx: ServiceContext, input: z.output<I>): Promise<R>;
}): ServiceFn<I, R> {
  // Compiled on the first call, not at import: a module of service functions
  // would otherwise pay for every schema at startup, used or not.
  let schema: I | undefined;
  // What the manifest publishes; the gate widens the resolved rule the same way.
  const permission = readGate(definition.permission);

  const call = async (
    ctx: ServiceContext,
    input: z.input<I>
  ): Promise<Outcome<R>> => {
    schema ??= z.compile(definition.input);
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return failed(
        new CarbonError("validation", z.prettifyError(parsed.error))
      );
    }

    const refusal = await gate(
      ctx,
      definition.permission,
      parsed.data,
      ctx instanceof Context && ctx.nested,
      true
    );
    if (refusal) return failed(refusal);

    const refusedBy = (refused: CarbonError<"forbidden">) => {
      logger.warning("Service function refused: {actor}", {
        actor: ctx.actor.type,
        companyId: ctx.company.id,
        inputKeys: keysOf(input),
        reason: refused.reason
      });
      return failed<R>(refused);
    };

    try {
      const out = await definition.run(
        ctx instanceof Context ? ctx.inside() : ctx,
        parsed.data
      );
      if (!(out instanceof CarbonError)) {
        return { data: out, error: null } as Outcome<R>;
      }
      const carried = out.category === "forbidden" ? null : carriedRefusal(out);
      if (carried) return refusedBy(carried);
      if (out.category === "internal") {
        const authored = withoutCause(out.message, out.cause);
        const refused = await refusalFromDatabase(
          ctx,
          authored === null ? out.message : authored || undefined,
          out.cause,
          parsed.data
        );
        logger[logLevelOf(refused)](
          "Service function failed: {message}: {error}",
          {
            message: out.message,
            companyId: ctx.company.id,
            inputKeys: keysOf(input),
            error: out.cause
          }
        );
        if (refused) return failed(refused);
        if (authored !== null) {
          return failed(
            new CarbonError("internal", authored || INTERNAL_MESSAGE, out.cause)
          );
        }
      }
      return failed(out);
    } catch (err) {
      const carried = carriedRefusal(err);
      if (carried) return refusedBy(carried);
      const refused = await refusalFromDatabase(
        ctx,
        undefined,
        err,
        parsed.data
      );
      logger[logLevelOf(refused)]("Service function threw: {error}", {
        companyId: ctx.company.id,
        inputKeys: keysOf(input),
        error: err
      });
      return failed(
        refused ?? new CarbonError("internal", INTERNAL_MESSAGE, err)
      );
    }
  };

  return Object.assign(call, {
    input: definition.input,
    permission
  });
}

const INTERNAL_MESSAGE = "Something went wrong";

/** A refusal the caller can fix is a warning; anything else an error. */
function logLevelOf(refused: CarbonError | null): "warning" | "error" {
  return refused ? "warning" : "error";
}

/**
 * A message ending in its cause's own text (Postgres' words, which never leave
 * the server) without that text: `""` when it was nothing else, null when it
 * does not echo its cause.
 */
function withoutCause(message: string, cause: unknown): string | null {
  const own =
    cause !== null &&
    typeof cause === "object" &&
    "message" in cause &&
    typeof cause.message === "string"
      ? cause.message.trim()
      : "";
  if (own === "" || !message.trimEnd().endsWith(own)) return null;
  return message
    .trimEnd()
    .slice(0, -own.length)
    .replace(/[\s:–—-]+$/, "");
}

/**
 * An `internal` failure whose cause is a database refusal the caller can fix
 * (a duplicate id, a reference to nothing, a missing value) is that refusal:
 * its category, and a message that names the record, the field and the value
 * sent after the operation's own (`reason.values` carries them as data).
 */
async function refusalFromDatabase(
  ctx: ServiceContext,
  message: string | undefined,
  cause: unknown,
  input: unknown
): Promise<CarbonError | null> {
  // An RLS `42501` stays the plain `forbidden`: Postgres words an INSERT's and an
  // UPDATE's refusal alike and never refuses a DELETE, so no level can be named.
  const found = databaseRefusal(cause);
  if (!found) return null;
  const known = withCallerValues(
    await withConstraintColumns(found, () => ctx.asSystem.pg),
    input
  );
  if (!message) {
    return new CarbonError(known.category, known.message, cause, {
      reason: known.reason
    });
  }
  const { record, value } = known.reason.values;
  const why = value
    ? `${known.message.replace(/\.$/, "")} (value "${value}").`
    : known.message;
  const title = message.replace(/[.:]\s*$/, "");
  const subject = record ? `${title} "${record}"` : title;
  return new CarbonError(known.category, `${subject}: ${why}`, cause, {
    title,
    reason: known.reason
  });
}

/**
 * What an API body adds to a refusal's `category`: the operation's message,
 * the reason, and the fields, value and record the reason names. Nothing for
 * an `internal` error: its reason is the cause's own text, for the log only.
 */
export function refusalDetail(error: CarbonError): {
  title?: string;
  reason?: FailureReason;
  field?: string;
  fields?: string[];
  value?: string;
  record?: string;
} {
  if (error.category === "internal") return {};
  const { title, reason } = error;
  if (!reason) return title ? { title } : {};
  if (reason.code === "needsAccess")
    return { ...(title ? { title } : {}), reason };
  const fields = reasonColumns(reason);
  const { value, record } = reason.values;
  return {
    ...(title ? { title } : {}),
    reason,
    ...(fields.length ? { fields } : {}),
    ...(fields.length === 1 ? { field: fields[0] } : {}),
    ...(value ? { value } : {}),
    ...(record ? { record } : {})
  };
}

/** A `CarbonError` as it crosses to the client: its fields, never its cause. */
export type SerializedError<E> =
  E extends CarbonError<infer C>
    ? {
        category: C;
        message: string;
        status: (typeof ERROR_STATUS)[C];
        /** The operation's own message, when `reason` says why it failed. */
        title?: string;
        reason?: FailureReason;
      }
    : never;

/** A service function's result as a route sends it. */
export type RouteResult<R> = [R] extends [Result<infer T, infer E>]
  ? { data: T; error: null } | { data: null; error: SerializedError<E> }
  : never;

/**
 * The result as a route returns it. React Router replaces an `Error` instance
 * with a bare `Error` (a generic message in production), so the error goes out
 * as a plain object.
 */
export function toResult<T, E extends CarbonError>(
  result: Result<T, E>
): RouteResult<Result<T, E>> {
  if (result.error === null) return result as RouteResult<Result<T, E>>;
  const { category, message, status, title, reason } = result.error;
  return {
    data: null,
    error: {
      category,
      message,
      status,
      ...(title && { title }),
      ...(reason && { reason })
    }
  } as RouteResult<Result<T, E>>;
}

/**
 * `toResult` for a page anyone with the link can open (a share link). An
 * `internal` error goes out as a generic message: its title and reason carry
 * the cause's own text (Postgres', a server's), which is logged, not shown.
 */
export function toPublicResult<T, E extends CarbonError>(
  result: Result<T, E>
): RouteResult<Result<T, E>> {
  if (result.error === null || result.error.category !== "internal") {
    return toResult(result);
  }
  const { category, status } = result.error;
  return {
    data: null,
    error: { category, message: INTERNAL_MESSAGE, status }
  } as RouteResult<Result<T, E>>;
}

/**
 * The data of a read a loader cannot do without, or its refusal thrown, as
 * the building block's own throw was: `dataOrThrow(await api.items.getItemUsedIn(input))`.
 */
export function dataOrThrow<R extends { data: unknown; error: unknown }>(
  result: R
): Extract<R, { error: null }>["data"] {
  if (result.error) {
    throw new Error((result.error as { message: string }).message);
  }
  return result.data as Extract<R, { error: null }>["data"];
}
