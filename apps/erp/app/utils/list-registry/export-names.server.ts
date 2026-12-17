// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { chunkArray } from "@carbon/utils/arrays";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ListRowsContext } from "./index.server";

/**
 * Where the background CSV export reads the name for an id: a table (or view)
 * of the company and the column it shows. The browser export reads the same
 * names from its client stores.
 */
const NAME_SOURCES = {
  item: { table: "item", label: "readableIdWithRevision" },
  itemName: { table: "item", label: "name" },
  supplier: { table: "supplier", label: "name" },
  customer: { table: "customer", label: "name" },
  customerType: { table: "customerType", label: "name" },
  person: { table: "employees", label: "name" },
  itemPostingGroup: { table: "itemPostingGroup", label: "name" },
  workCenter: { table: "workCenter", label: "name" },
  shippingMethod: { table: "shippingMethod", label: "name" },
  paymentTerm: { table: "paymentTerm", label: "name" }
} as const;

export type NameSource = keyof typeof NAME_SOURCES;

/**
 * Column key → the names to write under it. `from` is the row field holding
 * the id or ids (an array joins as "a, b"); it defaults to the key.
 */
/** A name `exportNames` wrote under `key`, read from an `exportValues`
 *  function: the list's row type does not declare it. */
export function exportName(row: object, key: string): string | null {
  const value = (row as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export type ExportNames = Record<
  string,
  NameSource | { source: NameSource; from: string }
>;

/**
 * The id columns the browser export swaps for names on every table
 * (`idNameMaps` in `Download.tsx`). A list's own `exportNames` or
 * `exportValues` for the same key wins.
 */
export const DEFAULT_EXPORT_NAMES: ExportNames = {
  itemId: "itemName",
  supplierId: "supplier",
  employeeId: "person",
  customerId: "customer"
};

// Ids per `.in()`: 200 ids keep the request URL well under PostgREST's limit.
const IDS_PER_QUERY = 200;

const idsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (id): id is string => typeof id === "string" && id.length > 0
  );

async function readNames(
  client: SupabaseClient,
  companyId: string,
  source: NameSource,
  ids: string[]
): Promise<Map<string, string>> {
  const { table, label } = NAME_SOURCES[source];
  const names = new Map<string, string>();
  const pages = await Promise.all(
    chunkArray(ids, IDS_PER_QUERY).map((chunk) =>
      client
        .from(table)
        .select(`id, ${label}`)
        .eq("companyId", companyId)
        .in("id", chunk)
    )
  );
  for (const page of pages) {
    if (page.error) throw page.error;
    for (const row of page.data as Record<string, string | null>[]) {
      if (row.id && row[label]) names.set(row.id, row[label]);
    }
  }
  return names;
}

/** A column the export writes names under: `from` holds the id or ids. */
export type ExportNameColumn = {
  key: string;
  source: NameSource;
  from: string;
};

/**
 * One page's rows with a name written under each `exportNames` key (and each
 * default id column the rows hold). An id with no name keeps the id, as the
 * browser export does. A failed lookup throws: a blank column would read as
 * "none".
 */
export async function withExportNames(
  rows: Record<string, unknown>[],
  exportNames: ExportNames | undefined,
  skip: ReadonlySet<string>,
  { client, companyId }: ListRowsContext,
  requested?: readonly string[]
): Promise<Record<string, unknown>[]> {
  const first = rows[0];
  if (!first) return rows;
  const columns = exportNameColumns(first, exportNames, skip, requested);
  if (columns.length === 0) return rows;

  const idsBySource = new Map<NameSource, Set<string>>();
  for (const { source, from } of columns) {
    const ids = idsBySource.get(source) ?? new Set<string>();
    for (const row of rows) for (const id of idsOf(row[from])) ids.add(id);
    idsBySource.set(source, ids);
  }
  // The lookup takes a table name as a value, which the typed client cannot
  // check; every table here has `id`, `companyId` and its label column.
  const untyped = client as unknown as SupabaseClient;
  const namesBySource = new Map(
    await Promise.all(
      [...idsBySource].map(
        async ([source, ids]) =>
          [
            source,
            await readNames(untyped, companyId, source, [...ids])
          ] as const
      )
    )
  );
  return writeExportNames(rows, columns, namesBySource);
}

/**
 * The columns a page's names go under: the list's `exportNames`, and each
 * default id column the rows hold (and the file asks for, when it names its
 * columns), less the ones `skip` computes.
 */
export function exportNameColumns(
  first: Record<string, unknown>,
  exportNames: ExportNames | undefined,
  skip: ReadonlySet<string>,
  requested?: readonly string[]
): ExportNameColumn[] {
  const requestedKeys = requested ? new Set(requested) : null;
  return Object.entries({
    ...Object.fromEntries(
      Object.entries(DEFAULT_EXPORT_NAMES).filter(
        ([key]) => key in first && (!requestedKeys || requestedKeys.has(key))
      )
    ),
    ...exportNames
  })
    .filter(([key]) => !skip.has(key))
    .map(([key, spec]) =>
      typeof spec === "string"
        ? { key, source: spec, from: key }
        : { key, ...spec }
    );
}

/**
 * The rows with each column's ids swapped for their names: an array joins as
 * "a, b", and an id with no name, or a value that holds no id, stays.
 */
export function writeExportNames(
  rows: Record<string, unknown>[],
  columns: ExportNameColumn[],
  namesBySource: ReadonlyMap<NameSource, ReadonlyMap<string, string>>
): Record<string, unknown>[] {
  return rows.map((row) => {
    const out = { ...row };
    for (const { key, source, from } of columns) {
      const value = row[from];
      if (value === null || value === undefined) {
        out[key] = null;
        continue;
      }
      const ids = idsOf(value);
      if (ids.length === 0 && !Array.isArray(value)) {
        out[key] = value;
        continue;
      }
      const names = namesBySource.get(source) ?? new Map<string, string>();
      const named = ids.map((id) => names.get(id) ?? id);
      out[key] = Array.isArray(value) ? named.join(", ") : named[0];
    }
    return out;
  });
}
