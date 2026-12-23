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
import {
  classify,
  rawDatabaseError,
  reasonText
} from "@carbon/database/database-error";
import {
  type DatabaseClient,
  database,
  Err,
  type InferErr,
  type InferOk,
  Ok,
  Result
} from "@carbon/database/postgrest";
import {
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  INTERNAL_MESSAGE,
  SERVICE_ERRORS,
  refusal,
  type ServiceError,
  ValidationError
} from "@carbon/errors";
import {
  databaseRefusal,
  reasonColumns,
  withCallerValues,
  withConstraintColumns
} from "@carbon/errors/database-refusal";
import type { ERROR_STATUS } from "@carbon/errors/error-status";
import type { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import type { FailureReason } from "@carbon/utils/error-reason";
import { NO_ORIGIN, originOf, type RequestOrigin } from "@carbon/utils/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  type PermissionRule,
  type Requirement,
  type RowsToRead,
  readGate,
  requirementOfRows,
  resolvePermissions
} from "./permissions";

const logger = getLogger("api", "service-fn");

export { ERROR_STATUS, type ErrorCategory } from "@carbon/errors/error-status";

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
   * Whether a person made the call in the app, from their own browser
   * session. False for an API key, an MCP client or the in-app agent (which
   * act as their user, with that user's permissions), a workflow and a job:
   * a decision a person must make themselves asks this, not `actor`.
   */
  inPerson: boolean;
  /**
   * Runs as the caller: row-level security applies. Not part of a
   * transaction: inside `ctx.transaction` reading it throws.
   */
  asCaller: { supabase: SupabaseClient<Database> };
  /**
   * The caller's PostgREST queries, each awaited to a `Result`
   * (`@carbon/database/postgrest`): row-level security applies. Not part of a
   * transaction, like `asCaller`.
   */
  db: DatabaseClient;
  /** Bypasses row-level security: every query scopes by `company.id` itself. */
  asSystem: {
    supabase: SupabaseClient<Database>;
    pg: Kysely<KyselyDatabase>;
  };
  kv: Kv;
  /** The user id audit columns record: the user, a key's creator, or the user a job acts for. */
  auditUserId: string;
  /**
   * The same caller, with gates and clients unchanged, recording `userId` in
   * audit columns: a shop-floor write an API key makes names the operator who
   * did the work, who is not the key's creator.
   */
  recordedAs(userId: string): ServiceContext;
  /**
   * Whether the actor also passes `required` (`admits`): for a permission that
   * depends on the data, which the entry gate cannot know. The system actor
   * passes all. The check is exact: the entry gate's `readGate` is the one
   * place a data read widens.
   */
  can(required: AccessRequirement): boolean;
  /**
   * The `forbidden` refusal naming the pages of `gate` the actor lacks, or
   * null when `can(gate)` passes: for a gate the data decides. Returned, never
   * thrown: `const lacking = ctx.lacks(gate); if (lacking) return lacking;`.
   */
  lacks(gate: AccessRequirement): ForbiddenError | null;
  /**
   * The refusal `rule` gives the actor for `input`, or null: a permission only
   * `run` can name (an id inside a list, an id that can be an item or one of
   * its make methods). Reads the rows a row rule names, as the entry gate does.
   */
  check<I>(rule: PermissionRule<I>, input: I): Promise<Refused>;
  /**
   * Runs `fn` in one transaction on `asSystem.pg`, as a `Result`: the body's
   * value (an `Ok` read as its value), or the refusal that rolled it back. A
   * returned refusal or `Err` rolls back, and so does a throw, which comes
   * back as an `InternalError` with the thrown error as its `cause`. Called
   * inside a transaction, it joins it: a refusal is returned and a throw goes
   * on to the outer one.
   */
  transaction<R>(fn: (tx: ServiceContext) => Promise<R>): Promise<Settled<R>>;
};

/** The refusal a body can return: bare, or a service function's `Err`. */
type RefusalIn<R> =
  | Extract<R, ServiceError>
  | (R extends Err<unknown, infer E> ? Extract<E, ServiceError> : never);

/** What a body returned, with a service function's `Ok` read as its value. */
type Value<R> =
  R extends Ok<infer T, unknown>
    ? T
    : R extends Err<unknown, unknown> | ServiceError
      ? never
      : R;

/** A transaction's result: the body's value, or the refusal that rolled it back. */
export type Settled<R> = Result<Value<R>, RefusalIn<R> | ServiceError>;

type Handles = {
  actor: Actor;
  company: { id: string; groupId: string };
  origin?: RequestOrigin;
  /** Absent: not a person in the app. */
  inPerson?: boolean;
  workflowRunId?: string;
  caller: SupabaseClient<Database>;
  system: () => SupabaseClient<Database>;
  pg: () => Kysely<KyselyDatabase>;
  kv: () => Kv;
};

