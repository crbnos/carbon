// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a service function does around the building block it calls: put the
// caller's identity on the payload (`payload`), read the building block's
// `{ data, error }` as the result (`unwrap`, `paged`), and turn a posting
// engine's throw into a refusal (`run`).

import { classify } from "@carbon/database/database-error";
import {
  isServiceError,
  refusal,
  type ServiceError,
  withFailureMessage
} from "@carbon/database/refusal";
import { getLogger } from "@carbon/logger";
import { failSpan, withSpan } from "@carbon/logger/span";
import { engineRefusal, failedOnServer } from "./errors";
import type { ServiceContext } from "./service-fn.server";

const logger = getLogger("api");

type StampField =
  | "companyId"
  | "companyGroupId"
  | "createdBy"
  | "updatedBy"
  | "userId";

const IDENTITY_KEYS = [
  "createdBy",
  "updatedBy",
  "companyId",
  "companyGroupId"
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Overwrite an identity key the caller put in `value`; never add one. */
function overwriteIdentityKeys(ctx: ServiceContext, value: unknown): unknown {
  if (!isRecord(value) || !IDENTITY_KEYS.some((key) => key in value)) {
    return value;
  }
  const row = { ...value };
  if ("createdBy" in row) row.createdBy = ctx.auditUserId;
  if ("updatedBy" in row) row.updatedBy = ctx.auditUserId;
  if ("companyId" in row) row.companyId = ctx.company.id;
  if ("companyGroupId" in row) row.companyGroupId = ctx.company.groupId;
  return row;
}

/**
 * The payload with the caller's identity in `fields`. `operation` picks the audit field of an upsert: a create gets
 * `createdBy` and loses `updatedBy`, an update the reverse (a service that
 * branches on `"createdBy" in` or `"updatedBy" in` takes the right branch).
 * Without it, `fields` naming only `updatedBy` means an update and only
 * `createdBy` a create.
 *
 * The input keeps unknown keys, so an identity key (`companyId`,
 * `companyGroupId`, `createdBy`, `updatedBy`) the caller put at the top level,
 * one level down, or in a row of a list is overwritten too, listed in `fields`
 * or not: a payload cannot name another company or forge who wrote it.
 * `userId` is overwritten only when listed: some inputs name a target user
 * with it.
 */
function stamp(
  ctx: ServiceContext,
  value: unknown,
  fields: StampField[],
  operation?: "create" | "update"
): unknown {
  if (Array.isArray(value)) {
    // A row of a list is spread into an INSERT: only createdBy is added (on a
    // create), the other identity keys only overwritten.
    const addCreatedBy = operation !== "update" && fields.includes("createdBy");
    return value.map((element) => {
      if (!isRecord(element)) return element;
      const row: Record<string, unknown> = { ...element };
      if (addCreatedBy || "createdBy" in row) row.createdBy = ctx.auditUserId;
      if ("updatedBy" in row) row.updatedBy = ctx.auditUserId;
      if ("companyId" in row) row.companyId = ctx.company.id;
      if ("companyGroupId" in row) row.companyGroupId = ctx.company.groupId;
      return row;
    });
  }

  if (!isRecord(value)) return value;
  const stamped: Record<string, unknown> = { ...value };
  const sets = (field: StampField) =>
    fields.includes(field) || field in stamped;
  // Fields that name one audit column name the operation: an update must not
  // rewrite a record's creator, nor a create its last editor.
  operation ??= fields.includes("createdBy")
    ? fields.includes("updatedBy")
      ? undefined
      : "create"
    : fields.includes("updatedBy")
      ? "update"
      : undefined;
  if (operation === "update") delete stamped.createdBy;
  else if (sets("createdBy")) stamped.createdBy = ctx.auditUserId;
  if (operation === "create") delete stamped.updatedBy;
  else if (sets("updatedBy")) stamped.updatedBy = ctx.auditUserId;
  if (sets("companyId")) stamped.companyId = ctx.company.id;
  if (sets("companyGroupId")) stamped.companyGroupId = ctx.company.groupId;
  if (fields.includes("userId")) stamped.userId = ctx.auditUserId;

  for (const [key, nested] of Object.entries(stamped)) {
    stamped[key] = Array.isArray(nested)
      ? nested.map((element) => overwriteIdentityKeys(ctx, element))
      : overwriteIdentityKeys(ctx, nested);
  }
  return stamped;
}

/**
 * The payload a service writes, with the caller's identity on it: the
 * company always (unless `withoutCompany`), the author by the terminal.
 *
 * - `forCreate()` — `createdBy`; a `updatedBy` the caller sent is dropped.
 * - `forUpdate()` — `updatedBy`; a `createdBy` is dropped, so an update never
 *   rewrites a record's creator.
 * - `forUpsert()` — both: a service that branches on `"createdBy" in` picks.
 * - `for(operation)` — `forCreate`, `forUpdate` or `forUpsert` by value.
 * - `build()` — no author: a read, or a service that stamps its own.
 *
 * Whatever the terminal, an identity key (`companyId`, `companyGroupId`,
 * `createdBy`, `updatedBy`) the caller put in the payload, one level down or
 * in a list's rows is overwritten: a payload cannot name another company or
 * forge who wrote it. `userId` is set only with `withUser`, since some
 * inputs name a target user with it.
 */
export function payload<T>(
  ctx: ServiceContext,
  value: T
): Payload<T, { companyId: string }> {
  return payloadBuilder(ctx, value, new Set(["companyId"]));
}

function payloadBuilder<T, Fields>(
  ctx: ServiceContext,
  value: T,
  fields: ReadonlySet<StampField>
): Payload<T, Fields> {
  const next = <Next>(change: (fields: Set<StampField>) => void) => {
    const changed = new Set(fields);
    change(changed);
    return payloadBuilder<T, Next>(ctx, value, changed);
  };
  // The one place the compiler cannot follow: `stamp` adds `fields` at
  // runtime, which is what the terminal's type says it has.
  const done = <Out>(audit: StampField[], operation?: "create" | "update") =>
    stamp(ctx, value, [...fields, ...audit], operation) as Out;
  return {
    withUser: () => next((set) => set.add("userId")),
    withGroup: () => next((set) => set.add("companyGroupId")),
    withoutCompany: () => next((set) => set.delete("companyId")),
    forCreate: () => done(["createdBy"], "create"),
    forUpdate: () => done(["updatedBy"], "update"),
    forUpsert: () => done(["createdBy", "updatedBy"]),
    for: (operation) => done(["createdBy", "updatedBy"], operation),
    build: () => done([])
  };
}

/** A terminal's row: `T` without `Drop` and the stamped `Fields`, typed as
 *  stamped. A list's rows only gain `createdBy` (on a create or an upsert);
 *  their other identity keys are overwritten, never added. */
type Stamped<
  T,
  Fields,
  Drop extends PropertyKey = never
> = T extends readonly (infer Row)[]
  ? Fields extends { createdBy: string }
    ? (Row extends object ? Row & { createdBy: string } : Row)[]
    : T
  : {
      [K in keyof T as K extends keyof Fields | Drop ? never : K]: T[K];
    } & Fields;

type Payload<T, Fields> = {
  /** Also `userId`, as the caller. */
  withUser(): Payload<T, Fields & { userId: string }>;
  /** Also `companyGroupId`. */
  withGroup(): Payload<T, Fields & { companyGroupId: string }>;
  /** No `companyId`: the table has none. */
  withoutCompany(): Payload<T, Omit<Fields, "companyId">>;
  forCreate(): Stamped<T, Fields & { createdBy: string }, "updatedBy">;
  forUpdate(): Stamped<T, Fields & { updatedBy: string }, "createdBy">;
  forUpsert(): Stamped<T, Fields & { createdBy: string; updatedBy: string }>;
  for(
    operation: "create" | "update" | undefined
  ): Stamped<T, Fields & { createdBy?: string; updatedBy?: string }>;
  build(): Stamped<T, Fields>;
};

/** The `error` a building block or posting reported, as the service
 *  function's refusal: `if (posted.error) return refusalOf(posted.error)`. */
export function refusalOf(error: unknown): ServiceError {
  // A posting's failure of ours comes with no message (`engineRefusal`).
  return isServiceError(error) && !error.message
    ? withFailureMessage(error, "The operation could not be completed.")
    : refusal(error);
}

type Envelope = { data?: unknown; error?: unknown; count?: number | null };
// A failure branch (`error` that cannot be null) is a refusal, never data: its
// `data: null` must not widen the success branch's data.
type DataOf<R> = R extends { data: infer D }
  ? R extends { error: infer E }
    ? null extends E
      ? D
      : never
    : D
  : never;

/**
 * What a building block returned, as the service function's result: the
 * `data` of each `{ data, error }`, or the first refusal. One result gives
 * its data; several give a tuple of them.
 */
export function unwrap<R extends Envelope>(
  ctx: ServiceContext,
  result: R
): DataOf<R> | ServiceError;
export function unwrap<R extends Envelope[]>(
  ctx: ServiceContext,
  ...results: R
): { [K in keyof R]: DataOf<R[K]> } | ServiceError;
export function unwrap(_ctx: ServiceContext, ...results: Envelope[]): unknown {
  const values: unknown[] = [];
  for (const result of results) {
    if (!isRecord(result)) {
      values.push(result);
      continue;
    }
    if (result.error) return refusalOf(result.error);
    values.push("data" in result ? result.data : result);
  }
  return results.length === 1 ? values[0] : values;
}

/** A paged list's `{ data, count, error }`: its rows and total, or its refusal. */
export function paged<R extends Envelope>(
  ctx: ServiceContext,
  result: R
): Page<DataOf<R>> | ServiceError;
export function paged(
  _ctx: ServiceContext,
  result: Envelope
): Page<unknown> | ServiceError {
  if (result.error) return refusalOf(result.error);
  return { rows: result.data, count: result.count ?? null };
}

/** What `paged` gives: the rows, and how many there are in all. */
export type Page<T> = { rows: T; count: number | null };

/** Whether a service function's value is a `paged` one: for a caller that
 *  only knows the function from the manifest. */
export function isPage(value: unknown): value is Page<unknown> {
  return (
    isRecord(value) &&
    "rows" in value &&
    (value.count === null || typeof value.count === "number")
  );
}

/**
 * Run a posting engine's body (a server function ported from
 * `@carbon/server-functions`): its value, or the refusal it threw or stands
 * for (`engineRefusal`). A thrown message is shown to the caller unless it
 * came from the data layer, so the engines keep their own wording. One span
 * per call, named `function <name>` as before.
 */
export async function run<R>(
  ctx: ServiceContext,
  name: string,
  body: () => Promise<R>,
  defaultStatus = 500
): Promise<R | ServiceError> {
  const out = await attempt(ctx, name, body, defaultStatus);
  return out.error ? refusalOf(out.error) : out.data;
}

/**
 * {@link run}, as `{ data, error }`: for a caller that reads the refusal
 * before deciding. A refusal `body` returns (`ctx.lacks`) is the error, as
 * one it throws is. `body` gets the span, to name the actor when only it
 * knows who the caller is.
 */
export function attempt<R>(
  ctx: Pick<ServiceContext, "actor">,
  name: string,
  body: (span: {
    setAttribute(key: string, value: string): unknown;
  }) => Promise<R>,
  defaultStatus = 500
): Promise<
  | { data: Exclude<R, ServiceError>; error: null }
  | { data: null; error: ServiceError }
> {
  return withSpan(
    `function ${name}`,
    { "carbon.function": name, "carbon.function.actor": ctx.actor.type },
    async (span) => {
      try {
        const value = await body(span);
        if (!isServiceError(value)) {
          return { data: value as Exclude<R, ServiceError>, error: null };
        }
        logger.warning("{name} refused", { name, status: value.status });
        span.setAttribute("carbon.function.status", value.status);
        return { data: null, error: value };
      } catch (err) {
        const { error, status } = engineRefusal(err, defaultStatus);
        const kind = classify(err)?.kind;
        // A refusal the caller caused (bad input, a missing record, no
        // permission) is expected traffic; only a server failure is an error.
        // Its span keeps the detail a 5xx withholds from the caller, and
        // marks contention failed too: its rate is the server's to watch.
        const failed = failedOnServer({ status }, err);
        if (failed) {
          logger.error("{name} failed", { name, kind, error: err });
          failSpan(span, err);
        } else {
          logger.warning("{name} refused", { name, status, kind, error: err });
        }
        span.setAttribute("carbon.function.status", status);
        if (kind) span.setAttribute("carbon.db.kind", kind);
        return { data: null, error };
      }
    }
  );
}
