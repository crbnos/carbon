// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { migrate, standaloneServices } from "./migrate.js";

describe("migrate", () => {
  it("refuses to dump the service schemas outside CI", async () => {
    await expect(migrate({ dumpSchemas: true })).rejects.toThrow(
      /only with CI set/
    );
  });
});

describe("standaloneServices", () => {
  it("boots every crbn-shared service outside CI, as before", () => {
    expect(standaloneServices("shared", false).shared).toEqual([]);
  });

  it("boots only Postgres and Storage of crbn-shared in CI", () => {
    expect(standaloneServices("shared", true).shared).toEqual([
      "postgres",
      "storage"
    ]);
  });
});
