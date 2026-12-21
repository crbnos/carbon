// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import {
  discoverOneOffScripts,
  type LedgerDatabase,
  ONE_OFF_SCRIPT_DEFERRED,
  oneOffScriptEnv,
  oneOffScriptOutcome,
  selectPendingScripts,
  supavisorUrl
} from "./one-off-scripts";

function withFiles<T>(names: string[], fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "one-off-"));
  try {
    for (const name of names) writeFileSync(join(dir, name), "");
    return fn(`${dir}/`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("discovers kebab-case scripts in a stable order, with absolute paths", () => {
  withFiles(["b-second.ts", "a-first.ts", "README.md"], (dir) => {
    const scripts = discoverOneOffScripts(dir);
    assert.deepEqual(
      scripts.map((s) => s.name),
      ["a-first", "b-second"]
    );
    assert.ok(scripts.every((s) => s.path.startsWith("/")));
    assert.ok(scripts.every((s) => s.path.endsWith(".ts")));
  });
});

// The blocker this guard exists for: `scripts/lib/` colocates `*.test.ts` with
// its sources, so a dev following that convention here would otherwise ship a
// test file that runs against every production database.
test("refuses a colocated test file rather than running it", () => {
  withFiles(["migrate-thing.ts", "migrate-thing.test.ts"], (dir) => {
    assert.throws(
      () => discoverOneOffScripts(dir),
      /migrate-thing\.test\.ts/,
      "a .test.ts file must be refused, never discovered as a script"
    );
  });
});

test("refuses any other unrecognised file rather than silently skipping it", () => {
  for (const name of ["notes.txt", "helper.d.ts", "Thing.ts", "with_underscore.ts"]) {
    withFiles(["migrate-thing.ts", name], (dir) => {
      assert.throws(
        () => discoverOneOffScripts(dir),
        new RegExp(name.replace(/[.]/g, "\\.")),
        `${name} must be refused`
      );
    });
  }
});

test("a README-only folder yields no scripts", () => {
  withFiles(["README.md"], (dir) => {
    assert.deepEqual(discoverOneOffScripts(dir), []);
  });
});

/** The real ledger client, its one request answered with `answer`. */
function ledger(answer: () => Response) {
  const requests: string[] = [];
  const client = createClient<LedgerDatabase>("http://ledger.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, search } = new URL(String(input));
        requests.push(
          `${init?.method ?? "GET"} ${pathname}${decodeURIComponent(search)}`
        );
        return answer();
      }
    }
  });
  return { client, requests };
}

const SCRIPTS = [
  { name: "a", path: "/tmp/a.ts" },
  { name: "b", path: "/tmp/b.ts" }
];

for (const [ran, pending] of [
  [[], ["a", "b"]],
  [["a"], ["b"]],
  [["a", "b"], []]
]) {
  test(`with ${ran.length} of 2 scripts in the target's scriptRun ledger, selects the rest`, async () => {
    const { client, requests } = ledger(() =>
      Response.json(ran.map((name) => ({ name })))
    );
    assert.deepEqual(
      (await selectPendingScripts(client, SCRIPTS)).map((s) => s.name),
      pending
    );
    assert.deepEqual(requests, [
      "GET /rest/v1/scriptRun?select=name&name=in.(a,b)"
    ]);
  });
}

// An unreadable ledger means we cannot tell what has already run. Re-running
// blind is how a non-idempotent script corrupts a production database.
test("throws when the ledger cannot be read, rather than re-running everything", async () => {
  const { client } = ledger(() =>
    Response.json({ message: "no relation" }, { status: 400 })
  );
  await assert.rejects(
    () => selectPendingScripts(client, SCRIPTS),
    /no relation/
  );
});

test("does not query the ledger when there are no scripts", async () => {
  const { client, requests } = ledger(() => Response.json([]));
  assert.deepEqual(await selectPendingScripts(client, []), []);
  assert.deepEqual(requests, []);
});

test("reads a script's exit code as completed, deferred or failed", () => {
  assert.equal(oneOffScriptOutcome(0), "completed");
  assert.equal(oneOffScriptOutcome(ONE_OFF_SCRIPT_DEFERRED), "deferred");
  assert.equal(oneOffScriptOutcome(1), "failed");
  // Killed by a signal: no exit code.
  assert.equal(oneOffScriptOutcome(undefined), "failed");
});

test("passes a script the Postgres URL and not the database password", () => {
  const env = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_DB_PASSWORD: "secret"
  };
  assert.deepEqual(
    oneOffScriptEnv(env, {
      poolerUrl: "postgresql://pooler",
      connectionString: null
    }),
    {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_DB_URL: "postgresql://pooler"
    }
  );
  assert.equal(
    oneOffScriptEnv(env, {
      poolerUrl: null,
      connectionString: "postgresql://self-hosted"
    }).SUPABASE_DB_URL,
    "postgresql://self-hosted"
  );
  // Neither: no URL, and the script that needs one defers.
  assert.equal(
    oneOffScriptEnv(env, { poolerUrl: null, connectionString: "db.example" })
      .SUPABASE_DB_URL,
    undefined
  );
});

test("builds the IPv4 Supavisor URL of the primary database", () => {
  const pooler = {
    db_user: "postgres.abcdef",
    db_host: "aws-0-us-east-1.pooler.supabase.com",
    db_port: 6543,
    db_name: "postgres"
  };
  assert.equal(
    supavisorUrl(
      [
        { ...pooler, database_type: "READ_REPLICA", db_host: "replica" },
        { ...pooler, database_type: "PRIMARY" }
      ],
      "p@ss/word"
    ),
    "postgresql://postgres.abcdef:p%40ss%2Fword@aws-0-us-east-1.pooler.supabase.com:6543/postgres"
  );
  assert.equal(
    supavisorUrl([{ ...pooler, database_type: "READ_REPLICA" }], "x"),
    null
  );
});
