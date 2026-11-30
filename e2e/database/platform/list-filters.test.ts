// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// `applyListFilters` gives the page `setGenericQueryFilters` gives, for every
// operator, order and cursor.

import { databaseOf } from "@carbon/auth/database.server";
import { fetchCounted } from "@carbon/database/query";
import { testId } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { type Cursor, type Paging, toPage } from "~/utils/cursor";
import { applyListFilters, applySearch } from "~/utils/list.server";
import {
  type GenericQueryFilters,
  setGenericQueryFilters,
  setSearchFilter
} from "~/utils/query";

const PAGING: Paging = { defaultSorts: [{ column: "name", ascending: true }] };

const args = (
  over: Partial<GenericQueryFilters> = {}
): Partial<GenericQueryFilters> => ({ limit: 5, cursor: null, ...over });

const filter = (column: string, operator: string, value: string) => ({
  filters: [{ column, operator, value }]
});

const CASES: Record<string, Partial<GenericQueryFilters>> = {
  "the default order": {},
  "a descending order over nulls": {
    sorts: [{ sortBy: "website", sortAsc: false }]
  },
  "an ascending order over nulls": {
    sorts: [{ sortBy: "website", sortAsc: true }]
  },
  "two orders": {
    sorts: [
      { sortBy: "website", sortAsc: true },
      { sortBy: "name", sortAsc: false }
    ]
  },
  "a timestamp": { sorts: [{ sortBy: "createdAt", sortAsc: false }] },
  "a custom field": {
    sorts: [{ sortBy: "customFields->>tier", sortAsc: true }]
  },
  "another table's column, dropped": {
    sorts: [{ sortBy: "contact.name", sortAsc: true }]
  },
  eq: filter("name", "eq", "Customer 3"),
  neq: filter("name", "neq", "Customer 3"),
  gt: filter("taxPercent", "gt", "0.05"),
  gte: filter("taxPercent", "gte", "0.05"),
  lt: filter("taxPercent", "lt", "0.05"),
  lte: filter("taxPercent", "lte", "0.05"),
  contains: filter("tags", "contains", "red,blue"),
  startsWith: filter("name", "startsWith", "customer 1"),
  in: filter("name", "in", "Customer 1,Customer 2,it's"),
  between: filter("taxPercent", "between", "0.02,0.06"),
  "between, open": filter("taxPercent", "between", "0.06,"),
  "a custom field's filter": filter("customFields->>tier", "eq", "gold"),
  "no such column": filter("nothing", "eq", "x"),
  offset: { cursor: undefined, offset: 3, limit: 4 },
  "an exact count": { exactCount: true }
};

test("a list pages as it did through PostgREST", async ({
  company,
  client
}) => {
  const { companyId } = company;
  await company.db
    .insertInto("customer")
    .values(
      Array.from({ length: 23 }, (_, i) => ({
        companyId,
        name: `Customer ${i}`,
        readableId: testId(),
        website: i % 3 === 0 ? null : `w${i % 5}`,
        taxPercent: i / 100,
        tags: i % 2 === 0 ? ["red", `t${i}`] : i % 5 === 0 ? ["blue"] : null,
        customFields: JSON.stringify(
          i % 4 === 0 ? {} : { tier: i % 2 ? "gold" : "silver" }
        ),
        createdAt: `2026-01-01T00:00:${String(i % 10).padStart(2, "0")}.123456Z`,
        createdBy: "system"
      }))
    )
    .execute();
  const rest = (over: Partial<GenericQueryFilters>, search?: string) =>
    setGenericQueryFilters(
      setSearchFilter(
        client
          .from("customer")
          .select("*", over.cursor ? {} : { count: "exact" })
          .eq("companyId", companyId),
        search,
        ["name", "website"]
      ),
      args(over),
      PAGING
    );
  const direct = (over: Partial<GenericQueryFilters>, search?: string) =>
    fetchCounted(
      applyListFilters(
        applySearch(
          databaseOf(client)
            .selectFrom("customer")
            .selectAll()
            .where("companyId", "=", companyId),
          search,
          ["name", "website"]
        ),
        args(over),
        PAGING
      ),
      over.cursor ? undefined : "exact"
    );

  for (const [name, over] of Object.entries(CASES)) {
    let cursor: Cursor | null | undefined =
      over.cursor === undefined && "cursor" in over ? undefined : null;
    for (let page = 0; page < 8; page++) {
      const request = { ...over, ...(cursor === undefined ? {} : { cursor }) };
      const [theirs, ours] = [await rest(request), await direct(request)];
      expect(ours.error?.code, `${name}, page ${page}`).toBe(
        theirs.error?.code
      );
      expect(ours.data, `${name}, page ${page}`).toEqual(theirs.data);
      expect(ours.count ?? null, `${name}, page ${page}`).toBe(
        theirs.count ?? null
      );
      if (!theirs.data || cursor === undefined || over.exactCount) break;
      const { nextCursor } = toPage(
        theirs.data as Record<string, unknown>[],
        { limit: 5, sorts: over.sorts },
        PAGING
      );
      if (!nextCursor) break;
      cursor = JSON.parse(
        Buffer.from(nextCursor, "base64url").toString()
      ) as Cursor;
    }
  }
  const stale = { cursor: { values: ["x"], id: "x", keys: ["other:asc"] } };
  expect((await direct(stale)).data).toEqual((await rest(stale)).data);
  for (const search of ["customer 1", "W2, customer", "100%", "a_b", "(x"]) {
    expect((await direct({}, search)).data, search).toEqual(
      (await rest({}, search)).data
    );
  }
});
