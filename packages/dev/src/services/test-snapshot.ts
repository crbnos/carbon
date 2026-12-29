// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The test database of `crbn test`, built once and started by every suite: a
// chain of images, each committed from a container started on the one before.
//
//   crbn-test-db-layer:<base>   Postgres, its roles, the services' own schemas
//   crbn-test-db-layer:<tag>    + one full bucket of migrations, per bucket
//   crbn-test-db:<final>        + the migrations after them, authz, the test
//                               user and ANALYZE
//
// Each tag hashes its parent's tag and its own inputs, so a change rebuilds
// from the first image it reaches: a new migration only the final image, an
// edit to a landed one its bucket and the rest. Migrations only append (the
// migration-order check), so full buckets stay as they are.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { execa } from "execa";
import { join, relative } from "pathe";
import type { StartedTestContainer } from "testcontainers";
import type { DbTarget } from "../stack.js";
import {
  applyMigrations,
  syncAuthz,
  waitForServiceSchemas
} from "./migrations.js";
import { waitForServiceMigrations, withAdmin } from "./service-schemas.js";

/** The repository of the final images on this machine. */
export const SNAPSHOT_REPO = "crbn-test-db";

/** The repository of the images the final ones start from. */
export const LAYER_REPO = "crbn-test-db-layer";

/** The browser tests' user. Each worker signs up a plus alias of it, and
 *  another instance's run signs in as it. */
export const TEST_USER_EMAIL = "test@carbon.ms";

/** Migrations per layer. A rebuild after a new migration applies fewer than
 *  this many; a cold build pays one container start and commit per bucket. */
export const BUCKET_SIZE = 400;

const MIGRATIONS = "packages/database/supabase/migrations";

/** What the base image is made from besides its images. This file is one: it
 *  holds the build's steps. */
const BASE_INPUTS = [
  "packages/dev/docker/init.sql",
  "packages/dev/docker/shared-init.sql",
  "packages/dev/src/services/test-snapshot.ts"
];

/** What authz sync reads, built into the final image. */
const FINAL_INPUTS = [
  "packages/database/src/authz",
  "packages/database/src/event-system",
  "packages/database/src/access"
];

/** Every input of the final image, from the repository root. CI's cache key
 *  hashes the same paths (`test-snapshot.test.ts` holds the workflows to it). */
export const SNAPSHOT_INPUTS = [MIGRATIONS, ...FINAL_INPUTS, ...BASE_INPUTS];

/** A unit test reaches no database. */
const isTest = (file: string) => /\.test\.tsx?$/.test(file);

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return isTest(path) ? [] : [path];
  return readdirSync(path, { withFileTypes: true })
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => filesUnder(join(path, entry.name)));
}

/** The images whose own migrations build the base's schemas. */
export type SnapshotImages = {
  postgres: string;
  gotrue: string;
  storage: string;
  realtime: string;
};

export type SnapshotChain = {
  base: string;
  /** One per full bucket of migrations, oldest first. */
  layers: { tag: string; migrations: string[] }[];
  /** The migrations after the full buckets, authz, the test user, ANALYZE. */
  final: { tag: string; migrations: string[] };
};

/** The chain of images for this checkout. Migration paths are absolute. */
export function snapshotChain(
  root: string,
  images: SnapshotImages,
  bucketSize = BUCKET_SIZE
): SnapshotChain {
  const tag = (parent: string, files: string[], extra: string[] = []) => {
    const hash = createHash("sha256").update(parent).update("\0");
    for (const value of extra) hash.update(value).update("\0");
    for (const file of files) {
      hash.update(relative(root, file)).update("\0");
      hash.update(readFileSync(file)).update("\0");
    }
    return hash.digest("hex").slice(0, 16);
  };
  const inputs = (paths: string[]) =>
    paths.flatMap((path) => filesUnder(join(root, path)));
  const base = tag(
    "base",
    inputs(BASE_INPUTS),
    Object.values(images).toSorted()
  );
  const migrations = filesUnder(join(root, MIGRATIONS)).filter((file) =>
    file.endsWith(".sql")
  );
  const full = Math.floor(migrations.length / bucketSize);
  const layers: SnapshotChain["layers"] = [];
  let parent = base;
  for (let bucket = 0; bucket < full; bucket++) {
    const files = migrations.slice(
      bucket * bucketSize,
      (bucket + 1) * bucketSize
    );
    parent = tag(parent, files);
    layers.push({ tag: parent, migrations: files });
  }
  const rest = migrations.slice(full * bucketSize);
  return {
    base,
    layers,
    final: {
      tag: tag(parent, [...rest, ...inputs(FINAL_INPUTS)]),
      migrations: rest
    }
  };
}

