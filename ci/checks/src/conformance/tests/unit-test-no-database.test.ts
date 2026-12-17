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

  it.each([
    [
      'import { DummyDriver, Kysely, PostgresAdapter } from "kysely";\nconst db = new Kysely({\n  dialect: { createDriver: () => new DummyDriver() }\n});',
      "new Kysely({"
    ],
    [
      "const db = new Kysely({\n  dialect: { createDriver: () => recordingDriver }\n});",
      "new Kysely({"
    ],
    [
      'import { createClient } from "@supabase/supabase-js";\nconst client = createClient("http://items.test", "key", {\n  global: { fetch: async () => Response.json([]) }\n});',
      'createClient("http://items.test", "key", {'
    ],
    [
      'import { getCarbonServiceRole } from "@carbon/auth/client.server";\nbeforeEach(() => vi.stubGlobal("fetch", fakeFetch));\nconst db = getCarbonServiceRole();',
      "getCarbonServiceRole()"
    ],
    [
      "const client = {\n  from(table: string) {\n    return builder;\n  }\n};",
      "from(table: string) {"
    ],
    [
      "const client = { storage: { from: (bucket: string) => bucketFake } };",
      "from: (bucket: string) => bucketFake"
    ],
    [
      "const client = { rpc: async () => ({ data: 1, error: null }) };",
      "rpc: async () => ({ data: 1, error: null })"
    ],
    [
      "const db = { selectFrom: (table: string) => query(table) };",
      "selectFrom: (table: string) => query(table)"
    ],
    [
      "const client = { from: vi.fn(() => builder) };",
      "from: vi.fn(() => builder)"
    ],
    ["const db = { selectFrom: select };", "selectFrom: select"],
    [
      "const client = { from } as unknown as SupabaseClient<Database>;",
      "{ from } as unknown as SupabaseClient<Database>"
    ],
    [
      'import type pg from "pg";\nconst db = getPostgresClient({} as pg.Pool, FailingDriver);',
      "{} as pg.Pool"
    ],
    [
      'import type { Driver } from "kysely";\nclass FailingDriver implements Driver {}',
      "class FailingDriver implements Driver {}"
    ],
    [
      'import { DummyDriver } from "kysely";\nclass FailingDriver extends DummyDriver {}',
      "class FailingDriver extends DummyDriver {}"
    ],
    [
      'if (url.pathname !== "/rest/v1/apiKey") return json({}, 404);',
      'url.pathname !== "/rest/v1/apiKey"'
    ],
    [
      'if (!request.url.endsWith("/rest/v1/rpc/get_claims")) throw miss;',
      'request.url.endsWith("/rest/v1/rpc/get_claims")'
    ],
    [
      "switch (url.pathname) {\n  case `/rest/v1/${table}`:\n    return rows;\n}",
      "case `/rest/v1/${table}`:"
    ],
    [
      "class FakeDatabase {\n  insertInto(table: string) {\n    return this;\n  }\n}",
      "insertInto(table: string) {"
    ]
  ])("flags a faked database client: %s", (source, snippet) => {
    expect(snippets(source)).toEqual([snippet]);
  });

  it("accepts a PostgREST URL that is data, not a route", () => {
    expect(
      snippets(`expect(spanName("GET", "/rest/v1/item?select=*")).toBe("GET /rest/v1/item");
await headersWithin(20, answering, "http://supabase.test/rest/v1/item");`)
    ).toEqual([]);
  });

  it("accepts a `from` that is data, not a client", () => {
    expect(
      snippets(`const range = { from: "2026-01-01", to: "2026-02-01" };
const link = { from: start, rpc: "v1" };
const dates = Array.from(rows);`)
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

  it("accepts env-shaped objects that name a database URL", () => {
    expect(
      snippets(`const report = validateEnv({ ...base, SUPABASE_DB_URL: base.DATABASE_URL });
expect(env.SUPABASE_DB_URL).toBe("postgresql://postgres@127.0.0.1/postgres");`)
    ).toEqual([]);
  });
});
