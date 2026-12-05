// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { isTaggedError, TaggedError } from "@carbon/database/postgrest";
import { describeCause, type FailureReason } from "@carbon/utils/error-reason";
import { ERROR_STATUS, type ErrorCategory } from "./error-status";

type Detail = {
  /** The underlying failure: logged, never sent. */
  cause?: unknown;
  /** The operation's own message, when `reason` says why it failed. */
  title?: string;
  /** Why it failed, as data: a trigger's RAISE, an exception's message. */
  reason?: FailureReason;
};

type Props<C extends ErrorCategory> = Detail & {
  message: string;
  category: C;
};

/**
 * The class of an error a service function returns: tagged `tag` (sent as
 * `code`), refused as `category` (which gives the HTTP status). `message` is
 * written for the person. The ten category classes below come from it, and so
 * does a named error a caller branches on:
 * `class StockTransferNotReleased extends Refusal("StockTransferNotReleased", "rule") {}`.
 */
export function Refusal<Tag extends string, C extends ErrorCategory>(
  tag: Tag,
  category: C
) {
  return class extends TaggedError(tag)<Props<C>> {
    constructor(message: string, detail: Detail = {}) {
      // A refusal is returned, not thrown: nobody reads its stack, and
      // capturing one is most of what creating it costs.
      const limit = Error.stackTraceLimit;
      if (category !== "internal") Error.stackTraceLimit = 0;
      const reason =
        detail.reason ??
        (category === "internal" ? describeCause(detail.cause) : null) ??
        undefined;
      super({
        message,
        category,
        cause: detail.cause,
        reason,
        title: detail.title ?? (reason ? message : undefined)
      });
      Error.stackTraceLimit = limit;
    }

    get status(): (typeof ERROR_STATUS)[C] {
      return ERROR_STATUS[category];
    }

    /** Its fields as data: never the cause or the stack, which quote the server. */
    override toJSON() {
      return {
        _tag: this._tag,
        category: this.category,
        message: this.message,
        ...(this.title && { title: this.title }),
        ...(this.reason && { reason: this.reason })
      };
    }
  };
}

export class ValidationRefusal extends Refusal("Validation", "validation") {}
export class UnauthenticatedRefusal extends Refusal(
  "Unauthenticated",
  "unauthenticated"
) {}
export class EntitlementRefusal extends Refusal("Entitlement", "entitlement") {}
export class ForbiddenRefusal extends Refusal("Forbidden", "forbidden") {}
export class NotFoundRefusal extends Refusal("NotFound", "notFound") {}
export class ConflictRefusal extends Refusal("Conflict", "conflict") {}
export class RuleRefusal extends Refusal("Rule", "rule") {}
export class RateLimitedRefusal extends Refusal("RateLimited", "rateLimited") {}
export class UnavailableRefusal extends Refusal("Unavailable", "unavailable") {}
/** A failure the caller cannot fix: its message is generic, the cause is logged. */
export class InternalFailure extends Refusal("Internal", "internal") {}

/** The class that refuses as each category. */
export const REFUSALS = {
  validation: ValidationRefusal,
  unauthenticated: UnauthenticatedRefusal,
  entitlement: EntitlementRefusal,
  forbidden: ForbiddenRefusal,
  notFound: NotFoundRefusal,
  conflict: ConflictRefusal,
  rule: RuleRefusal,
  rateLimited: RateLimitedRefusal,
  unavailable: UnavailableRefusal,
  internal: InternalFailure
} as const satisfies Record<ErrorCategory, unknown>;

/** The error of each category. */
export type RefusalOf<C extends ErrorCategory> = InstanceType<
  (typeof REFUSALS)[C]
>;

/** Any error a service function returns. A named refusal is one of these too. */
export type ServiceError = InstanceType<ReturnType<typeof Refusal>>;

/** Whether `value` is an error a service function returns. */
export function isServiceError(value: unknown): value is ServiceError {
  if (!isTaggedError(value)) return false;
  const { category } = value as unknown as { category?: unknown };
  return typeof category === "string" && category in ERROR_STATUS;
}

/** The refusal of `category`: for a category only known at run time (a status, a table). */
export function refusal<C extends ErrorCategory>(
  category: C,
  message: string,
  detail?: Detail
): RefusalOf<C> {
  return new REFUSALS[category](message, detail) as RefusalOf<C>;
}