/** The final images to remove: all but the `keep` newest, and never the
 *  run's own. `tags` is Docker's list, newest first. */
export function snapshotsToRemove(
  tags: readonly string[],
  current: string,
  keep = 3
): string[] {
  const others = tags.filter((tag) => tag !== current);
  return others.slice(Math.max(0, keep - 1));
}

/** The layer images to remove: those neither in the run's chain nor beneath
 *  a kept final image. `layers` is Docker's list of tag and image id. */
export function layersToRemove(
  layers: readonly { tag: string; id: string }[],
  chain: ReadonlySet<string>,
  beneathKept: ReadonlySet<string>
): string[] {
  return layers
    .filter(({ tag, id }) => !chain.has(tag) && !beneathKept.has(id))
    .map(({ tag }) => tag);
}

/** What a build needs of the run's stack: its containers, on its network and
 *  its database port, so the services find Postgres as they will in the run. */
export type SnapshotBuild = {
  root: string;
  db: DbTarget;
  /** Starts Postgres from `image`; a `fresh` one runs the init scripts. */
  startPostgres(image: string, fresh: boolean): Promise<StartedTestContainer>;
  /** Starts the run's compose service `name`; GoTrue's API is mapped. */
  startService(
    name: "gotrue" | "storage" | "realtime"
  ): Promise<StartedTestContainer>;
  /** Leaves `container` out of the stack's own teardown: the build removed it. */
  release(container: StartedTestContainer): void;
  serviceKey: string;
  log: (message: string) => void;
};

const image = (repo: string, tag: string) => `${repo}:${tag}`;

async function hasImage(name: string) {
  const { exitCode } = await execa("docker", ["image", "inspect", name], {
    reject: false
  });
  return exitCode === 0;
}

const seconds = (start: number) =>
  `${((performance.now() - start) / 1000).toFixed(1)} s`;

/**
 * The final image of `chain`, built from the newest image of it this machine
 * has. With `CARBON_TEST_SNAPSHOT_TAR` set (CI), a build also writes the
 * whole chain there, compressed, for the next run to load.
 */
export async function ensureSnapshot(
  chain: SnapshotChain,
  images: SnapshotImages,
  build: SnapshotBuild
): Promise<string> {
  const final = image(SNAPSHOT_REPO, chain.final.tag);
  if (await hasImage(final)) return final;
  const start = performance.now();
  const steps = [
    image(LAYER_REPO, chain.base),
    ...chain.layers.map((layer) => image(LAYER_REPO, layer.tag))
  ];
  let have = steps.length - 1;
  while (have >= 0 && !(await hasImage(steps[have] ?? ""))) have--;
  const from = have < 0 ? "nothing" : (steps[have] ?? "");
  build.log(`building the snapshot image ${final} from ${from}`);

  if (have < 0) {
    await buildBase(build, images.postgres, steps[0] ?? "");
    have = 0;
  }
  for (let next = have + 1; next < steps.length; next++) {
    const applied = chain.layers
      .slice(0, next)
      .flatMap((layer) => layer.migrations);
    await buildLayer(build, steps[next - 1] ?? "", steps[next] ?? "", applied);
  }
  await buildFinal(build, steps.at(-1) ?? "", final);
  await prune(chain);

  const tar = process.env.CARBON_TEST_SNAPSHOT_TAR;
  if (tar) await saveChain(tar, [...steps, final]);
  build.log(`built the snapshot image in ${seconds(start)}`);
  return final;
}

/** Stops `container` cleanly, so its data is whole, and commits it. */
async function commit(
  build: SnapshotBuild,
  container: StartedTestContainer,
  name: string
) {
  await container.stop({ remove: false, timeout: 60_000 });
  build.release(container);
  const [repo = "", tag = ""] = name.split(":");
  await container.commit({ repo, tag, deleteOnExit: false });
  await execa("docker", ["rm", "-f", container.getId()], { reject: false });
}

/** Postgres and the schemas GoTrue, Storage and Realtime build with their own
 *  migrations, as on any stack. Carbon's migrations write into them. */
async function buildBase(
  build: SnapshotBuild,
  postgresImage: string,
  name: string
) {
  const start = performance.now();
  const postgres = await build.startPostgres(postgresImage, true);
  const services = await Promise.all(
    (["gotrue", "storage", "realtime"] as const).map(build.startService)
  );
  await waitForServiceSchemas(build.db);
  await waitForServiceMigrations(build.db);
  for (const service of services) {
    await service.stop({ timeout: 0 });
    build.release(service);
  }
  await commit(build, postgres, name);
  build.log(`  the services' schemas in ${seconds(start)}`);
}

/** One full bucket of migrations on `from`. The Supabase CLI reads a folder
 *  with the buckets up to this one: it refuses a database with migrations its
 *  folder lacks, and applies the ones the database lacks. */
