// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { randomUUID } from "node:crypto";
import {
  findStorageObjectBuckets,
  listStorageObjects
} from "@carbon/database/storage-objects";
import { expect, test } from "@tests/helpers/test";
import type { Client } from "pg";
import { describe } from "vitest";

/** Two empty buckets, `a` and `b`, and a writer of objects into them. */
async function bucketsIn(client: Client) {
  const run = randomUUID().slice(0, 8);
  const [a, b] = [`t-${run}-a`, `t-${run}-b`];
  await client.query(
    "INSERT INTO storage.buckets (id, name) VALUES ($1, $1), ($2, $2)",
    [a, b]
  );
  const object = (bucket: string, name: string, size?: number) =>
    client.query(
      "INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ($1, $2, $3)",
      [bucket, name, size === undefined ? null : { size }]
    );
  return { a, b, object };
}

describe("findStorageObjectBuckets", () => {
  test("prefers the first bucket that holds the object", async ({
    transaction: { db, client }
  }) => {
    const { a: company, b: staging, object } = await bucketsIn(client);
    await object(company, `${company}/models/a.step`);
    await object(staging, `${company}/models/a.step`);
    await object(staging, `${company}/models/b.step`);

    const found = await findStorageObjectBuckets(db, {
      names: [
        `${company}/models/a.step`,
        `${company}/models/b.step`,
        `${company}/models/missing.step`
      ],
      buckets: [company, staging]
    });

    expect(Object.fromEntries(found)).toEqual({
      [`${company}/models/a.step`]: company,
      [`${company}/models/b.step`]: staging
    });
  });

  test("never answers with a bucket it was not asked about", async ({
    transaction: { db, client }
  }) => {
    const { a: company, b: staging, object } = await bucketsIn(client);
    await object(staging, `${company}/models/a.step`);

    const found = await findStorageObjectBuckets(db, {
      names: [`${company}/models/a.step`],
      buckets: [company]
    });

    expect(found.size).toBe(0);
  });
});

describe("listStorageObjects", () => {
  test("lists only the files directly inside each folder", async ({
    transaction: { db, client }
  }) => {
    const { a: bucket, b: other, object } = await bucketsIn(client);
    const folder = `${bucket}/parts/item_1`;
    await object(bucket, `${folder}/drawing.pdf`, 1200);
    await object(bucket, `${folder}/sub/nested.pdf`, 10);
    await object(bucket, `${folder}/.emptyFolderPlaceholder`, 0);
    // `_` is a LIKE wildcard: item_10 and itemX1 must not match item_1.
    await object(bucket, `${bucket}/parts/item_10/other.pdf`, 10);
    await object(bucket, `${bucket}/parts/itemX1/other.pdf`, 10);
    await object(other, `${folder}/elsewhere.pdf`, 10);

    expect(await listStorageObjects(db, { bucket, folders: [folder] })).toEqual(
      [
        {
          folder,
          name: "drawing.pdf",
          path: `${folder}/drawing.pdf`,
          size: 1200
        }
      ]
    );
  });

  test("reports an unknown size as null, not 0", async ({
    transaction: { db, client }
  }) => {
    const { a: bucket, object } = await bucketsIn(client);
    const folder = `${bucket}/parts/item_1`;
    await object(bucket, `${folder}/model.step`);

    const [file] = await listStorageObjects(db, {
      bucket,
      folders: [folder]
    });
    expect(file?.size).toBeNull();
  });
});
