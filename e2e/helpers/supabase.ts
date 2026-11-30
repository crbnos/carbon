// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createServiceContext,
  type ServiceContext
} from "@carbon/api/service-fn.server";
import { actsAs, identityOf, SERVICE_ROLE } from "@carbon/auth/database.server";
import type { Database } from "@carbon/database";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function localEnv(): Record<string, string> {
  const file = ["apps/erp/.env.local", ".env.local"]
    .map((path) => resolve(import.meta.dirname, "../..", path))
    .find((path) => existsSync(path));
  if (!file) throw new Error("No .env.local: run crbn up");
  const env: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (match?.[1] && match[2] !== undefined) env[match[1]] = match[2].trim();
  }
  return env;
}

/**
 * The local stack's PostgREST, as the service role, from the `.env.local` that
 * `crbn up` writes. The unit-test config stubs SUPABASE_URL and the key, so a
 * service function's Supabase reads need the real values from that file.
 */
export function localServiceRoleClient(): SupabaseClient<Database> {
  return actsAs(localClient("SUPABASE_SERVICE_ROLE_KEY"), () => SERVICE_ROLE);
}

/** The same PostgREST with the anonymous key: a caller with no permissions. */
export function localAnonClient(): SupabaseClient<Database> {
  return actsAs(localClient("SUPABASE_ANON_KEY"), () => ({ role: "anon" }));
}

/** A local caller whose permissions come from its API key. */
export function localApiKeyClient(rawKey: string): SupabaseClient<Database> {
  return actsAs(
    localClient("SUPABASE_ANON_KEY", { "carbon-key": rawKey }),
    () => ({ role: "anon", apiKey: rawKey })
  );
}

/** A local user, whose permissions come from their access token. */
export function localUserClient(accessToken: string): SupabaseClient<Database> {
  return actsAs(
    localClient("SUPABASE_ANON_KEY", {
      Authorization: `Bearer ${accessToken}`
    }),
    () => identityOf(accessToken)
  );
}

function localClient(
  keyName: "SUPABASE_SERVICE_ROLE_KEY" | "SUPABASE_ANON_KEY",
  headers: Record<string, string> = {}
): SupabaseClient<Database> {
  const env = localEnv();
  const port = env.PORT_API;
  const key = env[keyName];
  if (!port || !key) {
    throw new Error(`.env.local names no PORT_API and ${keyName}`);
  }
  return createClient<Database>(`http://localhost:${port}`, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers }
  });
}

/**
 * A system service context whose caller and service-role clients are the
 * local PostgREST and whose `pg` is the fixture's connection, so a test can
 * run an operation (`production.server.ts`, …) as a route does. An operation
 * that holds a transaction while it reads again (the purchase order edit
 * lock) needs `pg` from `connect({ maxConnections: 2 })`.
 */
export function operationContext(
  company: { db: unknown; companyId: string; groupId: string },
  client: SupabaseClient<Database>,
  onBehalfOf: string,
  pg: unknown = company.db
): ServiceContext {
  return createServiceContext({
    actor: { type: "system", onBehalfOf },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client as never,
    system: () => client as never,
    pg: () => pg as never,
    kv: () => {
      throw new Error("No kv in a database test");
    }
  });
}