async function buildLayer(
  build: SnapshotBuild,
  from: string,
  name: string,
  migrations: string[]
) {
  const start = performance.now();
  const postgres = await build.startPostgres(from, false);
  const workdir = mkdtempSync(join(tmpdir(), "crbn-snapshot-"));
  try {
    const folder = join(workdir, "supabase/migrations");
    mkdirSync(folder, { recursive: true });
    // packages/database's config names files beside it (email templates);
    // applying migrations to a URL reads none of it.
    writeFileSync(
      join(workdir, "supabase/config.toml"),
      'project_id = "crbn-test-snapshot"\n'
    );
    for (const file of migrations) {
      copyFileSync(file, join(folder, file.split("/").at(-1) ?? ""));
    }
    await applyMigrations(build.root, build.db, { cwd: workdir });
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
  await commit(build, postgres, name);
  build.log(`  migrations to ${migrations.length} in ${seconds(start)}`);
}

/** The migrations after the full buckets, the authz policies, the test user
 *  and the planner's statistics. */
async function buildFinal(build: SnapshotBuild, from: string, name: string) {
  const start = performance.now();
  const postgres = await build.startPostgres(from, false);
  await applyMigrations(build.root, build.db);
  await syncAuthz(build.root, build.db);
  const auth = await build.startService("gotrue");
  const gotrueUrl = `http://127.0.0.1:${auth.getMappedPort(9999)}`;
  await waitUntilOk(`${gotrueUrl}/health`);
  const created = await fetch(`${gotrueUrl}/admin/users`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${build.serviceKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      email: TEST_USER_EMAIL,
      password: "password",
      email_confirm: true,
      app_metadata: {
        role: "employee",
        provider: "email",
        providers: ["email"]
      }
    })
  });
  if (!created.ok) {
    throw new Error(
      `GoTrue did not add the test user: ${created.status} ${await created.text()}`
    );
  }
  await auth.stop({ timeout: 0 });
  build.release(auth);
  await withAdmin(build.db, (c) => c.query("ANALYZE"));
  await commit(build, postgres, name);
  build.log(
    `  the last migrations, authz and the test user in ${seconds(start)}`
  );
}

/** Keeps the 3 newest final images and the layers beneath them. */
async function prune(chain: SnapshotChain) {
  const docker = async (...args: string[]) =>
    (await execa("docker", args, { reject: false })).stdout ?? "";
  const finals = (await docker("images", SNAPSHOT_REPO, "--format", "{{.Tag}}"))
    .split("\n")
    .filter(Boolean);
  const removed = snapshotsToRemove(finals, chain.final.tag);
  for (const tag of removed) {
    await docker("image", "rm", image(SNAPSHOT_REPO, tag));
  }
  // A committed image names the one it was committed from. Docker's
  // containerd store and a loaded image name none: their old layers go.
  const beneathKept = new Set<string>();
  for (const tag of finals.filter((tag) => !removed.includes(tag))) {
    let parent = await docker(
      "image",
      "inspect",
      "--format",
      "{{.Parent}}",
      image(SNAPSHOT_REPO, tag)
    );
    while (parent.trim()) {
      beneathKept.add(parent.trim());
      parent = await docker(
        "image",
        "inspect",
        "--format",
        "{{.Parent}}",
        parent.trim()
      );
    }
  }
  const layers = (
    await docker(
      "images",
      LAYER_REPO,
      "--no-trunc",
      "--format",
      "{{.Tag}} {{.ID}}"
    )
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [tag = "", id = ""] = line.split(" ");
      return { tag, id };
    });
  const inChain = new Set([
    chain.base,
    ...chain.layers.map((layer) => layer.tag)
  ]);
  for (const tag of layersToRemove(layers, inChain, beneathKept)) {
    await docker("image", "rm", image(LAYER_REPO, tag));
  }
}

/** The chain's images in one zstd-compressed tar: `docker save` keeps a layer
 *  they share once. It gets its name only once whole: CI caches the file it
 *  finds there. */
async function saveChain(tar: string, names: string[]) {
  if (existsSync(tar)) rmSync(tar);
  await execa(
    "bash",
    [
      "-o",
      "pipefail",
      "-c",
      'out="$1"; shift; docker save "$@" | zstd -T0 -3 -q -f -o "$out.part" && mv "$out.part" "$out"',
      "save",
      tar,
      ...names
    ],
    { stdio: "inherit" }
  );
}

async function waitUntilOk(url: string, timeoutMs = 60_000) {
  const end = performance.now() + timeoutMs;
  while (performance.now() < end) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(2000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${url} did not answer within ${timeoutMs} ms`);
}
