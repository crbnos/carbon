// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient, type PostgrestError } from "@supabase/supabase-js";

/**
 * Carbon's API (PostgREST), signed in with the service role key, so it sees
 * every company's rows. A test reaches the database only this way: a hosted
 * instance does not expose Postgres. The key can write, so only record
 * questions use it, and they only read.
 */
export type Db = ReturnType<typeof connect>;

/** The company a run works in. Every question filters by its id. */
export interface Company {
  id: string;
}

export function connect(apiUrl: string, serviceRoleKey: string) {
  return createClient<Database>(apiUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

type Answer<T> = PromiseLike<{ data: T | null; error: PostgrestError | null }>;

/** The rows a query found; fails the test when the API refuses it. */
export async function rows<T>(query: Answer<T[]>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(`the API refused a query: ${error.message}`);
  return data ?? [];
}

/** The one row a query must find; fails the test on none, several or a refusal. */
export async function row<T>(query: Answer<T[]>): Promise<T> {
  const found = await rows(query);
  if (found.length !== 1)
    throw new Error(`expected one row, found ${found.length}`);
  const [only] = found;
  if (only === undefined) throw new Error("expected one row, found none");
  return only;
}

/** The company of the user the run signs in as; it must be exactly one. */
export async function companyOf(db: Db, email: string): Promise<Company> {
  const user = await row(db.from("user").select("id").eq("email", email));
  const memberships = await rows(
    db.from("userToCompany").select("companyId").eq("userId", user.id)
  );
  const [membership] = memberships;
  if (memberships.length !== 1 || !membership) {
    throw new Error(
      `${email} belongs to ${memberships.length} companies; the run needs exactly one`
    );
  }
  return { id: membership.companyId };
}
