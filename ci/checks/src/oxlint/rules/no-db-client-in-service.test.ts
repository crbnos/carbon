// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noDbClientInService } from "./no-db-client-in-service";

describe("no-db-client-in-service", () => {
  it("flags every way to fetch or build a client, not the import that names it", () => {
    expect(
      findings(
        noDbClientInService,
        `import { getDatabaseClient } from "~/services/database.server";
const db = getDatabaseClient();
await seed(getJobDatabaseClient(5), args);
const pool = getProcessPool();
const client = getPostgresClient(pool, PostgresDriver);
const raw = new Pool({ connectionString });`
      ).map(({ line, snippet }) => [line, snippet])
    ).toEqual([
      [2, "getDatabaseClient"],
      [3, "getJobDatabaseClient"],
      [4, "getProcessPool"],
      [5, "getPostgresClient"],
      [5, "PostgresDriver"],
      [6, "Pool"]
    ]);
  });

  it("accepts a service that takes db and opens a transaction", () => {
    expect(
      snippets(
        noDbClientInService,
        `import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
export async function updateOrder(db: Kysely<KyselyDatabase>, updates) {
  return db.transaction().execute(async (trx) => {});
}`
      )
    ).toEqual([]);
  });
});
