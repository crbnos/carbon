// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it } from "vitest";
import { cachedPerId } from "./master-data-provider.ts";

describe("cachedPerId", () => {
  const key = (id: string) => `windows:${id}`;

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    unhandled.length = 0;
  });

  it("loads only the ids not cached, in one call, and caches each", async () => {
    const cache = new Map<string, Promise<unknown>>([
      [key("a"), Promise.resolve([1])]
    ]);
    const asked: string[][] = [];
    const load = async (missing: string[]) => {
      asked.push(missing);
      return new Map(missing.map((id) => [id, [2]]));
    };

    const first = await cachedPerId(cache, ["a", "b", "c"], key, load);
    const again = await cachedPerId(cache, ["b", "c"], key, load);

    expect(asked).toEqual([["b", "c"]]);
    expect(first).toEqual(
      new Map([
        ["a", [1]],
        ["b", [2]],
        ["c", [2]]
      ])
    );
    expect(again).toEqual(
      new Map([
        ["b", [2]],
        ["c", [2]]
      ])
    );
  });

  it("rejects once when the load fails for several uncached ids, leaving no rejection unobserved", async () => {
    process.on("unhandledRejection", onUnhandled);

    await expect(
      cachedPerId(new Map(), ["id-1", "id-2"], key, async () => {
        throw new Error("connection lost");
      })
    ).rejects.toThrow("connection lost");
    // Node reports an unobserved rejection once the microtask queue drains.
    await new Promise((resolve) => setImmediate(resolve));

    expect(unhandled).toEqual([]);
  });
});
