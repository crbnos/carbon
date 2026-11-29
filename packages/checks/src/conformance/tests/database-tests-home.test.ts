// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { databaseTestsHome } from "./database-tests-home";

const lines = (file: string, contents: string) =>
  databaseTestsHome.scan(file, contents).map((v) => v.line);

describe("databaseTestsHome", () => {
  // packages/ee/src/pegging/peg-writer.write.test.ts as it was when CI first
  // ran the database tests, and it was not one of them.
  it("flags the gate of a database test CI left behind (89ef32a3fc^)", () => {
    expect(
      lines(
        "packages/ee/src/pegging/peg-writer.write.test.ts",
        `const hasLocalDatabase = (() => {
  const url = process.env.SUPABASE_DB_URL;
  if (!url) return false;
})();
it.skipIf(!hasLocalDatabase)("writes the pegs", async () => {});`
      )
    ).toEqual([1, 2, 5]);
  });

  it.each([
    'const url = process.env["SUPABASE_DB_URL"];',
    "describe.skipIf(!process.env.SUPABASE_DB_URL)('x', () => {});",
    'import { hasLocalDatabase } from "../test/database/fixtures/local-database";'
  ])("flags %s", (source) => {
    expect(lines("packages/planning/src/run-order.test.ts", source)).toEqual([
      1
    ]);
  });

  it("accepts the database tests themselves", () => {
    expect(
      lines(
        "apps/erp/test/database/mes/work-unit.test.ts",
        "const client = hasLocalDatabase ? localServiceRoleClient() : null;"
      )
    ).toEqual([]);
  });

  it("accepts a test about the variable, which sets it and reads none", () => {
    expect(
      lines(
        "packages/dev/src/env.test.ts",
        `writeFileSync(file, "SUPABASE_DB_URL=postgresql://x");
vi.stubEnv("SUPABASE_DB_URL", "postgresql://y");`
      )
    ).toEqual([]);
  });
});