class Rollback {
  readonly error: unknown;
  constructor(error: unknown) {
    this.error = error;
  }
}

function auditUserIdOf(actor: Actor): string {
  if (actor.type === "user") return actor.userId;
  if (actor.type === "apiKey") return actor.createdBy;
  return actor.onBehalfOf;
}

/**
 * What a body gave, as a `Result`: an `Ok` or `Err` as it is, a bare refusal
 * as its `Err`, anything else as the value. The error stays as the body gave
 * it (a `DatabaseError` too), for the gate to read.
 */
function outcomeOf(out: unknown): Result<unknown, unknown> {
  if (out instanceof Ok || out instanceof Err) return out;
  return isServiceError(out) ? Result.err(out) : Result.ok(out);
}

/**
 * The refusal a transaction that threw gives back: a refused body's own
 * refusal, a refusal a building block threw as it is, and any other throw as
 * an `InternalError` caused by it.
 */
export function transactionFailure(err: unknown): ServiceError {
  if (err instanceof Rollback) return refusal(err.error);
  return isServiceError(err)
    ? err
    : new InternalError({ message: INTERNAL_MESSAGE, cause: err });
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
  readonly inPerson: boolean;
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
  private query?: DatabaseClient;

  constructor(
    handles: Handles,
    nested: boolean,
    inTransaction: boolean,
    auditUserId = auditUserIdOf(handles.actor)
  ) {
    this.actor = handles.actor;
    this.company = handles.company;
    this.origin = handles.origin ?? NO_ORIGIN;
    this.inPerson = handles.inPerson ?? false;
    this.asCaller = new CallerHandles(handles.caller, inTransaction);
    this.asSystem = new SystemHandles(handles);
    this.auditUserId = auditUserId;
    this.nested = nested;
    this.handles = handles;
    this.inTransaction = inTransaction;
  }

  get kv() {
    return this.handles.kv();
  }

  get db() {
    this.query ??= database(this.asCaller.supabase);
    return this.query;
  }

  can(required: AccessRequirement): boolean {
    return admits(this.actor, this.company.id, required);
  }

  lacks(gate: AccessRequirement): ForbiddenError | null {
    if (this.can(gate)) return null;
    return forbidden(
      this,
      gate,
      refusalReason(gate, this.actor, this.company.id)
    );
  }

  check<I>(rule: PermissionRule<I>, input: I): Promise<Refused> {
    return gate(this, rule, input, false, false);
  }

  inside(): Context {
    return this.nested
      ? this
      : new Context(this.handles, true, this.inTransaction, this.auditUserId);
  }

  recordedAs(userId: string): Context {
    return new Context(this.handles, this.nested, this.inTransaction, userId);
  }

  async transaction<R>(
    fn: (tx: ServiceContext) => Promise<R>
  ): Promise<Settled<R>> {
    const pg = this.handles.pg();
    if (pg.isTransaction) {
      // A throw is not caught here: a failed statement has aborted the outer
      // transaction, and a caller that read it as an Err and went on would
      // commit nothing while its operation reported success.
      const joined = this.inTransaction
        ? this
        : new Context(this.handles, this.nested, true, this.auditUserId);
      return outcomeOf(await fn(joined)).mapError(refusal) as Settled<R>;
    }
    // Kysely rolls back on a throw: a refused body throws it as a Rollback,
    // and the catch below gives it back as the Err, as it does a refusal a
    // building block threw. Any other throw comes back as an InternalError
    // caused by it, which the gate reads as the database refusal it stands
    // for (`withDetail`).
    return (await Result.tryPromise({
      try: () =>
        pg.transaction().execute(async (trx) => {
          // Direct SQL does not inherit the owner client's workflow claim. Event
          // triggers need the same run tag for origin filtering and loop checks.
          const { workflowRunId } = this.handles;
          if (workflowRunId) {
            const claims = JSON.stringify({ workflow_run_id: workflowRunId });
            await trx
              .selectNoFrom((eb) =>
                eb
                  .fn("set_config", [
                    eb.val("request.jwt.claims"),
                    eb.val(claims),
                    eb.val(true)
                  ])
                  .as("claims")
              )
              .execute();
          }
          const tx = new Context(
            { ...this.handles, pg: () => trx },
            this.nested,
            true,
            this.auditUserId
          );
          const out = outcomeOf(await fn(tx));
          if (out.isErr()) throw new Rollback(out.error);
          return out.value;
        }),
      catch: transactionFailure
    })) as Settled<R>;
  }
}

export function createServiceContext(handles: Handles): ServiceContext {
  return new Context(handles, false, false);
}

