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
  layersToRemove,
  SNAPSHOT_INPUTS,
  snapshotChain,
  snapshotsToRemove
} from "./test-snapshot.js";

const images = {
  postgres: "postgres:1",
  gotrue: "gotrue:1",
  storage: "storage:1",
  realtime: "realtime:1"
};

const migration = (n: number) =>
  `packages/database/supabase/migrations/2026010100000${n}_m${n}.sql`;

/** A repository with five migrations and one of each other input. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), "crbn-snapshot-"));
  const files: Record<string, string> = {
    "packages/database/src/authz/manifest.ts": "export {};",
    "packages/database/src/authz/manifest.test.ts": "// test",
    "packages/database/src/event-system/attachments.ts": "export {};",
    "packages/database/src/access/levels.ts": "export {};",
    "packages/dev/docker/init.sql": "-- roles",
    "packages/dev/docker/shared-init.sql": "-- shared",
    "packages/dev/src/services/test-snapshot.ts": "// build"
  };
  for (const n of [1, 2, 3, 4, 5]) files[migration(n)] = `select ${n};`;
  for (const [path, content] of Object.entries(files))
    write(root, path, content);
  return root;
}

function write(root: string, path: string, content: string) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
}

const tags = (root: string, from = images) => {
  const chain = snapshotChain(root, from, 2);
  return {
    base: chain.base,
    layers: chain.layers.map((l) => l.tag),
    final: chain.final.tag
  };
};

describe("snapshotChain", () => {
  it("puts full buckets of migrations in layers and the rest in the final image", () => {
    const chain = snapshotChain(repository(), images, 2);
    const names = (files: string[]) =>
      files.map((file) => file.split("/").at(-1));
    expect(chain.layers.map((layer) => names(layer.migrations))).toEqual([
      ["20260101000001_m1.sql", "20260101000002_m2.sql"],
      ["20260101000003_m3.sql", "20260101000004_m4.sql"]
    ]);
    expect(names(chain.final.migrations)).toEqual(["20260101000005_m5.sql"]);
  });

  it("rebuilds only the final image for a new migration, and a layer once a bucket fills", () => {
    const root = repository();
    const five = tags(root);
    // The sixth fills the third bucket: a new layer on the two there were.
    write(root, migration(6), "select 6;");
    const six = tags(root);
    expect(six.base).toBe(five.base);
    expect(six.layers.slice(0, 2)).toEqual(five.layers);
    expect(six.layers).toHaveLength(3);
    write(root, migration(7), "select 7;");
    const seven = tags(root);
    expect(seven.layers).toEqual(six.layers);
    expect(seven.final).not.toBe(six.final);
  });

  it("rebuilds from the bucket of an edited migration on", () => {
    const root = repository();
    const before = tags(root);
    write(root, migration(3), "select 33;");
    const after = tags(root);
    expect(after.base).toBe(before.base);
    expect(after.layers[0]).toBe(before.layers[0]);
    expect(after.layers[1]).not.toBe(before.layers[1]);
    expect(after.final).not.toBe(before.final);
  });

  it("rebuilds only the final image for an authz change, and nothing for a test", () => {
    const root = repository();
    const before = tags(root);
    write(root, "packages/database/src/authz/manifest.test.ts", "// other");
    expect(tags(root)).toEqual(before);
    write(
      root,
      "packages/database/src/access/levels.ts",
      "export const a = 1;"
    );
    const after = tags(root);
    expect(after.layers).toEqual(before.layers);
    expect(after.final).not.toBe(before.final);
  });

  it("rebuilds everything for an image that builds the services' schemas", () => {
    const root = repository();
    const before = tags(root);
    const after = tags(root, { ...images, gotrue: "gotrue:2" });
    expect(after.base).not.toBe(before.base);
    expect(after.layers[0]).not.toBe(before.layers[0]);
    expect(after.final).not.toBe(before.final);
  });
});

describe("snapshotsToRemove", () => {
  it("keeps the newest three final images, the run's own among them", () => {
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

describe("layersToRemove", () => {
  it("keeps the run's chain and every layer beneath a kept final image", () => {
    const layers = [
      { tag: "base", id: "sha256:1" },
      { tag: "old", id: "sha256:2" },
      { tag: "kept", id: "sha256:3" },
      { tag: "mine", id: "sha256:4" }
    ];
    expect(
      layersToRemove(layers, new Set(["base", "mine"]), new Set(["sha256:3"]))
    ).toEqual(["old"]);
  });
});

describe("CI's cache of the snapshot images", () => {
  const root = resolve(import.meta.dirname, "../../../..");
  const workflows = join(root, ".github/workflows");
  const keys = readdirSync(workflows).flatMap((file) =>
    [
      ...readFileSync(join(workflows, file), "utf8").matchAll(
        /key: (crbn-test-db-\$\{\{ hashFiles\((.*?)\) \}\})/g
      )
    ].map((match) => ({ file, key: match[1], paths: match[2] }))
  );
  // A folder is hashed by every file under it but its unit tests. The
  // compose files hold the tags of the images the base layer is built from.
  const hashed = [
    ...SNAPSHOT_INPUTS.map((input) =>
      statSync(join(root, input)).isDirectory() ? `${input}/**` : input
    ),
    "!packages/database/src/**/*.test.ts",
    "packages/dev/docker/docker-compose.*.yml"
  ];

  it("is keyed by every input of the final image, in the one workflow that restores and saves it", () => {
    expect(new Set(keys.map(({ file }) => file))).toEqual(
      new Set(["integration-tests.yml"])
    );
    expect(new Set(keys.map(({ key }) => key)).size).toBe(1);
    for (const { file, paths } of keys) {
      const listed = [...(paths ?? "").matchAll(/'([^']+)'/g)].map(
        (match) => match[1]
      );
      expect(listed.toSorted(), file).toEqual(hashed.toSorted());
    }
  });
});
