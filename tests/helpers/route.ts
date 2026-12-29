// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Calls a route's loader or action with `request`, as React Router does. Of
 *  the framework's arguments a test builds only those a route reads. */
export function callRoute<Args, Result>(
  handler: (args: Args) => Result,
  request: Request,
  {
    params = {},
    context = {}
  }: { params?: Record<string, string>; context?: unknown } = {}
): Result {
  return handler({ request, params, context } as Args);
}