/**
 * What the rows a row rule names require, read in ONE query: `from` by the
 * ids, joined hop by hop along `path`, every table in `companyId`. Throws a
 * `NotFoundError` for an id with no row and a `ForbiddenError` for a row
 * no case matches. The postings' caller check reads through it too.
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

/**
 * A refused gate, logged once where it is made. Its message is the reason's
 * sentence and its title the plain one, so a toast shows the translated
 * reason under it.
 */
function forbidden(
  ctx: ServiceContext,
  required: unknown,
  reason: FailureReason | null
): ForbiddenError {
  logger.warning("Service function refused: {actor}", {
    actor: ctx.actor.type,
    companyId: ctx.company.id,
    required
  });
  return reason
    ? new ForbiddenError({
        message: reasonText(reason),
        title: FORBIDDEN_MESSAGE,
        reason
      })
    : new ForbiddenError({ message: FORBIDDEN_MESSAGE });
}

type Refused =
  | ValidationError
  | ForbiddenError
  | NotFoundError
  | InternalError
  | null;

/**
 * The refusal `rule` gives the context's actor for `input`, or null: the entry
 * gate of every service function, and `ctx.check`. `rule` is as its author
 * wrote it, its reads widened when `widen` (`readGate`, the entry gate's); a
 * refusal names the pages as written. A row rule reads its rows as the
 * system; the system actor holds everything and reads nothing. For a nested
 * call (one an outer function's gate already authorized) only the rule that
 * survives nesting: no one but the system passes a system-only function.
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
    return new ValidationError({
      message: err instanceof Error ? err.message : "Invalid input"
    });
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
      if (isServiceError(err) && err.category === "notFound") {
        return new NotFoundError({ message: err.message });
      }
      if (isServiceError(err) && err.category === "forbidden") {
        // No case matched the row: any case's page would be the one.
        const cases = { anyOf: row.cases.map((rowCase) => rowCase.then) };
        return forbidden(ctx, row, refusalReason(cases, actor, company.id));
      }
      logger.error("Service function permission read failed: {error}", {
        companyId: company.id,
        error: err
      });
      return new InternalError({
        message: "Something went wrong",
        cause: err
      });
    }
    if (admits(actor, company.id, required)) return null;
    return forbidden(ctx, required, refusalReason(required, actor, company.id));
  }
  const checked: AccessRequirement =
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

function failed<R>(error: ServiceError) {
  return Result.err(error) as Outcome<R>;
}

/**
 * What a service function gives: `run`'s value (a query's `Ok` read as its
 * value), or its refusal. Any `ServiceError` can come back besides the ones
 * `run` returns by name: the gate's own, and the one a database failure
 * stands for.
 */
type Outcome<R> = Result<Value<R>, RefusalIn<R> | ServiceError>;

export type ServiceFn<I extends z.ZodType, R> = {
  (ctx: ServiceContext, input: z.input<I>): Promise<Outcome<R>>;
  input: I;
  permission: PermissionRule<z.output<I>>;
};

/**
 * Define an operation once: its input, who may run it, and what it does.
 *
 * `run` returns its value, or a refusal (`@carbon/errors`), bare or in an
 * `Err`. Callers always get a `Result`, never an exception: whatever `run`
 * returns or throws becomes its refusal by one path (`refusal`, then
 * `withDetail`), and anything the caller cannot fix is an `InternalError`
 * with the detail logged and withheld.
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
        new ValidationError({ message: z.prettifyError(parsed.error) })
      );
    }

    const denied = await gate(
      ctx,
      definition.permission,
      parsed.data,
      ctx instanceof Context && ctx.nested,
      true
    );
    if (denied) return failed(denied);

    const outcome = (
      await Result.tryPromise({
        try: () =>
          definition.run(
            ctx instanceof Context ? ctx.inside() : ctx,
            parsed.data
          ),
        catch: (thrown) => thrown
      })
    ).andThen(outcomeOf);
    if (outcome.isOk()) return outcome as Outcome<R>;

    const error = await withDetail(ctx, refusal(outcome.error), parsed.data);
    if (error.category === "internal" || databaseRefusal(error.cause)) {
      logger[logLevel(error, error.cause)](
        "Service function failed: {message}: {error}",
        {
          message: error.message,
          companyId: ctx.company.id,
          inputKeys: keysOf(input),
          kind: classify(error.cause)?.kind,
          error: error.cause ?? outcome.error
        }
      );
    }
    return failed(error);
  };

  return Object.assign(call, {
    input: definition.input,
    permission
  });
}

/**
 * A refusal the caller caused is expected traffic: a warning. A 5xx (the
 * database unavailable) is an error, and so is contention (a deadlock, a
 * serialization failure, a lock timeout): it answers 409, but its rate is the
 * server's to watch.
 */
