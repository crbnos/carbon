// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A method's revision counter and its history rows. Every writer of method
// rows (the ERP's commit engine, a sync in a package) records its write here,
// in its own transaction, so an editor holding an older revision gets a
// conflict instead of overwriting rows it never saw.

import { type Kysely, sql } from "kysely";
import { type KyselyDatabase, withTransaction } from "./client";
import type { Database } from "./types";

export type MethodRevisionRootType = "make" | "quote" | "job";
type MethodRoot = { type: MethodRevisionRootType; id: string };

export type MethodRevisionSource =
  Database["public"]["Enums"]["methodRevisionSource"];

/** The table that holds each root type's revision counter. */
const ROOT_TABLE = {
  make: "makeMethod",
  quote: "quoteMakeMethod",
  job: "jobMakeMethod"
} as const;

/** The root column of `methodRevision` and `methodDraft` for each root type. */
export const METHOD_REVISION_COLUMN = {
  make: "makeMethodId",
  quote: "quoteMakeMethodId",
  job: "jobMakeMethodId"
} as const;

/** The tree root that holds a level's revision counter, or null. */
export async function getRevisionRootId(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string
): Promise<string | null> {
  if (root.type === "make") return root.id;
  const t = { root: ROOT_TABLE[root.type] };
  const tree = root.type === "job" ? "jobId" : "quoteLineId";
  const { rows } = await sql<{ id: string }>`
    SELECT r.id FROM ${sql.table(t.root)} m
    JOIN ${sql.table(t.root)} r ON r.${sql.ref(tree)} = m.${sql.ref(tree)}
      AND r."parentMaterialId" IS NULL AND r."companyId" = m."companyId"
    WHERE m.id = ${root.id} AND m."companyId" = ${companyId}`.execute(db);
  return rows[0]?.id ?? null;
}

export async function insertMethodRevision(
  tx: Kysely<KyselyDatabase>,
  row: {
    type: MethodRevisionRootType;
    revisionRootId: string;
    revision: number;
    baseRevision: number;
    source: MethodRevisionSource;
    message: string;
    changes: unknown[];
    idempotencyKey: string;
    userId: string;
    companyId: string;
    upgrade?: {
      fromSnapshotId: string;
      toSnapshotId: string;
      exceptions: string[];
    };
    /** A revision an approver merged from a change request. */
    approval?: { changeRequestId: string; approvedBy: string };
    /** How far the commit moves the method; a bulk write (copy, sync, import) has none. */
    changeSize?: Database["public"]["Enums"]["methodChangeSize"] | null;
  }
) {
  await tx
    .insertInto("methodRevision")
    .values({
      companyId: row.companyId,
      [METHOD_REVISION_COLUMN[row.type]]: row.revisionRootId,
      revision: row.revision,
      baseRevision: row.baseRevision,
      source: row.source,
      message: row.message,
      changes: JSON.stringify(row.changes),
      idempotencyKey: row.idempotencyKey,
      createdBy: row.userId,
      fromSnapshotId: row.upgrade?.fromSnapshotId ?? null,
      toSnapshotId: row.upgrade?.toSnapshotId ?? null,
      exceptions: row.upgrade ? JSON.stringify(row.upgrade.exceptions) : null,
      changeRequestId: row.approval?.changeRequestId ?? null,
      approvedBy: row.approval?.approvedBy ?? null,
      changeSize: row.changeSize ?? null
    })
    .execute();
}

/**
 * Record a bulk write (a copy, a sync, an import) as one commit, in the
 * writer's transaction. It moves `revision` with no base check, so an editor
 * holding the old revision gets a conflict; it takes the root lock first,
 * as every writer of method rows does. A writer that also locks the parent
 * (the item, quote or job) locks it before calling this, the order
 * `commitMethodChange` takes, so the two never wait on each other in a cycle.
 * Returns the new revision.
 */
export async function stampMethodRevision(
  db: Kysely<KyselyDatabase>,
  input: {
    root: MethodRoot;
    source: MethodRevisionSource;
    message: string;
    summary: Record<string, unknown>;
    userId: string;
    companyId: string;
    idempotencyKey?: string;
  }
): Promise<number | null> {
  return withTransaction(db, async (tx) => {
    const revisionRootId = await getRevisionRootId(
      tx,
      input.root,
      input.companyId
    );
    if (!revisionRootId) return null;
    const { rows } = await sql<{ revision: number }>`
      UPDATE ${sql.table(ROOT_TABLE[input.root.type])} SET revision = revision + 1
      WHERE id = ${revisionRootId} AND "companyId" = ${input.companyId}
      RETURNING revision`.execute(tx);
    const revision = rows[0]!.revision;
    await insertMethodRevision(tx, {
      type: input.root.type,
      revisionRootId,
      revision,
      baseRevision: revision - 1,
      source: input.source,
      message: input.message,
      changes: [
        {
          ...input.summary,
          ...(input.root.id !== revisionRootId && { methodId: input.root.id })
        }
      ],
      idempotencyKey:
        input.idempotencyKey ?? `${input.source}:${revisionRootId}:${revision}`,
      userId: input.userId,
      companyId: input.companyId
    });
    return revision;
  });
}

/**
 * Record one bulk write that changed many item methods (a sourcing cascade, a
 * repointed reference) as one commit on each. Locks the methods in id order,
 * so two such writes never deadlock, then stamps them in one statement each.
 */
export async function stampMakeMethods(
  db: Kysely<KyselyDatabase>,
  makeMethodIds: string[],
  input: {
    source: MethodRevisionSource;
    message: string;
    summary: Record<string, unknown>;
    userId: string;
    companyId: string;
  }
): Promise<void> {
  const ids = [...new Set(makeMethodIds)].sort();
  if (ids.length === 0) return;
  await withTransaction(db, async (tx) => {
    await tx
      .selectFrom("makeMethod")
      .select("id")
      .where("id", "in", ids)
      .where("companyId", "=", input.companyId)
      .orderBy("id")
      .forUpdate()
      .execute();
    const stamped = await tx
      .updateTable("makeMethod")
      .set({ revision: sql`revision + 1` })
      .where("id", "in", ids)
      .where("companyId", "=", input.companyId)
      .returning(["id", "revision"])
      .execute();
    if (stamped.length === 0) return;
    await tx
      .insertInto("methodRevision")
      .values(
        stamped.map(({ id, revision }) => ({
          companyId: input.companyId,
          [METHOD_REVISION_COLUMN.make]: id,
          revision,
          baseRevision: revision - 1,
          source: input.source,
          message: input.message,
          changes: JSON.stringify([input.summary]),
          idempotencyKey: `${input.source}:${id}:${revision}`,
          createdBy: input.userId
        }))
      )
      .execute();
  });
}
