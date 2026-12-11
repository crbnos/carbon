// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildKeysetFilter,
  decodeCursor,
  decodeOffsetToken,
  encodeCursor,
  encodeOffsetToken,
  readSortValue,
  toPage
} from "./cursor";

describe("encodeCursor / decodeCursor", () => {
  it("round-trips a cursor, including non-ASCII text and arrays", () => {
    const cursor = {
      values: ['Müller, (GmbH) "quoted"', 12.5, true, null, ["a", "b"]],
      id: "so_123",
      keys: ["name:asc", "total:desc", "paid:asc", "dueDate:asc", "tags:asc"]
    };
    const token = encodeCursor(cursor);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(token)).toEqual(cursor);
  });

  it("returns null for garbage", () => {
    expect(decodeCursor("not a cursor!!")).toBeNull();
    expect(decodeCursor("e30")).toBeNull(); // "{}"
    expect(decodeCursor(btoa(JSON.stringify({ values: [{}], id: "x" })))).toBe(
      null
    );
    expect(
      decodeCursor(btoa(JSON.stringify({ values: [], id: 1, keys: [] })))
    ).toBe(null);
  });
});

describe("encodeOffsetToken / decodeOffsetToken", () => {
  it("round-trips an offset", () => {
    expect(decodeOffsetToken(encodeOffsetToken(300))).toBe(300);
  });

  it("reads a missing, malformed or negative token as 0", () => {
    expect(decodeOffsetToken(null)).toBe(0);
    expect(decodeOffsetToken("garbage!!")).toBe(0);
    expect(decodeOffsetToken(btoa(JSON.stringify({ offset: -5 })))).toBe(0);
    expect(decodeOffsetToken(btoa(JSON.stringify({ offset: "9" })))).toBe(0);
  });
});

describe("buildKeysetFilter", () => {
  it("adds no tie-breaker when the last sort is the id itself", () => {
    expect(
      buildKeysetFilter(
        [{ column: "id", ascending: false }],
        { values: ["x"], id: "x" },
        "id"
      )
    ).toBe('id.lt."x"');
  });
});

describe("readSortValue", () => {
  it("reads a custom field as text", () => {
    const row = { customFields: { color: "Red", size: 4 } };
    expect(readSortValue(row, "customFields->>color")).toBe("Red");
    expect(readSortValue(row, "customFields->>size")).toBe("4");
    expect(readSortValue(row, "customFields->>missing")).toBeNull();
    expect(readSortValue({ customFields: null }, "customFields->>x")).toBe(
      null
    );
  });
});

describe("toPage", () => {
  const sorts = [{ column: "name", ascending: true }];
  const rows = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `it_${i}`,
      name: `Item ${String(i).padStart(3, "0")}`
    }));

  it("drops the extra row and builds the cursor from the last kept row", () => {
    const page = toPage(rows(4), { limit: 3, sorts });
    expect(page.rows).toHaveLength(3);
    expect(page.nextCursor).not.toBeNull();
    expect(decodeCursor(page.nextCursor)).toEqual({
      values: ["Item 002"],
      id: "it_2",
      keys: ["name:asc"]
    });
  });

  it("returns every row and no cursor on the last page", () => {
    const page = toPage(rows(2), { limit: 3, sorts });
    expect(page.rows).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it("ends the list when the id column is not in the row", () => {
    const page = toPage(rows(4), { limit: 3, sorts, idColumn: "itemId" });
    expect(page.nextCursor).toBeNull();
  });

  it("resolves the order from the list's paging", () => {
    const paging = {
      defaultSorts: [
        { column: "name", ascending: true },
        { column: "name", ascending: true, foreignTable: "supplier" }
      ]
    };
    const fromDefaults = toPage(rows(4), { limit: 3 }, paging);
    expect(decodeCursor(fromDefaults.nextCursor)?.keys).toEqual(["name:asc"]);

    const fromUser = toPage(
      rows(4),
      { limit: 3, sorts: [{ sortBy: "id", sortAsc: false }] },
      paging
    );
    expect(decodeCursor(fromUser.nextCursor)).toEqual({
      values: ["it_2"],
      id: "it_2",
      keys: ["id:desc"]
    });
  });
});
