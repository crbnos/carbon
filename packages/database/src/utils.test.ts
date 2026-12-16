// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PostgrestError } from "@supabase/postgrest-js";
import { describe, expect, it } from "vitest";
import { fetchAllPagesByIds, fetchAllRecordPages } from "./utils";

// `fetchAllRecords` is the only thing standing between a >1000-row read and a
// silently truncated one, and the local dev stack does not enforce `max_rows`, so
// the paging arithmetic can only be pinned here. The contract: every row in
// order, one request when the table fits in a page, pages past the first issued
// concurrently, an error on any page propagating instead of partial data, and a
// server that ignores `Range` tripping the backstop rather than hanging.

type Row = { id: number };
type PageOf<T> = { data: T[] | null; error: PostgrestError | null };

const boom = { message: "boom" } as PostgrestError;

/** A table of `rows` that answers the range it is asked for, a tick later. */
function table(
  rows: Row[],
  opts: { ignoreRange?: boolean; errorOnPage?: number } = {}
) {
  return (from: number, to: number) =>
    new Promise<PageOf<Row>>((resolve) => {
      setTimeout(() => {
        if (opts.errorOnPage === from / 1000) {
          resolve({ data: null, error: boom });
          return;
        }
        resolve({
          data: opts.ignoreRange
            ? rows.slice(0, to - from + 1)
            : rows.slice(from, to + 1),
          error: null
        });
      }, 0);
    });
}

const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i }));

describe("fetchAllRecords", () => {
  it("propagates an error rather than returning a partial read", async () => {
    const result = await fetchAllRecordPages<Row>(
      table(rowsOf(4500), { errorOnPage: 2 })
    );

    expect(result.data).toBeNull();
    expect(result.error?.message).toBe("boom");
  });

  it("refuses to return a partial read when the server ignores Range", async () => {
    const result = await fetchAllRecordPages<Row>(
      table(rowsOf(1000), { ignoreRange: true })
    );

    expect(result.data).toBeNull();
    expect(result.error?.message).toContain("exceeded");
  });
});

// `fetchAllByIds` guards the other limit: `.in()` writes every id into the URL,
// and the gateway rejects a request line it cannot buffer (HTTP 431). Each
// group must stay small, every group must be paged past the row cap, and a
// failed group must fail the read instead of dropping its rows.
describe("fetchAllByIds", () => {
  /** Rows per id; records each group it is asked for. */
  function byId(rowsPerId: number, opts: { failGroup?: number } = {}) {
    const groups: string[][] = [];
    const fetchPage = async (batch: string[], from: number, to: number) => {
      if (from === 0) groups.push(batch);
      const group = groups.length - 1;
      const rows = batch.flatMap((id) =>
        Array.from({ length: rowsPerId }, (_, i) => ({ id: `${id}:${i}` }))
      );
      return opts.failGroup === group
        ? { data: null, error: boom }
        : { data: rows.slice(from, to + 1), error: null };
    };
    return { fetchPage, groups };
  }

  const idsOf = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);

  it("sends at most 100 ids per request and returns every row", async () => {
    const { fetchPage, groups } = byId(3);
    const result = await fetchAllPagesByIds(idsOf(250), fetchPage);

    expect(groups.map((g) => g.length)).toEqual([100, 100, 50]);
    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(750);
  });

  it("pages a group whose rows pass the row cap", async () => {
    const { fetchPage } = byId(30);
    const result = await fetchAllPagesByIds(idsOf(100), fetchPage);

    expect(result.data).toHaveLength(3000);
  });

  it("fails the whole read when one group fails", async () => {
    const { fetchPage } = byId(1, { failGroup: 1 });
    const result = await fetchAllPagesByIds(idsOf(250), fetchPage);

    expect(result.data).toBeNull();
    expect(result.error?.message).toBe("boom");
  });
});
