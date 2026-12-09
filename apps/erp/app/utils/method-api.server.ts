// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { authorize } from "@carbon/auth/auth.server";
import { z } from "zod";

type Api = Awaited<ReturnType<typeof authorize>>["api"];

type Result<T> = {
  data: T | null;
  error: {
    category: string;
    message: string;
    status: number;
    details?: unknown;
  } | null;
};

export const methodRootTypeValidator = z.enum(["make", "quote", "job"]);
export type MethodRootType = z.infer<typeof methodRootTypeValidator>;

/**
 * A service result as the method API answers it: the data, or
 * `{ error: { type, message, details } }` with the category's status. A
 * conflict's details name the later commits, a refusal's the refused changes.
 */
export function methodApiResponse<T>(result: Result<T>, status = 200) {
  if (result.error) {
    const { category, message, details } = result.error;
    return Response.json(
      { error: { type: category, message, details: details ?? null } },
      { status: result.error.status }
    );
  }
  return Response.json(result.data, { status });
}

/** A 400 in the method API's error shape. */
export function methodApiInvalid(message: string, details: unknown = null) {
  return Response.json(
    { error: { type: "validation", message, details } },
    { status: 400 }
  );
}

/** The history and commit operations of a root type. */
export function methodRootOperations(api: Api, type: MethodRootType) {
  switch (type) {
    case "make":
      return {
        commits: (id: string, page: { before?: number; limit?: number }) =>
          api.items.getItemMethodCommits({ makeMethodId: id, ...page }),
        commit: (id: string, revision: number) =>
          api.items.getItemMethodCommit({ makeMethodId: id, revision }),
        create: (id: string, input: CommitInput) =>
          api.items.commitItemMethod({ makeMethodId: id, ...input })
      };
    case "quote":
      return {
        commits: (id: string, page: { before?: number; limit?: number }) =>
          api.sales.getQuoteMethodCommits({ quoteMakeMethodId: id, ...page }),
        commit: (id: string, revision: number) =>
          api.sales.getQuoteMethodCommit({ quoteMakeMethodId: id, revision }),
        create: (id: string, input: CommitInput) =>
          api.sales.commitQuoteMethod({ quoteMakeMethodId: id, ...input })
      };
    case "job":
      return {
        commits: (id: string, page: { before?: number; limit?: number }) =>
          api.production.getJobMethodCommits({ jobMakeMethodId: id, ...page }),
        commit: (id: string, revision: number) =>
          api.production.getJobMethodCommit({ jobMakeMethodId: id, revision }),
        create: (id: string, input: CommitInput) =>
          api.production.commitJobMethod({ jobMakeMethodId: id, ...input })
      };
  }
}

type CommitInput = Parameters<
  Api["items"]["commitItemMethod"]
>[0] extends infer I
  ? Omit<I & object, "makeMethodId">
  : never;
