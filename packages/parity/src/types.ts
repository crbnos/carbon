// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export type Body =
  | { kind: "empty" }
  | { kind: "json"; value: unknown }
  | { kind: "text"; value: string }
  | { kind: "base64"; value: string };

export type Headers = Record<string, string>;

export type HttpRequest = {
  method: string;
  path: string;
  headers: Headers;
  body: Body;
};
export type HttpResponse = { status: number; headers: Headers; body: Body };

/** Row changes per table (`schema.table`), from snapshots around one request. */
export type Effects = Record<
  string,
  {
    inserted: Record<string, unknown>[];
    deleted: Record<string, unknown>[];
    updated: {
      key: Record<string, unknown>;
      changes: Record<string, [unknown, unknown]>;
    }[];
  }
>;

/**
 * One line of a corpus or of a replay's output. A recording has the response the
 * original gave; a generated case may have none. `diff` reads both kinds.
 */
export type Exchange = {
  id: string;
  request: HttpRequest;
  response?: HttpResponse;
  effects?: Effects;
  /** The request could not be sent: a refused connection, a timeout. */
  error?: string;
};

/** A module passed with `--hooks`: what a capability's run needs beyond the defaults. */
export type Hooks = {
  /** Runs before each replayed request, e.g. to mint a fresh token for the target. */
  prepare?: (
    request: HttpRequest,
    context: { target: string }
  ) => HttpRequest | Promise<HttpRequest>;
  /** Paths left out of the comparison: `response.body.*.createdAt`. */
  ignore?: string[];
  /** Response headers compared; the rest differ by deployment, not behavior. */
  compareHeaders?: string[];
  /** Keys whose values are identifiers, masked consistently within a case. */
  idKey?: RegExp;
  /** Compare arrays as multisets: for endpoints that promise no order. */
  unorderedArrays?: boolean;
};

/** A difference someone looked at and accepted, with the reason in the PR. */
export type Accepted = { id: string; path: string; reason: string };
