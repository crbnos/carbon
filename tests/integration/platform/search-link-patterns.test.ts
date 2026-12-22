// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Global search filters by the record pages a person can open before its
// limit, so results on other pages cannot crowd out the ones they may see.
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("returns the materials a Materials viewer may open when parts rank first", async ({
  db,
  company
}) => {
  const { companyId } = company;
  // CI's test database runs without the search-index triggers, so make the table when missing.
  await sql`
    SELECT create_company_search_index(${companyId})
    WHERE to_regclass(${`public."searchIndex_${companyId}"`}) IS NULL`.execute(
    db
  );
  const table = sql.table(`searchIndex_${companyId}`);
  // Three parts that start with the query rank above the one material.
  await sql`
    INSERT INTO ${table} ("entityType", "entityId", title, link, "searchVector")
    VALUES
      ('item', 'p1', 'BOLT-1', '/x/part/p1', to_tsvector('english', 'BOLT-1')),
      ('item', 'p2', 'BOLT-2', '/x/part/p2', to_tsvector('english', 'BOLT-2')),
      ('item', 'p3', 'BOLT-3', '/x/part/p3', to_tsvector('english', 'BOLT-3')),
      ('item', 'm1', 'Steel for a bolt', '/x/material/m1',
        to_tsvector('english', 'Steel for a bolt'))`.execute(db);

  const search = async (patterns: string[] | null) => {
    const { rows } = await sql<{ entityId: string }>`
      SELECT "entityId" FROM search_company_index_scoped(
        ${companyId}, 'bolt', ARRAY['item'], 2, ${patterns}::text[])`.execute(
      db
    );
    return rows.map((row) => row.entityId);
  };

  expect(await search(null)).toEqual(["p3", "p2"]);
  expect(await search(["/x/material/%"])).toEqual(["m1"]);
  expect(await search(["/x/part/%", "/x/material/%"])).toEqual(["p3", "p2"]);
});
