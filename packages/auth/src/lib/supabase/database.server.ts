// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type DatabaseIdentity,
  getCallerDatabase
} from "@carbon/database/caller";
import {
  getProcessPool,
  type Kysely,
  type KyselyDatabase
} from "@carbon/database/client";
import { oncePerRequest } from "@carbon/logger/context.server";
import { queryLog, traceConnectionWaits } from "@carbon/logger/tracing.server";
import { async } from "@carbon/utils/async";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decodeJwt } from "jose";

type Client = SupabaseClient<Database>;

/** Connections one request holds at once, of the process's 16. */
const REQUEST_CONNECTIONS = 8;

const databases = new WeakMap<Client, () => Kysely<KyselyDatabase>>();

/**
 * The database as the caller `client` acts for: the direct connection, under
 * the same row-level security the client's own calls have. Only a client the
 * server made has one (`client.server.ts`, `authorize`).
 */
export function databaseOf(client: Client): Kysely<KyselyDatabase> {
  const database = databases.get(client);
  if (!database) {
    throw new Error(
      "This client has no database: it was not made by the server"
    );
  }
  return database();
}

/** Says who `client` acts for. The identity must come from a verified caller. */
export function actsAs(client: Client, identity: () => DatabaseIdentity) {
  let database: Kysely<KyselyDatabase> | undefined;
  databases.set(client, () => {
    database ??= databaseAs(identity());
    return database;
  });
  return client;
}

export function databaseAs(identity: DatabaseIdentity) {
  return getCallerDatabase(traceConnectionWaits(getProcessPool()), identity, {
    log: queryLog,
    takeTurn: requestTurn()
  });
}

/** The caller an access token names. The token comes from our signed session
 *  cookie, or from our own signature: it is read here, not checked again. */
export const identityOf = (accessToken: string): DatabaseIdentity => ({
  role: "authenticated",
  claims: decodeJwt(accessToken)
});

export const SERVICE_ROLE: DatabaseIdentity = { role: "service_role" };

/** A request's reads share its turns, so one page cannot hold every connection. */
function requestTurn() {
  const limit = oncePerRequest("database:limit", () =>
    async.limit(REQUEST_CONNECTIONS)
  );
  return () =>
    new Promise<() => void>((started) => {
      void limit(() => new Promise<void>((end) => started(end)));
    });
}
