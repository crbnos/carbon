// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { encodeCursor } from "./cursor";
import {
  formatRangeFilter,
  getEffectiveSorts,
  getGenericFilter,
  getGenericQueryFilters,
  type Filterable,
  getSearchTokens,
  LIST_COUNT,
  listCount,
  parseRangeFilter,
  setGenericQueryFilters,
  setSearchFilter
} from "./query";

describe("getSearchTokens", () => {
  it("splits a multi-word search into tokens", () => {
    expect(getSearchTokens("M8 Washer")).toEqual(["M8", "Washer"]);
  });

  it("trims and collapses surrounding and repeated whitespace", () => {
    expect(getSearchTokens("  M8   Washer  ")).toEqual(["M8", "Washer"]);
  });

  it("strips PostgREST-structural characters instead of splitting on them", () => {
    expect(getSearchTokens("Washer, Flat (M8)")).toEqual([
      "Washer",
      "Flat",
      "M8"
    ]);
  });

  it("returns a single word as one token", () => {
    expect(getSearchTokens("M8")).toEqual(["M8"]);
  });

  it("returns an empty array for whitespace-only input", () => {
    expect(getSearchTokens("   ")).toEqual([]);
  });
});

type ListQuery = Filterable;

/** What PostgREST is sent for a list query `apply` was applied to. */
async function sent(apply: (query: ListQuery) => ListQuery) {
  let url: URL | undefined;
  const client = createClient<Database>("http://list.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        url = new URL(String(input));
        return Response.json([]);
      }
    }
  });
  // A real table: a typed builder is what the list helpers are given.
  await apply(client.from("unitOfMeasure").select("*"));
  return [...url!.searchParams].filter(([key]) => key !== "select");
}

describe("setSearchFilter", () => {
  const search = (value: string | null) =>
    sent((query) =>
      setSearchFilter(query, value, ["name", "readableIdWithRevision"])
    );

  it("asks for a column match of every word, in their order", async () => {
    expect(await search("M8 Washer")).toEqual([
      ["or", '(name.ilike."%M8%",readableIdWithRevision.ilike."%M8%")'],
      ["or", '(name.ilike."%Washer%",readableIdWithRevision.ilike."%Washer%")']
    ]);
  });

  it.each([null, "", "   "])("does not filter on %j", async (value) => {
    expect(await search(value)).toEqual([]);
  });
});

describe("between filter", () => {
  it("round-trips a closed range and both open-ended ranges", () => {
    for (const [from, to] of [
      ["2026-10-01", "2026-10-31"],
      ["2026-10-01", null],
      [null, "2026-10-31"]
    ]) {
      const value = formatRangeFilter(from, to);
      expect(value).not.toBeNull();
      expect(parseRangeFilter(value!)).toEqual({ from, to });
    }
  });

  it("has no value when neither bound is set", () => {
    expect(formatRangeFilter(null, undefined)).toBeNull();
  });

  it("survives the URL: an open-ended range still parses as a filter", () => {
    const params = new URLSearchParams();
    params.append(
      "filter",
      `startDate:between:${formatRangeFilter(null, "2026-10-31")}`
    );

    expect(getGenericQueryFilters(params).filters).toEqual([
      { column: "startDate", operator: "between", value: ",2026-10-31" }
    ]);
  });

  it.each([
    [
      "2026-10-01,2026-10-31",
      [
        ["dueDate", "gte.2026-10-01"],
        ["dueDate", "lte.2026-10-31"]
      ]
    ],
    ["2026-10-01,", [["dueDate", "gte.2026-10-01"]]],
    [",2026-10-31", [["dueDate", "lte.2026-10-31"]]]
  ])(
    "applies an inclusive bound for each side of %s",
    async (value, bounds) => {
      expect(
        await sent((query) =>
          getGenericFilter(query, "dueDate", "between", value)
        )
      ).toEqual(bounds);
    }
  );

  it.each([
    ["eq", "eq.a"],
    ["neq", "neq.a"],
    ["gt", "gt.a"],
    ["gte", "gte.a"],
    ["lt", "lt.a"],
    ["lte", "lte.a"],
    ["contains", "ov.{a}"],
    ["startsWith", "ilike.a%"],
    ["in", "in.(a)"]
  ])("sends the operator %s as %s", async (operator, filter) => {
    expect(
      await sent((query) => getGenericFilter(query, "name", operator, "a"))
    ).toEqual([["name", filter]]);
  });
});

describe("cursor paging params", () => {
  it("reads the cursor from ?after= and fixes the page size", () => {
    const cursor = { values: ["Bolt"], id: "it_1", keys: ["name:asc"] };
    const params = new URLSearchParams({ after: encodeCursor(cursor) });
    // ?limit= and ?offset= from old bookmarks are ignored.
    params.set("limit", "1000");
    params.set("offset", "500");

    expect(getGenericQueryFilters(params)).toMatchObject({
      limit: 100,
      cursor
    });
  });

  it("starts from the first page without ?after= or with a bad token", () => {
    expect(getGenericQueryFilters(new URLSearchParams()).cursor).toBeNull();
    expect(
      getGenericQueryFilters(new URLSearchParams({ after: "garbage" })).cursor
    ).toBeNull();
  });

  it("reads the Table's count request from ?count=exact, without a cursor", () => {
    const cursor = { values: ["Bolt"], id: "it_1", keys: ["name:asc"] };
    const params = new URLSearchParams({
      after: encodeCursor(cursor),
      count: "exact"
    });
    expect(getGenericQueryFilters(params)).toMatchObject({
      cursor: null,
      exactCount: true
    });
    expect(getGenericQueryFilters(new URLSearchParams())).not.toHaveProperty(
      "exactCount"
    );
  });
});

