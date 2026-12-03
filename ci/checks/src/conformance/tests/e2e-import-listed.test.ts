// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { e2eImportListed, loadedPackages } from "./e2e-import-listed";

describe("e2eImportListed", () => {
  const find = (contents: string) =>
    e2eImportListed
      .find({
        tests: [{ file: "tests/e2e/records/part.ts", contents }],
        listed: ["@carbon/testing", "@carbon/utils"]
      })
      .map(({ line, snippet }) => `${line} ${snippet}`);

  it("accepts a listed package, a type-only import and a file of the suite", () => {
    expect(
      find(
        [
          'import { defineRecord } from "@carbon/testing/helpers";',
          'import type { Part } from "~/modules/items";',
          'import { type A, type B } from "@carbon/auth";',
          'import { join } from "node:path";',
          'export { test } from "./test";'
        ].join("\n")
      )
    ).toEqual([]);
  });

  it("e2e-import-listed flags a loaded package the suite's package does not list", () => {
    expect(
      find(
        [
          'import { formatDate } from "@carbon/utils/date";',
          'import {\n  partValidator,\n  type Part\n} from "~/modules/items";',
          'import { faker } from "@faker-js/faker";'
        ].join("\n")
      )
    ).toEqual(["2 ~", "6 @faker-js/faker"]);
  });

  it("names a package by its scope and name", () => {
    expect(
      loadedPackages('import x from "@a/b/c";\nimport y from "d/e";')
    ).toEqual([
      { name: "@a/b", line: 1 },
      { name: "d", line: 2 }
    ]);
  });
});