function logLevel(
  refused: { status: number } | null,
  cause: unknown
): "warning" | "error" {
  if (!refused || refused.status >= 500) return "error";
  return classify(cause)?.kind === "contention" ? "error" : "warning";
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
 * The refusal with what the database said about it, one path for a returned
 * and a thrown failure:
 * - an `internal` failure whose cause is a database refusal the caller can
 *   fix (a duplicate id, a reference to nothing, a missing value) is that
 *   refusal, titled by the failure's own message;
 * - a refusal `refusal(error)` made of a database error names the columns
 *   Postgres left out (under RLS) and the record and value the caller sent;
 * - an `internal` failure's message never echoes its cause's text.
 * A refusal written by hand otherwise goes out as written.
 */
async function withDetail(
  ctx: ServiceContext,
  error: ServiceError,
  input: unknown
): Promise<ServiceError> {
  const { category, message, cause } = error;
  const found = databaseRefusal(cause);
  const internal = category === "internal";
  const madeOfCause =
    !internal &&
    error.constructor === SERVICE_ERRORS[category] &&
    found?.message === message;
  if (!found || !(internal || madeOfCause)) {
    if (!internal) return error;
    // A posting's failure of ours comes with no message (`engineRefusal`).
    if (!message)
      return new InternalError({ message: INTERNAL_MESSAGE, cause });
    const authored = withoutCause(message, cause);
    return authored === null
      ? error
      : new InternalError({ message: authored || INTERNAL_MESSAGE, cause });
  }
  const known = withCallerValues(
    await withConstraintColumns(found, () => ctx.asSystem.pg),
    input
  );
  const raw = rawDatabaseError(cause);
  const authored = internal ? withoutCause(message, cause) : "";
  const title = (authored === null ? message : authored).replace(
    /[.:]\s*$/,
    ""
  );
  if (!title || message === INTERNAL_MESSAGE) {
    return refusal(known.category, {
      message: known.message,
      reason: known.reason,
      cause: raw
    });
  }
  const { record, value } = known.reason.values;
  const why = value
    ? `${known.message.replace(/\.$/, "")} (value "${value}").`
    : known.message;
  const subject = record ? `${title} "${record}"` : title;
  return refusal(known.category, {
    message: `${subject}: ${why}`,
    title,
    reason: known.reason,
    cause: raw
  });
}

/**
 * What an API body adds to a refusal's `category`: the operation's message,
 * the reason, and the fields, value and record the reason names. Nothing for
 * an `internal` error: its reason is the cause's own text, for the log only.
 */
export function refusalDetail(error: ServiceError): {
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

/** A `ServiceError` as it crosses to the client: its fields, never its cause. */
export type SerializedError<E> = E extends {
  _tag: infer Tag;
  category: infer C extends keyof typeof ERROR_STATUS;
}
  ? {
      category: C;
      message: string;
      status: (typeof ERROR_STATUS)[C];
      /** The error's tag: `Rule`, `NotFound`, or a named refusal's own. */
      code: Tag;
      /** The operation's own message, when `reason` says why it failed. */
      title?: string;
      reason?: FailureReason;
      /** The refusal's own fields, for the caller to act on: a conflict's
       *  later commits, a rule's refused changes. Never its cause. */
      details?: E extends { fields(): infer F } ? F : never;
    }
  : never;

/**
 * A service function's result as a route sends it. Read by branch, not by
 * matching `Result<T, E>`: inferring both from the union lets the error type
 * into `T`.
 */
export type RouteResult<R> =
  | { data: InferOk<R>; error: null }
  | { data: null; error: SerializedError<InferErr<R>> };

/**
 * The result as a route returns it. React Router replaces an `Error` instance
 * with a bare `Error` (a generic message in production), so the error goes out
 * as a plain object.
 */
export function toResult<T, E extends ServiceError>(
  result: Result<T, E>
): RouteResult<Result<T, E>> {
  if (result.isOk()) {
    return { data: result.value, error: null } as RouteResult<Result<T, E>>;
  }
  const { _tag, category, message, status, title, reason } = result.error;
  const fields = result.error.fields();
  const details = Object.keys(fields).length > 0 ? fields : undefined;
  return {
    data: null,
    error: {
      category,
      message,
      status,
      code: _tag,
      ...(title && { title }),
      ...(reason && { reason }),
      ...(details !== undefined && { details })
    }
  } as RouteResult<Result<T, E>>;
}

/**
 * `toResult` for a page anyone with the link can open (a share link). An
 * `internal` error goes out as a generic message: its title and reason carry
 * the cause's own text (Postgres', a server's), which is logged, not shown.
 */
export function toPublicResult<T, E extends ServiceError>(
  result: Result<T, E>
): RouteResult<Result<T, E>> {
  if (result.isOk() || result.error.category !== "internal") {
    return toResult(result);
  }
  const { _tag, category, status } = result.error;
  return {
    data: null,
    error: { category, message: INTERNAL_MESSAGE, status, code: _tag }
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
