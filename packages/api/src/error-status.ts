// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Its own file so `errors.ts`, which the gate imports, can read it too.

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

const CATEGORY_OF_STATUS = new Map<number, ErrorCategory>(
  Object.entries(ERROR_STATUS).map(([category, status]) => [
    status,
    category as ErrorCategory
  ])
);

/**
 * The category an HTTP status names: a 4xx none names is `validation`, a 5xx
 * `internal`. For a failure that only carries a status (an older ERP's answer
 * to MES, an error from a package below this one).
 */
export function categoryOfStatus(status: number): ErrorCategory {
  return (
    CATEGORY_OF_STATUS.get(status) ??
    (status >= 500 ? "internal" : "validation")
  );
}
