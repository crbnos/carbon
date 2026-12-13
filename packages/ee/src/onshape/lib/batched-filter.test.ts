// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { chunkFilterValues, selectInBatches } from "./batched-filter";

// Measured gateway limit: a 3,821-byte request line succeeds, 4,001 fails.
const REQUEST_LINE_LIMIT = 3821;

/** The length of the request line supabase-js sends for `.in(column, values)`. */
async function requestLineLength(
  column: string,
  values: string[]
): Promise<number> {
  let line = "";
  const client = createClient("http://gateway.test", "key", {
    global: {
      fetch: async (input) => {
        const { pathname, search } = new URL(String(input));
        line = `GET ${pathname}${search} HTTP/1.1`;
        return Response.json([]);
      }
    }
  });
  await client
    .from("externalIntegrationMapping")
    .select("id")
    .in(column, values);
  return line.length;
}

const externalId = (i: number) =>
  `d8247ee963c19d092f559c08:70719a8d835c474854aba1a1:J${String(i).padStart(2, "0")}D`;

describe("chunkFilterValues", () => {
  it("accounts for the quotes supabase-js adds around , ( and )", async () => {
    const values = Array.from({ length: 200 }, (_, i) => `PART,(${i})`);
    for (const batch of chunkFilterValues(values)) {
      expect(await requestLineLength("readableId", batch)).toBeLessThan(
        REQUEST_LINE_LIMIT
      );
    }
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

/**
 * A fake supabase-js builder over `rows`: `.in()` is the batch, `.order()` and
 * `.range()` behave as PostgREST's do, and a page never exceeds `maxRows`.
 */
function fakeTable<Row extends { id: string; key: string }>(
  rows: Row[],
  log: { pages: Array<{ batch: string[]; from: number; to: number }> },
  maxRows = 1000
) {
  return (batch: string[]) => {
    const orders: string[] = [];
    const query = {
      order(column: string) {
        orders.push(column);
        return query;
      },
      range(from: number, to: number) {
        log.pages.push({ batch, from, to });
        const matched = rows
          .filter((row) => batch.includes(row.key))
          .sort((a, b) => {
            for (const column of orders) {
              const left = String(a[column as keyof Row]);
              const right = String(b[column as keyof Row]);
              if (left !== right) return left < right ? -1 : 1;
            }
            return 0;
          });
        const end = Math.min(to + 1, from + maxRows);
        return Promise.resolve({
          data: matched.slice(from, end),
          error: null as { message: string } | null
        });
      }
    };
    return query;
  };
}

describe("selectInBatches", () => {
  it("pages a batch that matches more than 1,000 rows", async () => {
    // One method id with 2,500 BOM lines: a single read stops at 1,000.
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      id: `line-${String(i).padStart(5, "0")}`,
      key: "method-1"
    }));
    const log = {
      pages: [] as Array<{ batch: string[]; from: number; to: number }>
    };
    const result = await selectInBatches(["method-1"], fakeTable(rows, log));
    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(2500);
    expect(new Set(result.data.map((row) => row.id)).size).toBe(2500);
    expect(log.pages.map((page) => [page.from, page.to])).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999]
    ]);
  });

  it("orders every page by id after the query's own order", async () => {
    const orders: string[][] = [];
    await selectInBatches(["a"], () => {
      const seen: string[] = [];
      orders.push(seen);
      const query = {
        order(column: string) {
          seen.push(column);
          return query;
        },
        range: () => Promise.resolve({ data: [], error: null })
      };
      return query.order("revision");
    });
    expect(orders).toEqual([["revision", "id"]]);
  });

  it("returns no rows alongside an error, and stops asking", async () => {
    const values = Array.from({ length: 334 }, (_, i) => externalId(i));
    let calls = 0;
    const result = await selectInBatches(values, () => {
      const query = {
        order: () => query,
        range: () => {
          calls += 1;
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
      };
      return query;
    });
    expect(calls).toBe(1);
    expect(result.error).toEqual({ message: "boom" });
    expect(result.data).toEqual([]);
  });
});
