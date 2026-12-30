// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { resolveJobSort } from "./jobSort.server";

const resolve = (search: string, cookie?: string) =>
  resolveJobSort(
    new Request(`https://mes.test/x/jobs${search}`, {
      headers: cookie ? { cookie } : {}
    })
  );

describe("resolveJobSort", () => {
  it("defaults to newest and saves nothing", () => {
    expect(resolve("")).toEqual({ sort: "newest", cookie: null });
  });

  it("takes the URL over the saved pick, and saves it", () => {
    const { sort, cookie } = resolve("?sort=due", "mes-jobs-sort=oldest");
    expect(sort).toBe("due");
    expect(cookie).toContain("mes-jobs-sort=due");
  });

  it("falls back to the saved pick", () => {
    expect(resolve("", "mes-jobs-sort=oldest")).toEqual({
      sort: "oldest",
      cookie: null
    });
  });

  it("ignores unknown values", () => {
    expect(resolve("?sort=jobId", "mes-jobs-sort=bogus")).toEqual({
      sort: "newest",
      cookie: null
    });
  });
});
