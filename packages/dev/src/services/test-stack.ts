// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The test stack of `crbn test`: its own containers, started from a snapshot
// image of the migrated database, on ports of its own. Nothing here reads a
// checkout's env files or a dev stack.

import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "pathe";
import type { JwtCreds } from "../worktree.js";

/** The repository of the snapshot images on this machine. */
export const SNAPSHOT_REPO = "crbn-test-db";

/** The user the browser tests sign in as. It has no company until the
 *  onboarding setup test makes one. */
export const TEST_USER_EMAIL = "test@carbon.ms";

/** What the snapshot image is made from, from the repository root. A change to
 *  any of them makes a new snapshot image. This file is one: it holds the
 *  Postgres command and the test user. */
const SNAPSHOT_INPUTS = [
  "packages/database/supabase/migrations",
  "packages/database/src/authz",
  "packages/dev/docker/service-schemas.sql",
  "packages/dev/docker/init.sql",
  "packages/dev/src/services/test-stack.ts"
];

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => filesUnder(join(path, entry.name)));
}

/** The tag of the snapshot image for this checkout: a hash of every file the
 *  snapshot image is made from, and of the images of Postgres and GoTrue. */
export function snapshotKey(
  root: string,
  images: { postgres: string; gotrue: string }
): string {
  const hash = createHash("sha256");
  for (const input of SNAPSHOT_INPUTS) {
    for (const file of filesUnder(join(root, input))) {
      hash.update(relative(root, file));
      hash.update("\0");
      hash.update(readFileSync(file));
      hash.update("\0");
    }
  }
  hash.update(images.postgres);
  hash.update("\0");
  hash.update(images.gotrue);
  return hash.digest("hex").slice(0, 16);
}

/** Where a run's containers answer on this machine. */
export type StackAddresses = {
  dbPort: number;
  apiPort: number;
  redisPort: number;
  /** The run's Inngest; absent when the run started none. */
  inngestPort?: number;
};

const localhost = (port: number) => `http://127.0.0.1:${port}`;

const dbUrl = (port: number, role = "postgres") =>
  `postgresql://${role}:postgres@127.0.0.1:${port}/postgres`;

/** What a test suite reads of the run: the database, the API and the keys.
 *  The empty pooler URL keeps a checkout's `.env.local` from sending the
 *  database client to a dev stack's PgBouncer. */
export function suiteEnv(
  stack: StackAddresses,
  jwt: JwtCreds
): Record<string, string> {
  const db = dbUrl(stack.dbPort);
  return {
    SUPABASE_DB_URL: db,
    DATABASE_URL: db,
    SUPABASE_DB_POOLER_URL: "",
    PORT_DB: String(stack.dbPort),
    SUPABASE_URL: localhost(stack.apiPort),
    PORT_API: String(stack.apiPort),
    SUPABASE_ANON_KEY: jwt.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: jwt.serviceKey,
    SUPABASE_JWT_SECRET: jwt.secret,
    REDIS_URL: `redis://127.0.0.1:${stack.redisPort}`,
    // The Supabase CLI asks for TLS whatever the URL says.
    PGSSLMODE: "disable"
  };
}

/** What the built ERP and MES read: the suite's settings and the apps' own.
 *  The apps get this and nothing else, so no dev stack's value reaches them.
 *  Every address is this machine's: the test sign-in requires it
 *  (`allowsBypassSignIn`). */
export function appEnv(
  stack: StackAddresses,
  jwt: JwtCreds,
  ports: { erp: number; mes: number }
): Record<string, string> {
  const erpUrl = localhost(ports.erp);
  return {
    ...suiteEnv(stack, jwt),
    NODE_ENV: "production",
    ERP_URL: erpUrl,
    MES_URL: localhost(ports.mes),
    // No cookie domain: the session cookie is this host's alone.
    DOMAIN: "",
    BOT_PROTECTION: "none",
    // No mail leaves a run.
    RESEND_API_KEY: "",
    SMTP_HOST: "",
    ASSEMBLER_SERVICE_URL: "",
    DEV_BYPASS_EMAIL: TEST_USER_EMAIL,
    CARBON_TEST_SIGN_IN: "1",
    SESSION_SECRET: randomBytes(32).toString("hex"),
    CARBON_EDITION: "enterprise",
    // The dev server needs no keys.
    INNGEST_DEV: "1",
    ...(stack.inngestPort
      ? { INNGEST_BASE_URL: localhost(stack.inngestPort) }
      : {}),
    INNGEST_SERVE_HOST: erpUrl
  };
}

/** The snapshot images to remove: all but the `keep` newest, and never the
 *  run's own. `tags` is Docker's list, newest first. */
export function snapshotsToRemove(
  tags: readonly string[],
  current: string,
  keep = 3
): string[] {
  const others = tags.filter((tag) => tag !== current);
  return others.slice(Math.max(0, keep - 1));
}
