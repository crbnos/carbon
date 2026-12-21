// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { encodeCursor } from "./cursor";
import {
  formatRangeFilter,
  genericFilterSteps,
  genericQuerySteps,
  getEffectiveSorts,
  getGenericQueryFilters,
  getSearchTokens,
  LIST_COUNT,
  listCount,
  searchFilters
} from "./query";

describe("getSearchTokens", () => {
  it("strips PostgREST-structural characters instead of splitting on them", () => {
    expect(getSearchTokens("Washer, Flat (M8)")).toEqual([
      "Washer",
      "Flat",
      "M8"
    ]);
  });
});

describe("searchFilters", () => {
  const search = (value: string | null) =>
    searchFilters(value, ["name", "readableIdWithRevision"]);

  it("asks for a column match of every word, in their order", () => {
    expect(search("M8 Washer")).toEqual([
      'name.ilike."%M8%",readableIdWithRevision.ilike."%M8%"',
      'name.ilike."%Washer%",readableIdWithRevision.ilike."%Washer%"'
    ]);
  });

  it.each([null, "", "   "])("does not filter on %j", (value) => {
    expect(search(value)).toEqual([]);
  });
});

describe("between filter", () => {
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

  const bound = (filter: "gte" | "lte", value: string) => ({
    filter,
    column: "dueDate",
    value
  });

  it.each([
    [
      "2026-10-01,2026-10-31",
      [bound("gte", "2026-10-01"), bound("lte", "2026-10-31")]
    ],
    ["2026-10-01,", [bound("gte", "2026-10-01")]],
    [",2026-10-31", [bound("lte", "2026-10-31")]]
  ])("applies an inclusive bound for each side of %s", (value, bounds) => {
    expect(genericFilterSteps("dueDate", "between", value)).toEqual(bounds);
  });

  it.each([
    ["eq", "eq", "a"],
    ["neq", "neq", "a"],
    ["gt", "gt", "a"],
    ["gte", "gte", "a"],
    ["lt", "lt", "a"],
    ["lte", "lte", "a"],
    ["contains", "overlaps", ["a"]],
    ["startsWith", "ilike", "a%"],
    ["in", "in", ["a"]]
  ])("applies the operator %s as %s", (operator, filter, value) => {
    expect(genericFilterSteps("name", operator, "a")).toEqual([
      { filter, column: "name", value }
    ]);
  });

  it("compares a number bound as a number", () => {
    expect(genericFilterSteps("quantity", "gte", "10")).toEqual([
      { filter: "gte", column: "quantity", value: 10 }
    ]);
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
});

describe("genericQuerySteps", () => {
  const sorts = [{ column: "createdAt", ascending: false }];
  const byDate = [
    { order: "createdAt", ascending: false },
    { order: "id", ascending: true }
  ];

  it("asks for one row for the count request", () => {
    expect(
      genericQuerySteps({ limit: 100, cursor: null, exactCount: true }, sorts)
    ).toEqual([...byDate, { limit: 1 }]);
  });

  // MCP and the v1 API.
  it.each([
    ["no cursor key", {}],
    ["an undefined cursor", { cursor: undefined }]
  ])("pages by exact offset with %s", (_, cursor) => {
    expect(
      genericQuerySteps({ limit: 50, offset: 100, ...cursor }, sorts)
    ).toEqual([...byDate, { range: [100, 149] }]);
  });

  it("filters after a cursor cut for the same order", () => {
    const cursor = {
      values: ["2026-10-13"],
      id: "so_1",
      keys: ["createdAt:desc"]
    };
    expect(
      genericQuerySteps({ limit: 100, cursor }, { defaultSorts: sorts })
    ).toEqual([
      {
        or: 'createdAt.lt."2026-10-13",and(createdAt.eq."2026-10-13",id.gt."so_1")'
      },
      ...byDate,
      { limit: 101 }
    ]);
  });

  it("returns no rows for a cursor cut for another order", () => {
    const cursor = { values: ["Bolt"], id: "it_1", keys: ["name:asc"] };
    expect(
      genericQuerySteps(
        { limit: 100, cursor },
        { defaultSorts: sorts, idColumn: "itemId" }
      )
    ).toEqual([
      { or: "and(itemId.is.null,itemId.not.is.null)" },
      { order: "createdAt", ascending: false },
      { order: "itemId", ascending: true },
      { limit: 101 }
    ]);
  });

  it("adds no second id order when the order already ends with the id", () => {
    expect(
      genericQuerySteps({ cursor: null }, [{ column: "id", ascending: false }])
    ).toEqual([{ order: "id", ascending: false }]);
  });

  it("applies each filter that has a value", () => {
    expect(
      genericQuerySteps({
        filters: [
          { column: "status", operator: "in", value: "Draft,Open" },
          { column: "name", operator: "eq", value: "" }
        ]
      })
    ).toEqual([{ filter: "in", column: "status", value: ["Draft", "Open"] }]);
  });
});
