// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Where the tests' database is. The global setup refused to run without one
 *  (`setup.ts`). */
export function localDatabaseUrl(): string {
  const databaseUrl = process.env.SUPABASE_DB_URL;
  if (!databaseUrl) {
    throw new Error("These regressions require a local SUPABASE_DB_URL");
  }
  return databaseUrl;
}
