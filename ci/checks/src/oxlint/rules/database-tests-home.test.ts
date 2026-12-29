// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { databaseTestsHome } from "./database-tests-home";

describe("database-tests-home", () => {
  // packages/ee/src/pegging/peg-writer.write.test.ts as it was when CI first
  // ran the database tests, and it was not one of them.
  it("flags the gate of a database test CI left behind (89ef32a3fc^)", () => {
    expect(
      findings(
        databaseTestsHome,
        `const hasLocalDatabase = (() => {
  const url = process.env.SUPABASE_DB_URL;
  if (!url) return false;
})();
it.skipIf(!hasLocalDatabase)("writes the pegs", async () => {});`
      ).map(({ line }) => line)
    ).toEqual([1, 2, 5]);
  });

  it.each([
    'const url = process.env["SUPABASE_DB_URL"];',
    "describe.skipIf(!process.env.SUPABASE_DB_URL)('x', () => {});",
    'import { hasLocalDatabase } from "../helpers/database";'
  ])("flags %s", (code) => {
    expect(snippets(databaseTestsHome, code)).toHaveLength(1);
  });

  it("accepts a test about the variable, which sets it and reads none", () => {
    expect(
      snippets(
        databaseTestsHome,
        `writeFileSync(file, "SUPABASE_DB_URL=postgresql://x");
vi.stubEnv("SUPABASE_DB_URL", "postgresql://y");`
      )
    ).toEqual([]);
  });
});
