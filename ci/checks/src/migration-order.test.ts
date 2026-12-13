// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findOutOfOrder } from "./migration-order";

const main = ["20261101120000_a.sql", "20261105120000_b.sql"];

describe("findOutOfOrder", () => {
  it("passes a migration newer than every one of the base", () => {
    expect(findOutOfOrder(main, [...main, "20261106090000_c.sql"])).toEqual([]);
  });

  it("names the base's newest for one dated before it", () => {
    expect(findOutOfOrder(main, [...main, "20261103090000_c.sql"])).toEqual([
      {
        file: "20261103090000_c.sql",
        after: "20261105120000_b.sql",
        reason: "older"
      }
    ]);
  });

  it("finds it on a branch that is behind its base", () => {
    expect(
      findOutOfOrder(main, ["20261101120000_a.sql", "20261103090000_c.sql"])
    ).toMatchObject([{ file: "20261103090000_c.sql", reason: "older" }]);
  });

  it("finds a time another migration has, on the base or the branch", () => {
    expect(
      findOutOfOrder(main, [...main, "20261105120000_c.sql"])
    ).toMatchObject([{ after: "20261105120000_b.sql", reason: "same time" }]);
    expect(
      findOutOfOrder(main, [
        ...main,
        "20261106090000_c.sql",
        "20261106090000_d.sql"
      ])
    ).toHaveLength(2);
  });

  it("finds a renamed migration of the base: a deploy would apply it again", () => {
    expect(
      findOutOfOrder(main, ["20261101120000_renamed.sql", main[1]!])
    ).toMatchObject([{ file: "20261101120000_renamed.sql" }]);
  });

  it("leaves the base's own order alone, and files that are no migration", () => {
    expect(findOutOfOrder(main, [...main, "README.md"])).toEqual([]);
    expect(findOutOfOrder([], ["20261106090000_c.sql"])).toEqual([]);
  });
});