describe("listCount", () => {
  it("counts page 1 with LIST_COUNT, a later page not at all", () => {
    expect(listCount({ cursor: null })).toBe(LIST_COUNT);
    expect(listCount(undefined)).toBe(LIST_COUNT);
    expect(
      listCount({ cursor: { values: [], id: "a", keys: [] } })
    ).toBeUndefined();
  });

  it("counts exactly for the count request", () => {
    expect(listCount({ cursor: null, exactCount: true })).toBe("exact");
  });
});

describe("getEffectiveSorts", () => {
  const defaults = [
    { column: "createdAt", ascending: false },
    { column: "name", ascending: true, foreignTable: "customer" }
  ];

  it("uses the defaults, minus foreign-table sorts, when the user has none", () => {
    expect(getEffectiveSorts({ sorts: [] }, defaults)).toEqual([
      { column: "createdAt", ascending: false }
    ]);
  });

  it("uses the user's sorts and drops a sort on another table's column", () => {
    expect(
      getEffectiveSorts(
        {
          sorts: [
            { sortBy: "customer.name", sortAsc: true },
            { sortBy: "dueDate", sortAsc: true }
          ]
        },
        defaults
      )
    ).toEqual([{ column: "dueDate", ascending: true }]);
  });

  it("falls back to the defaults when every user sort is dropped", () => {
    expect(
      getEffectiveSorts(
        { sorts: [{ sortBy: "customer.name", sortAsc: true }] },
        defaults
      )
    ).toEqual([{ column: "createdAt", ascending: false }]);
  });
});

describe("setGenericQueryFilters", () => {
  const sorts = [{ column: "createdAt", ascending: false }];
  const page = (
    args: Parameters<typeof setGenericQueryFilters>[1],
    paging?: Parameters<typeof setGenericQueryFilters>[2]
  ) => sent((query) => setGenericQueryFilters(query, args, paging));
  const byDate = [["order", "createdAt.desc,id.asc"]];

  it("asks for one extra row in cursor mode (list loaders)", async () => {
    expect(await page({ limit: 100, cursor: null }, sorts)).toEqual([
      ...byDate,
      ["limit", "101"]
    ]);
  });

  it("asks for one row for the count request", async () => {
    expect(
      await page({ limit: 100, cursor: null, exactCount: true }, sorts)
    ).toEqual([...byDate, ["limit", "1"]]);
  });

  // MCP and the v1 API.
  it.each([
    ["no cursor key", {}],
    ["an undefined cursor", { cursor: undefined }]
  ])("pages by exact offset with %s", async (_, cursor) => {
    expect(await page({ limit: 50, offset: 100, ...cursor }, sorts)).toEqual([
      ...byDate,
      ["offset", "100"],
      ["limit", "50"]
    ]);
  });

  it("filters after a cursor cut for the same order", async () => {
    const cursor = {
      values: ["2026-10-13"],
      id: "so_1",
      keys: ["createdAt:desc"]
    };
    expect(await page({ limit: 100, cursor }, { defaultSorts: sorts })).toEqual(
      [
        [
          "or",
          '(createdAt.lt."2026-10-13",and(createdAt.eq."2026-10-13",id.gt."so_1"))'
        ],
        ...byDate,
        ["limit", "101"]
      ]
    );
  });

  it("returns no rows for a cursor cut for another order", async () => {
    const cursor = { values: ["Bolt"], id: "it_1", keys: ["name:asc"] };
    expect(
      await page(
        { limit: 100, cursor },
        { defaultSorts: sorts, idColumn: "itemId" }
      )
    ).toEqual([
      ["or", "(and(itemId.is.null,itemId.not.is.null))"],
      ["order", "createdAt.desc,itemId.asc"],
      ["limit", "101"]
    ]);
  });

  it("breaks ties by the list's own id column", async () => {
    expect(
      await page(
        { sorts: [{ sortBy: "name", sortAsc: true }] },
        { defaultSorts: sorts, idColumn: "itemId" }
      )
    ).toEqual([["order", "name.asc,itemId.asc"]]);
  });

  it("adds no second id order when the order already ends with the id", async () => {
    expect(
      await page({ cursor: null }, [{ column: "id", ascending: false }])
    ).toEqual([["order", "id.desc"]]);
  });

  it("orders by the id alone when a cursor list has no sorts", async () => {
    expect(await page({ cursor: null })).toEqual([["order", "id.asc"]]);
  });

  it("leaves a query nothing orders in its own order (an RPC's ORDER BY)", async () => {
    expect(await page({ limit: 1000, offset: 0 })).toEqual([
      ["offset", "0"],
      ["limit", "1000"]
    ]);
  });

  it("does not page at all without a limit", async () => {
    expect(await page({}, sorts)).toEqual(byDate);
  });

  it("applies each filter that has a value", async () => {
    expect(
      await page({
        filters: [
          { column: "status", operator: "in", value: "Draft,Open" },
          { column: "name", operator: "eq", value: "" }
        ]
      })
    ).toEqual([["status", "in.(Draft,Open)"]]);
  });
});
