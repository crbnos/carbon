// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Kysely, sql } from "kysely";
import type { KyselyDatabase } from "./client.ts";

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
  const { rows } = await sql<{ name: string; type: string | null }>`
    SELECT name, metadata->>'mimetype' AS type
    FROM storage.objects
    WHERE bucket_id = ${bucket}
      AND name = ANY(${names}::text[])
  `.execute(db);
  return new Map(rows.map((row) => [row.name, row.type]));
}

/**
 * Objects in an Inspection step's upload folder
 * (`{companyId}/job/{operationId}/{stepId}/…`) that no step file names: a photo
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
  const { rows } = await sql<{ bucket: string; name: string }>`
    SELECT o.bucket_id AS bucket, o.name
    FROM storage.objects o
    JOIN "jobOperationStep" s
      ON s."id" = split_part(o.name, '/', 4)
     AND s."companyId" = o.bucket_id
     AND s."type" = 'Inspection'
    WHERE split_part(o.name, '/', 1) = o.bucket_id
      AND split_part(o.name, '/', 2) = 'job'
      AND split_part(o.name, '/', 3) = s."operationId"
      AND o.created_at < now() - make_interval(hours => ${minAgeHours})
      AND NOT EXISTS (
        SELECT 1 FROM "jobOperationStepRecordFile" f
        WHERE f."companyId" = o.bucket_id AND f."path" = o.name
      )
      AND NOT EXISTS (
        SELECT 1 FROM "jobOperationStepRecord" r
        WHERE r."jobOperationStepId" = s."id" AND r."value" = o.name
      )
    LIMIT ${limit}
  `.execute(db);
  return rows;
}
