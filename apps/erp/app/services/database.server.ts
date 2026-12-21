// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Database client singleton for server-side usage.
 * Similar to Prisma client singleton. from https://www.prisma.io/docs/guides/react-router-7
 * Polluting the global namespace like this is usually discouraged, but it's okay as we're just caching connections during development.
 * In production, this code path is not hit multiple times as ESM modules are only singletons by default.
 */
import { getPostgresClient, getProcessPool } from "@carbon/database/client";
import { queryLog, traceConnectionWaits } from "@carbon/logger/tracing.server";
import { customFieldsPlugin } from "./custom-fields.server";

const init = () => {
  const pool = traceConnectionWaits(getProcessPool());
  return getPostgresClient(pool, queryLog);
};

type ClientSingleton = ReturnType<typeof init>;

const globalForKysely = globalThis as unknown as {
  erpDatabase: ClientSingleton | undefined;
};

const database = globalForKysely.erpDatabase ?? init();

if (process.env.NODE_ENV !== "production")
  globalForKysely.erpDatabase = database;

// Keep request-aware plugins outside the dev cache. After a hot reload the
// cached client would otherwise keep reading the previous request context.
const client = database.withPlugin(customFieldsPlugin());
export const getDatabaseClient = () => client;
