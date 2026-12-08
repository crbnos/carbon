// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { now } from "@internationalized/date";
import { expressionBuilder, type Kysely, sql } from "kysely";
import type { KyselifyTable } from "kysely-supabase";
import type { KyselyDatabase } from "./client.ts";
import type { Database as SupabaseDatabase } from "./types.ts";

/**
 * Which bucket holds each of `names`, from storage's own table: the first of
 * `buckets` that has the object. One indexed query, where probing each bucket
 * over the storage API was an HTTP call per bucket per name. A name in none of
 * the buckets is absent from the map.
 */
export async function findStorageObjectBuckets(
  db: Kysely<KyselyDatabase>,
  { names, buckets }: { names: string[]; buckets: string[] }
): Promise<Map<string, string>> {
  if (names.length === 0 || buckets.length === 0) return new Map();
  const { rows } = await sql<{ name: string; bucket_id: string }>`
    SELECT DISTINCT ON (name) name, bucket_id
    FROM storage.objects
    WHERE bucket_id = ANY(${buckets}::text[])
      AND name = ANY(${names}::text[])
    ORDER BY name, array_position(${buckets}::text[], bucket_id)
  `.execute(db);
  return new Map(rows.map((row) => [row.name, row.bucket_id]));
}

/**
 * The files directly inside each of `folders` in `bucket`, with their sizes, in
 * one query: what a storage `list` per folder returns, without a call per
 * folder. Storage's `.emptyFolderPlaceholder` objects are left out. `size` is
 * null when the object's metadata has none.
 */
export async function listStorageObjects(
  db: Kysely<KyselyDatabase>,
  { bucket, folders }: { bucket: string; folders: string[] }
): Promise<
  { folder: string; name: string; path: string; size: number | null }[]
> {
  if (folders.length === 0) return [];
  const { rows } = await sql<{
    folder: string;
    path: string;
    size: string | null;
  }>`
    SELECT
      regexp_replace(name, '/[^/]*$', '') AS folder,
      name AS path,
      metadata->>'size' AS size
    FROM storage.objects
    WHERE bucket_id = ${bucket}
      AND name LIKE ANY(${folders.map((folder) => `${folder}/%`)}::text[])
      AND regexp_replace(name, '/[^/]*$', '') = ANY(${folders}::text[])
      AND name NOT LIKE '%/.emptyFolderPlaceholder'
    ORDER BY name
  `.execute(db);
  return rows.map((row) => ({
    folder: row.folder,
    name: row.path.slice(row.folder.length + 1),
    path: row.path,
    size: row.size === null ? null : Number(row.size)
  }));
}

/** Supabase's `storage.objects`, which `KyselyDatabase` leaves out. */
type StorageObjects = KyselifyTable<
  SupabaseDatabase["storage"]["Tables"]["objects"]
>;

/** `db`, typed to read `storage.objects` beside the public tables. */
function withStorageObjects(db: Kysely<KyselyDatabase>) {
  return db as unknown as Kysely<
    KyselyDatabase & { "storage.objects": StorageObjects }
  >;
}

/**
 * The content type storage holds for each of `names` in `bucket`. A name
 * storage does not hold is absent from the map; null means the object has no
 * recorded type. What a server trusts about an upload a client only names.
 */
export async function findStoredContentTypes(
  db: Kysely<KyselyDatabase>,
  { bucket, names }: { bucket: string; names: string[] }
): Promise<Map<string, string | null>> {
  if (names.length === 0) return new Map();
  const rows = await withStorageObjects(db)
    .selectFrom("storage.objects")
    .select(["name", "metadata"])
    .where("bucket_id", "=", bucket)
    .where("name", "in", names)
    .execute();
  return new Map(
    rows.flatMap((row) =>
      row.name === null ? [] : [[row.name, storedMimetype(row.metadata)]]
    )
  );
}

/**
 * The content type and size storage holds for each of `names` in `bucket`: a
 * name storage does not hold is absent from the map. Read from storage's own
 * table, never from the request that names the upload.
 */
export async function findStoredObjects(
  db: Kysely<KyselyDatabase>,
  { bucket, names }: { bucket: string; names: string[] }
): Promise<Map<string, { contentType: string | null; size: number | null }>> {
  if (names.length === 0) return new Map();
  const rows = await withStorageObjects(db)
    .selectFrom("storage.objects")
    .select(["name", "metadata"])
    .where("bucket_id", "=", bucket)
    .where("name", "in", names)
    .execute();
  return new Map(
    rows.flatMap((row) =>
      row.name === null
        ? []
        : [
            [
              row.name,
              {
                contentType: storedMimetype(row.metadata),
                size: storedSize(row.metadata)
              }
            ]
          ]
    )
  );
}

function storedSize(metadata: unknown): number | null {
  if (metadata === null || typeof metadata !== "object") return null;
  const size = Number((metadata as { size?: unknown }).size);
  return Number.isFinite(size) ? size : null;
}

function storedMimetype(metadata: unknown): string | null {
  if (metadata === null || typeof metadata !== "object") return null;
  const type = (metadata as { mimetype?: unknown }).mimetype;
  return typeof type === "string" ? type : null;
}

/**
 * Objects in an Inspection step's upload folder
 * (`{companyId}/job/{operationId}/{stepId}/…`) that no step file or result
 * file names: a photo
 * that was retaken or removed, whose record was undone, or that was uploaded
 * and never recorded. `minAgeHours` leaves a photo an operator is still about
 * to record. Reading current state makes the cleanup safe to run again.
 *
 * Only a folder whose step still exists as an Inspection step is looked at,
 * and a path a record's `value` still names is kept: a step that was a File
 * step keeps its file.
 */
export async function findUnusedInspectionPhotos(
  db: Kysely<KyselyDatabase>,
  { minAgeHours, limit }: { minAgeHours: number; limit: number }
): Promise<{ bucket: string; name: string }[]> {
  const cutoff = now("UTC").subtract({ hours: minAgeHours }).toAbsoluteString();
  // One `/` segment of the object's name, counted from 1.
  const segment = (n: number) => {
    const eb = expressionBuilder<{ o: StorageObjects }, "o">();
    return eb.fn<string>("split_part", ["o.name", eb.val("/"), eb.val(n)]);
  };

  const rows = await withStorageObjects(db)
    .selectFrom("storage.objects as o")
    .innerJoin("jobOperationStep as s", (join) =>
      join
        .on("s.id", "=", segment(4))
        .onRef("s.companyId", "=", "o.bucket_id")
        .on("s.type", "=", "Inspection")
    )
    .select(["o.bucket_id as bucket", "o.name"])
    .where(segment(1), "=", (eb) => eb.ref("o.bucket_id"))
    .where(segment(2), "=", "job")
    .where(segment(3), "=", (eb) => eb.ref("s.operationId"))
    .where("o.created_at", "<", cutoff)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("jobOperationStepRecordFile as f")
            .select("f.id")
            .whereRef("f.companyId", "=", "o.bucket_id")
            .whereRef("f.path", "=", "o.name")
        )
      )
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("jobOperationStepResultFile as rf")
            .select("rf.id")
            .whereRef("rf.companyId", "=", "o.bucket_id")
            .whereRef("rf.path", "=", "o.name")
        )
      )
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("jobOperationStepRecord as r")
            .select("r.id")
            .whereRef("r.jobOperationStepId", "=", "s.id")
            .whereRef("r.value", "=", "o.name")
        )
      )
    )
    .limit(limit)
    .execute();
  return rows.flatMap((row) =>
    row.bucket === null || row.name === null
      ? []
      : [{ bucket: row.bucket, name: row.name }]
  );
}
