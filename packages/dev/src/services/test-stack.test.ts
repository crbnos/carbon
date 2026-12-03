// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { describe, expect, it } from "vitest";
import {
  appEnv,
  snapshotKey,
  snapshotsToRemove,
  suiteEnv
} from "./test-stack.js";

const jwt = { secret: "s", anonKey: "a", serviceKey: "k" };
const stack = {
  dbPort: 5001,
  apiPort: 5002,
  redisPort: 5003,
  inngestPort: 5004
};
const images = {
  postgres: "postgres:1",
  gotrue: "gotrue:1",
  storage: "storage:1",
  realtime: "realtime:1"
};

/** A repository with one of each file the snapshot image is made from. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), "crbn-test-"));
  const files = {
    "packages/database/supabase/migrations/20260101000000_a.sql": "select 1;",
    "packages/database/src/authz/manifest.ts": "export {};",
    "packages/dev/docker/init.sql": "-- roles",
    "packages/dev/src/services/test-stack.ts": "// stack"
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("snapshotKey", () => {
  it("changes when a migration changes, and only then", () => {
    const root = repository();
    const before = snapshotKey(root, images);
    expect(snapshotKey(root, images)).toBe(before);

    writeFileSync(
      join(root, "packages/database/supabase/migrations/20260101000000_a.sql"),
      "select 2;"
    );
    expect(snapshotKey(root, images)).not.toBe(before);
  });

  it("changes with an image that builds the schemas", () => {
    const root = repository();
    const before = snapshotKey(root, images);
    expect(snapshotKey(root, { ...images, gotrue: "gotrue:2" })).not.toBe(
      before
    );
  });
});

describe("suiteEnv", () => {
  it("names the run's database as postgres, and empties the pooler", () => {
    const env = suiteEnv(stack, jwt);
    expect(env.SUPABASE_DB_URL).toBe(
      "postgresql://postgres:postgres@127.0.0.1:5001/postgres"
    );
    expect(env).toMatchObject({
      DATABASE_URL: env.SUPABASE_DB_URL,
      SUPABASE_DB_POOLER_URL: "",
      PORT_DB: "5001",
      SUPABASE_URL: "http://127.0.0.1:5002",
      PORT_API: "5002",
      SUPABASE_ANON_KEY: "a",
      SUPABASE_SERVICE_ROLE_KEY: "k",
      SUPABASE_JWT_SECRET: "s",
      REDIS_URL: "redis://127.0.0.1:5003",
      PGSSLMODE: "disable",
      // A script it runs reads no env file of the checkout.
      CARBON_TEST_STACK: "1"
    });
  });
});

describe("appEnv", () => {
  it("gives the apps the run's addresses, all on this machine", () => {
    const env = appEnv(stack, jwt, { erp: 6001, mes: 6002 });
    expect(env).toMatchObject({
      ERP_URL: "http://127.0.0.1:6001",
      MES_URL: "http://127.0.0.1:6002",
      DOMAIN: "",
      CARBON_TEST_SIGN_IN: "1",
      DEV_BYPASS_EMAIL: "test@carbon.ms",
      SMTP_HOST: "",
      RESEND_API_KEY: "",
      INNGEST_DEV: "1",
      INNGEST_BASE_URL: "http://127.0.0.1:5004",
      INNGEST_SERVE_HOST: "http://127.0.0.1:6001"
    });
    for (const name of ["ERP_URL", "MES_URL", "SUPABASE_URL"]) {
      expect(new URL(env[name] ?? "").hostname).toBe("127.0.0.1");
    }
    expect(env.SESSION_SECRET).toHaveLength(64);
  });
});

describe("snapshotsToRemove", () => {
  it("keeps the 3 newest, the run's own among them", () => {
    expect(snapshotsToRemove(["e", "d", "c", "b", "a"], "c")).toEqual([
      "b",
      "a"
    ]);
    expect(snapshotsToRemove(["e", "d", "c", "b", "a"], "z")).toEqual([
      "c",
      "b",
      "a"
    ]);
    expect(snapshotsToRemove(["a"], "a")).toEqual([]);
  });
});
