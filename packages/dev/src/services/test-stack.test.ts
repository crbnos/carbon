// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "pathe";
import { describe, expect, it } from "vitest";
import {
  appEnv,
  isPortTaken,
  SNAPSHOT_INPUTS,
  snapshotKey,
  snapshotsToRemove,
  stackProject,
  suiteEnv
} from "./test-stack.js";

describe("isPortTaken", () => {
  it("knows Docker's answer for a host port another process holds, and nothing else", () => {
    const taken = new Error(
      "(HTTP code 500) server error - failed to set up container networking: driver failed programming external connectivity on endpoint crbn-test-e2e-73462-inngest (afc5): failed to bind host port 0.0.0.0:53486/tcp: address already in use"
    );
    expect(isPortTaken(taken)).toBe(true);
    expect(
      isPortTaken(
        new Error("Bind for 0.0.0.0:5432 failed: port is already allocated")
      )
    ).toBe(true);
    expect(isPortTaken(new Error("GoTrue did not add the test user"))).toBe(
      false
    );
  });
});

describe("stackProject", () => {
  it("names a run's containers by its suite and process, apart from another run's", () => {
    expect(stackProject("e2e", 26273)).toBe("crbn-test-e2e-26273");
    expect(stackProject("integration", 57982)).toBe(
      "crbn-test-integration-57982"
    );
  });
});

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

describe("CI's cache of the snapshot image", () => {
  const root = resolve(import.meta.dirname, "../../../..");
  const workflows = join(root, ".github/workflows");
  const keys = readdirSync(workflows).flatMap((file) =>
    [
      ...readFileSync(join(workflows, file), "utf8").matchAll(
        /key: (crbn-test-db-\$\{\{ hashFiles\((.*?)\) \}\})/g
      )
    ].map((match) => ({ file, key: match[1], paths: match[2] }))
  );
  // A folder is hashed by every file under it. The compose files hold the
  // tags of the images snapshotKey takes.
  const hashed = [
    ...SNAPSHOT_INPUTS.map((input) =>
      statSync(join(root, input)).isDirectory() ? `${input}/**` : input
    ),
    "packages/dev/docker/docker-compose.*.yml"
  ];

  it("is keyed by what snapshotKey hashes, in every workflow that restores or saves it", () => {
    expect(new Set(keys.map(({ file }) => file))).toEqual(
      new Set([
        "browser-tests.yml",
        "integration-tests.yml",
        "test-snapshot.yml"
      ])
    );
    for (const { file, paths } of keys) {
      const listed = [...(paths ?? "").matchAll(/'([^']+)'/g)].map(
        (match) => match[1]
      );
      expect(listed.toSorted(), file).toEqual(hashed.toSorted());
    }
    expect(new Set(keys.map(({ key }) => key)).size).toBe(1);
  });

  it("is saved when a push to main changes one of those paths", () => {
    const saved = readFileSync(join(workflows, "test-snapshot.yml"), "utf8");
    for (const path of hashed) expect(saved).toContain(`- "${path}"`);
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
      // Inngest runs in a container: 127.0.0.1 there is its own.
      INNGEST_SERVE_HOST: "http://host.docker.internal:6001"
    });
    for (const name of ["ERP_URL", "MES_URL", "SUPABASE_URL"]) {
      expect(new URL(env[name] ?? "").hostname).toBe("127.0.0.1");
    }
    expect(env.SESSION_SECRET).toHaveLength(64);
  });

  it("sends the apps' mail to the run's own mailbox server", () => {
    const env = appEnv({ ...stack, smtpPort: 5005, mailPort: 5006 }, jwt, {
      erp: 6001,
      mes: 6002
    });
    expect(env).toMatchObject({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: "5005",
      RESEND_API_KEY: ""
    });
  });

  it("lets every worker of a machine sign in, though they share its IP", () => {
    // At the default of 10 sign-ins per IP in 5 minutes, eight workers signing
    // up together were refused.
    const limit = Number(
      appEnv(stack, jwt, { erp: 6001, mes: 6002 }).RATE_LIMIT
    );
    expect(limit).toBeGreaterThanOrEqual(1000);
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
