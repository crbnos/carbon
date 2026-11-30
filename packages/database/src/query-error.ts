// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { PostgrestError } from "@supabase/postgrest-js";

/**
 * A failure the database or the connection reported, as PostgREST reports it.
 * Anything else is a bug in the code that built the query, and is thrown.
 */
export function queryError(error: unknown): PostgrestError {
  if (!(error instanceof Error) || !("code" in error)) throw error;
  const { code, message, detail, hint } = error as Error & {
    code: string;
    detail?: string;
    hint?: string;
  };
  return new PostgrestError({
    code,
    message,
    details: detail ?? "",
    hint: hint ?? ""
  });
}
