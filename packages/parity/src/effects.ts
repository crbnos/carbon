// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ClientBase } from "pg";
import type { Effects } from "./types.ts";

type Row = Record<string, unknown>;
/** Rows by primary key, per table. */
export type Snapshot = Map<string, Map<string, Row>>;

/** `schema.table` as a quoted identifier: Carbon's tables are camelCase. */
export function quoteTable(table: string): string {
  const parts = table.includes(".") ? table.split(".", 2) : ["public", table];
  return parts.map((p) => `"${p.replace(/"/g, '""')}"`).join(".");
}

/** Primary key columns per table; a table without one is keyed by the whole row,
 *  so an update reads as a delete and an insert. */
export async function primaryKeys(
  db: ClientBase,
  tables: string[]
): Promise<Map<string, string[]>> {
  const keys = new Map<string, string[]>();
  for (const table of tables) {
    const { rows } = await db.query<{ attname: string }>(
      `SELECT a.attname FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = $1::regclass AND i.indisprimary
        ORDER BY array_position(i.indkey, a.attnum)`,
      [quoteTable(table)]
    );
    keys.set(
      table,
      rows.map((r) => r.attname)
    );
  }
  return keys;
}

const keyOf = (row: Row, columns: string[]) =>
  JSON.stringify(columns.length > 0 ? columns.map((c) => row[c]) : row);

/**
 * Whole tables: point this at the few a capability writes, not at the schema.
 * One REPEATABLE READ transaction, so the tables are read at one instant and a
 * job writing between two of them cannot show up as a difference.
 */
export async function snapshot(
  db: ClientBase,
  keys: Map<string, string[]>
): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    for (const [table, columns] of keys) {
      const { rows } = await db.query<{ row: Row }>(
        `SELECT to_jsonb(t) AS row FROM ${quoteTable(table)} t`
      );
      snap.set(
        table,
        new Map(rows.map(({ row }) => [keyOf(row, columns), row]))
      );
    }
  } finally {
    await db.query("COMMIT");
  }
  return snap;
}

export function changes(
  before: Snapshot,
  after: Snapshot,
  keys: Map<string, string[]>
): Effects {
  const effects: Effects = {};
  for (const [table, rowsAfter] of after) {
    const rowsBefore = before.get(table) ?? new Map<string, Row>();
    const columns = keys.get(table) ?? [];
    const t: Effects[string] = { inserted: [], deleted: [], updated: [] };
    for (const [key, row] of rowsAfter) {
      const old = rowsBefore.get(key);
      if (!old) {
        t.inserted.push(row);
        continue;
      }
      const changed: Record<string, [unknown, unknown]> = {};
      for (const col of new Set([...Object.keys(old), ...Object.keys(row)])) {
        if (JSON.stringify(old[col]) !== JSON.stringify(row[col]))
          changed[col] = [old[col], row[col]];
      }
      if (Object.keys(changed).length > 0) {
        t.updated.push({
          key: Object.fromEntries(columns.map((c) => [c, row[c]])),
          changes: changed
        });
      }
    }
    for (const [key, row] of rowsBefore)
      if (!rowsAfter.has(key)) t.deleted.push(row);
    if (t.inserted.length + t.deleted.length + t.updated.length > 0)
      effects[table] = t;
  }
  return effects;
}
