// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { chunkFilterValues, readPagesInBatches } from "./batched-filter";

describe("chunkFilterValues", () => {
  // A plain 5-character value costs 5 bytes plus a 3-byte separator: three fit
  // a 30-byte budget (24), a fourth would not (32).
  it("splits values in order once the next would pass the budget", () => {
    expect(
      chunkFilterValues(["aaaaa", "bbbbb", "ccccc", "ddddd"], {
        budgetBytes: 30
      })
    ).toEqual([["aaaaa", "bbbbb", "ccccc"], ["ddddd"]]);
  });

  // "a,b" encodes to "a%2Cb" (5), plus the 6 bytes of supabase-js's quotes and
  // the separator: 14. Two fit 30 bytes (28), a third would not (42).
  it("counts the quotes supabase-js adds around , ( and )", () => {
    expect(
      chunkFilterValues(["a,b", "c(d", "e)f"], { budgetBytes: 30 })
    ).toEqual([["a,b", "c(d"], ["e)f"]]);
  });

  it("dedupes, and returns nothing for no values", () => {
    expect(chunkFilterValues(["a", "b", "a", "b"])).toEqual([["a", "b"]]);
    expect(chunkFilterValues([])).toEqual([]);
  });

  it("gives a value larger than the whole budget its own batch", () => {
    const huge = "x".repeat(5000);
    expect(chunkFilterValues(["a", huge, "b"])).toEqual([["a"], [huge], ["b"]]);
  });
});

type Row = { id: string; key: string };
type Page = { data: Row[] | null; error: { message: string } | null };

/** Pages of `rows` matching the batch, as PostgREST's `max_rows` of 1,000 cuts them. */
function pagesOf(rows: Row[], asked: Array<[string[], number, number]>) {
  return async (batch: string[], from: number, to: number): Promise<Page> => {
    asked.push([batch, from, to]);
    const matched = rows.filter((row) => batch.includes(row.key));
    return {
      data: matched.slice(from, Math.min(to + 1, from + 1000)),
      error: null
    };
  };
}

describe("readPagesInBatches", () => {
  it("pages a batch that matches more than 1,000 rows", async () => {
    // One method id with 2,500 BOM lines: a single read stops at 1,000.
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      id: `line-${i}`,
      key: "method-1"
    }));
    const asked: Array<[string[], number, number]> = [];

    const result = await readPagesInBatches(
      [["method-1"]],
      pagesOf(rows, asked)
    );

    expect(result).toEqual({ data: rows, error: null });
    expect(asked).toEqual([
      [["method-1"], 0, 999],
      [["method-1"], 1000, 1999],
      [["method-1"], 2000, 2999]
    ]);
  });

  it("concatenates the rows of every batch", async () => {
    const rows = [
      { id: "1", key: "a" },
      { id: "2", key: "b" }
    ];
    expect(await readPagesInBatches([["a"], ["b"]], pagesOf(rows, []))).toEqual(
      {
        data: rows,
        error: null
      }
    );
  });

  // A partial result read as whole makes a sync delete rows.
  it("returns no rows alongside an error, and stops asking", async () => {
    const asked: string[][] = [];
    const result = await readPagesInBatches(
      [["a"], ["b"], ["c"]],
      async (batch): Promise<Page> => {
        asked.push(batch);
        return batch[0] === "b"
          ? { data: null, error: { message: "boom" } }
          : { data: [{ id: "1", key: "a" }], error: null };
      }
    );
    expect(asked).toEqual([["a"], ["b"]]);
    expect(result).toEqual({ data: [], error: { message: "boom" } });
  });
});
