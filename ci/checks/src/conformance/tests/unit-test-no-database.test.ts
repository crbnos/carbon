// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { unitTestNoDatabase } from "./unit-test-no-database";

const FILE = "packages/ee/src/pegging/peg-writer.test.ts";
const snippets = (contents: string) =>
  unitTestNoDatabase.scan(FILE, contents).map((v) => v.snippet);

describe("unitTestNoDatabase", () => {
  it("unit-test-no-database flags a unit test that connects to Supabase", () => {
    expect(
      unitTestNoDatabase.scan(
        FILE,
        `import { createClient } from "@supabase/supabase-js";
import { it } from "vitest";

const client = createClient(url, key);
it("writes the pegs", async () => {});`
      )
    ).toEqual([
      {
        file: FILE,
        line: 4,
        snippet: "createClient(url, key)",
        message: expect.stringContaining("tests/integration")
      }
    ]);
  });

  it.each([
    [
      'import { getCarbonServiceRole } from "@carbon/auth/client.server";\nconst db = getCarbonServiceRole();',
      "getCarbonServiceRole()"
    ],
    [
      'import { Pool } from "pg";\nconst pool = new Pool({ connectionString });',
      "new Pool({ connectionString })"
    ],
    [
      'import pg from "pg";\nconst client = new pg.Client();',
      "new pg.Client()"
    ],
    [
      'import { Kysely, PostgresDialect } from "kysely";\nconst db = new Kysely({\n  dialect: new PostgresDialect({ pool })\n});',
      "new Kysely({"
    ],
    ["const url = process.env.DATABASE_URL;", "process.env.DATABASE_URL"],
    [
      'const url = process.env["SUPABASE_DB_URL"];',
      'process.env["SUPABASE_DB_URL"]'
    ],
    ['const url = getEnv("SUPABASE_DB_URL");', 'getEnv("SUPABASE_DB_URL")']
  ])("flags %s", (source, snippet) => {
    expect(snippets(source)).toEqual([snippet]);
  });

  it("accepts a Kysely that only compiles queries, and an in-memory fake", () => {
    expect(
      snippets(`import { DummyDriver, Kysely, PostgresAdapter } from "kysely";
const db = new Kysely({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver()
  }
});
const rows = new Map();
const client = { from: () => ({ select: async () => [...rows.values()] }) };`)
    ).toEqual([]);
  });

  it("accepts a createClient or Pool that is not a database client", () => {
    expect(
      snippets(`import { createClient } from "@liveblocks/client";
import { Pool } from "./pool";
// const db = createClient(process.env.DATABASE_URL);
const room = createClient({ publicApiKey });
const workers = new Pool(4);`)
    ).toEqual([]);
  });

  it("accepts a Supabase client whose network the test fakes", () => {
    expect(
      snippets(`import { createClient } from "@supabase/supabase-js";
const client = createClient("http://items.test", "key", {
  global: { fetch: async () => Response.json([]) }
});`)
    ).toEqual([]);
    expect(
      snippets(`import { getCarbonServiceRole } from "@carbon/auth/client.server";
beforeEach(() => vi.stubGlobal("fetch", fakeFetch));
const db = getCarbonServiceRole();`)
    ).toEqual([]);
  });

  it("accepts a Kysely on a driver of the test's own, and env-shaped objects", () => {
    expect(
      snippets(`import { Kysely, PostgresAdapter } from "kysely";
const db = new Kysely({
  dialect: { createAdapter: () => new PostgresAdapter(), createDriver: () => new FailingDriver() }
});
const report = validateEnv({ ...base, SUPABASE_DB_URL: base.DATABASE_URL });
expect(env.SUPABASE_DB_URL).toBe("postgresql://postgres@127.0.0.1/postgres");`)
    ).toEqual([]);
  });
});
