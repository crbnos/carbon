// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { rawDatabaseError } from "@carbon/database/database-error";
import {
  describeCause,
  type FailureReason
} from "@carbon/database/error-reason";
import {
  isTaggedError,
  TaggedError,
  type TaggedErrorInstance
} from "@carbon/database/postgrest";
import { databaseRefusal } from "./database-refusal";
import {
  ERROR_STATUS,
  type ErrorCategory,
  isErrorCategory
} from "./error-status";
import { SERVICE_RULE_ERROR_CODE } from "./rule-error";

/** The message of a failure the caller cannot fix: its cause is logged, never sent. */
export const INTERNAL_MESSAGE = "Something went wrong";

/** What every refusal carries besides its own fields. */
export type ServiceErrorProps = {
  /** Written for the person. */
  message: string;
  /** The underlying failure: logged, never sent. */
  cause?: unknown;
  /** The operation's own message, when `reason` says why it failed. */
  title?: string;
  /** Why it failed, as data: a trigger's RAISE, an exception's message. */
  reason?: FailureReason;
};

/** A refusal: tagged `Tag`, refused as `C`, with its own `Props`. */
export type ServiceErrorInstance<
  Tag extends string,
  C extends ErrorCategory,
  Props = {}
> = TaggedErrorInstance<Tag, Props & ServiceErrorProps & { category: C }> & {
  readonly status: (typeof ERROR_STATUS)[C];
  /** The fields its class declares (`overIssue`), none every refusal has. */
  fields(): Props;
};

/** What every refusal has; anything else on one is a field of its class. */
const COMMON_FIELDS = new Set([
  "_tag",
  "name",
  "message",
  "cause",
  "stack",
  "title",
  "reason",
  "category"
]);

/** The class `defineServiceError(tag, category)` gives, like `TaggedError(tag)`: its own fields as type arguments. */
export type ServiceErrorClass<
  Tag extends string,
  C extends ErrorCategory
> = new <Props extends Record<string, unknown> = {}>(
  props: Props & ServiceErrorProps
) => ServiceErrorInstance<Tag, C, Props>;

/**
 * An error a service function returns, declared as better-result's
 * `TaggedError` is, with the `category` that gives its HTTP status:
 *
 * ```ts
 * class TransferCompleted extends defineServiceError("TransferCompleted", "rule")<{
 *   transferId: string;
 * }> {}
 * new TransferCompleted({ transferId, message: "Cannot pick from a completed stock transfer." });
 * ```
 *
 * `_tag` goes out as the error's `code`.
 */
export function defineServiceError<
  const Tag extends string,
  const C extends ErrorCategory
>(tag: Tag, category: C): ServiceErrorClass<Tag, C> {
  class Base extends TaggedError(tag)<ServiceErrorProps & { category: C }> {
    constructor(props: ServiceErrorProps) {
      // A refusal is returned, not thrown: nobody reads its stack, and
      // capturing one is most of what creating it costs.
      const limit = Error.stackTraceLimit;
      if (category !== "internal") Error.stackTraceLimit = 0;
      const reason =
        props.reason ??
        (category === "internal" ? describeCause(props.cause) : null) ??
        undefined;
      super({
        ...props,
        category,
        reason,
        title: props.title ?? (reason ? props.message : undefined)
      });
      Error.stackTraceLimit = limit;
    }

    get status(): (typeof ERROR_STATUS)[C] {
      return ERROR_STATUS[category];
    }

    fields() {
      return Object.fromEntries(
        Object.entries(this).filter(([key]) => !COMMON_FIELDS.has(key))
      );
    }

    /** Its fields as data: never the cause or the stack, which quote the server. */
    override toJSON() {
      const { _tag, message, category, reason, title } = this;
      return { ...this.fields(), _tag, message, category, reason, title };
    }
  }
  return Base as unknown as ServiceErrorClass<Tag, C>;
}

export class ValidationError extends defineServiceError(
  "Validation",
  "validation"
) {}
export class UnauthenticatedError extends defineServiceError(
  "Unauthenticated",
  "unauthenticated"
) {}
/** The company's plan lacks a feature: `feature` names it when `requireEntitlement` (`@carbon/ee`) threw it. */
export class EntitlementError extends defineServiceError(
  "Entitlement",
  "entitlement"
)<{ feature?: string }> {}
export class ForbiddenError extends defineServiceError(
  "Forbidden",
  "forbidden"
) {}
export class NotFoundError extends defineServiceError("NotFound", "notFound") {}
export class ConflictError extends defineServiceError("Conflict", "conflict") {}
export class RuleError extends defineServiceError("Rule", "rule") {}
export class RateLimitedError extends defineServiceError(
  "RateLimited",
  "rateLimited"
) {}
export class UnavailableError extends defineServiceError(
  "Unavailable",
  "unavailable"
) {}
/** A failure the caller cannot fix: its message is generic, the cause is logged. */
export class InternalError extends defineServiceError("Internal", "internal") {}

/** The class that refuses as each category. */
export const SERVICE_ERRORS = {
  validation: ValidationError,
  unauthenticated: UnauthenticatedError,
  entitlement: EntitlementError,
  forbidden: ForbiddenError,
  notFound: NotFoundError,
  conflict: ConflictError,
  rule: RuleError,
  rateLimited: RateLimitedError,
  unavailable: UnavailableError,
  internal: InternalError
} as const satisfies Record<ErrorCategory, unknown>;

/** The error of each category. */
export type RefusalOf<C extends ErrorCategory> = InstanceType<
  (typeof SERVICE_ERRORS)[C]
>;

/** Any error a service function returns. A named refusal is one of these too. */
export type ServiceError = ServiceErrorInstance<string, ErrorCategory>;

/** Whether `value` is an error a service function returns. */
export function isServiceError(value: unknown): value is ServiceError {
  return (
    isTaggedError(value) &&
    "category" in value &&
    isErrorCategory(value.category)
  );
}

/** The refusal of a category known only at run time: a status, a table. */
export function refusal<C extends ErrorCategory>(
  category: C,
  props: ServiceErrorProps
): RefusalOf<C>;
/**
 * Anything as a `ServiceError`: a refusal as it is; a rule a service wrote
 * (`SERVICE_RULE_ERROR_CODE`) as a rule; a database failure the caller can
 * fix as its category (`classify`); anything else as an `InternalError`
 * with the driver's own error as the cause.
 */
export function refusal(error: unknown): ServiceError;
export function refusal(
  ...args: [ErrorCategory, ServiceErrorProps] | [unknown]
): ServiceError {
  if (args.length === 2) return new SERVICE_ERRORS[args[0]](args[1]);
  const [error] = args;
  if (isServiceError(error)) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === SERVICE_RULE_ERROR_CODE
  ) {
    return new RuleError({
      message: "message" in error ? String(error.message) : ""
    });
  }
  const cause = rawDatabaseError(error);
  const known = databaseRefusal(error);
  return known
    ? new SERVICE_ERRORS[known.category]({
        message: known.message,
        reason: known.reason,
        cause
      })
    : new InternalError({
        message: INTERNAL_MESSAGE,
        cause
      });
}

/**
 * A refusal as it is, written for the person; an internal failure under the
 * operation's own `message` (`Failed to void charge`), its cause kept for the
 * log. For an operation passing on what a posting refused.
 */
export function withFailureMessage(
  error: ServiceError,
  message: string
): ServiceError {
  return error.category === "internal"
    ? new InternalError({ message, cause: error })
    : error;
}
