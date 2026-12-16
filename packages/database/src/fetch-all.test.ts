// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { fetchAllPages } from "./fetch-all.ts";

// `fetchAll` is the only thing standing between a >1000-row read and a silently
// truncated one, and the local dev stack does not enforce `max_rows` — so the
// paging arithmetic can only be pinned here, never by running the app. The
// contract: every row is returned in order, the loop stops on the first short
// page, an error on any page propagates instead of yielding partial data, and a
// server that ignores `Range` trips the backstop rather than hanging.

type Row = { id: number };

/** A table of `rows` that answers the range it is asked for, recording each. */
function table(rows: Row[], opts: { ignoreRange?: boolean } = {}) {
  const ranges: [number, number][] = [];
  const fetchPage = async (from: number, to: number) => {
    ranges.push([from, to]);
    // A server ignoring Range returns a full page every time — the condition
    // the MAX_PAGES backstop exists for.
    const page = opts.ignoreRange
      ? rows.slice(0, to - from + 1)
      : rows.slice(from, to + 1);
    return { data: page, error: null };
  };
  return { fetchPage, ranges };
}

it("fetchAllPages returns every row, in order, across pages", async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({ id: i }));
  const { fetchPage, ranges } = table(rows);

  const result = await fetchAllPages<Row>(fetchPage);

  expect(result.error).toEqual(null);
  expect(result.data?.length).toEqual(2500);
  // Order matters: callers index operations by position against a parallel array.
  expect(result.data?.[0]?.id).toEqual(0);
  expect(result.data?.[1250]?.id).toEqual(1250);
  expect(result.data?.[2499]?.id).toEqual(2499);
  // 1000 + 1000 + 500 — the third page is short and ends the loop.
  expect(ranges).toEqual([
    [0, 999],
    [1000, 1999],
    [2000, 2999]
  ]);
});

it("fetchAllPages propagates an error instead of returning partial data", async () => {
  const result = await fetchAllPages<Row>(async (from) =>
    from === 1000
      ? { data: null, error: { message: "boom", code: "57014" } }
      : {
          data: Array.from({ length: 1000 }, (_, i) => ({ id: i })),
          error: null
        }
  );

  // Partial data here would be indistinguishable from a complete read — the
  // exact failure the helper exists to prevent.
  expect(result.data).toEqual(null);
  expect(result.error?.message).toEqual("boom");
  // The whole PostgREST error survives, diagnostics included.
  expect(result.error?.code).toEqual("57014");
});

it("fetchAllPages refuses to loop forever when the server ignores Range", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ id: i }));
  const { fetchPage, ranges } = table(rows, { ignoreRange: true });

  const result = await fetchAllPages<Row>(fetchPage);

  expect(result.data).toEqual(null);
  expect(result.error?.message ?? "").toContain("refusing to plan");
  expect(ranges.length).toEqual(1000);
});
