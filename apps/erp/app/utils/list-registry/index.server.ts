// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Gate } from "@carbon/auth/auth.server";
import type { Database } from "@carbon/database";
import {
  type DatabaseClient,
  type DatabaseError,
  database,
  type Result
} from "@carbon/database/postgrest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Cursor, Paging } from "~/utils/cursor";
import { toPage } from "~/utils/cursor";
import type { Filter, Sort } from "~/utils/query";
import { getGenericQueryFilters } from "~/utils/query";
import { accountingLists } from "./accounting.server";
import { documentsLists } from "./documents.server";
import {
  DEFAULT_EXPORT_NAMES,
  type ExportNames,
  withExportNames
} from "./export-names.server";
import { type ListExportValues, withExportValues } from "./export-values";
import { inventoryLists } from "./inventory.server";
import { invoicingLists } from "./invoicing.server";
import { itemsLists } from "./items.server";
import { peopleLists } from "./people.server";
import { productionLists } from "./production.server";
import { projectsLists } from "./projects.server";
import { purchasingLists } from "./purchasing.server";
import { qualityLists } from "./quality.server";
import { resourcesLists } from "./resources.server";
import { salesLists } from "./sales.server";
import { settingsLists } from "./settings.server";
import { usersLists } from "./users.server";
import { workflowsLists } from "./workflows.server";

/**
 * The server's list of paged ERP lists. One entry holds the query a list's
 * loader runs, so the loader and the background jobs (export, bulk action)
 * read the same rows with the same filters, sorts and permission.
 *
 * Each module keeps its entries in its own file (`sales.server.ts`, …), so
 * module batches can add entries without touching the same file.
 */

/**
 * Which page to read: `limit` rows after `cursor` (null: the first page).
 * `exactCount` is the Table's count request (`?count=exact`): an exact count
 * and no rows to show.
 */
export type ListPaging = {
  limit: number;
  cursor: Cursor | null;
  exactCount?: boolean;
};

export type ListQueryResult<TRow> = {
  data: TRow[] | null;
  error: unknown;
  count?: number | null;
};

/**
 * What a list's `query` gets, parsed once by `fetchListPage`: the URL search,
 * the page, and the user's sorts and filters (`getGenericQueryFilters`).
 */
export type ListQueryContext = ListPaging & {
  /** The URL search: `search` and the list's own params (`status`, …). */
  params: URLSearchParams;
  sorts: Sort[];
  filters: Filter[];
  /**
   * Who reads the list: the signed-in person, or the job's requester. A view
   * of the reader's own rows needs it, and returns an error when it is absent.
   */
  userId?: string;
  /**
   * The company's group, when the caller already has it (a loader's
   * `authorize`). A group-scoped list reads it with
   * `resolveCompanyGroupId`, which looks it up only when it is absent.
   */
  companyGroupId?: string;
  /** See `GenericQueryFilters.forScreen`: a page `loadListPage` reads. */
  forScreen?: boolean;
};

export type ListRowsContext = {
  client: SupabaseClient<Database>;
  companyId: string;
  /** Who reads the rows: the signed-in person, or the export's requester. */
  userId: string;
};

export type ListDefinition<
  TRow extends Record<string, unknown> = Record<string, unknown>,
  TOut extends Record<string, unknown> = TRow
> = Paging & {
  /** The list's key, for example "sales-orders". */
  key: string;
  /**
   * The loader's gate (`authorize`), without `bypassRls`: the page the list
   * is on, `{ "sales.salesOrders": "View" }`.
   */
  gate: Gate;
  query: (
    client: SupabaseClient<Database>,
    companyId: string,
    context: ListQueryContext
  ) => PromiseLike<ListQueryResult<TRow>>;
  /**
   * Adds the per-row values the list's view does not have (a lookup in
   * another table) to the rows of one page. `loadListPage` runs it on every
   * page and the background CSV export on every part, so the table and the
   * file show the same values. A failed lookup throws: a blank column would
   * read as "none".
   */
  rows?(rows: TRow[], context: ListRowsContext): Promise<TOut[]>;
  /**
   * The columns whose cell is a name the table reads from a client store
   * (suppliers, people, item groups), by column key. Only the background
   * CSV export looks them up, so screen pages pay nothing. `itemId`,
   * `supplierId`, `employeeId` and `customerId` resolve without an entry.
   */
  exportNames?: ExportNames;
  /**
   * Adds a value only the file needs to one page's rows, after `rows`, that
   * is not a name (`exportNames`). Only the background export runs it.
   */
  exportRows?(rows: TOut[], context: ListRowsContext): Promise<TOut[]>;
  /**
   * The export values (`meta.exportValue`) of the columns that show a value
   * computed from the row, by column key. The background export runs no
   * column code, so it writes these under their keys.
   */
  exportValues?: ListExportValues<TOut>;
};

export type ListPage<TRow> = {
  rows: TRow[];
  /** The number of matching rows. Only the first page counts (0 later). */
  count: number;
  /** Set when `count` is exact: the page was the Table's count request. */
  exactCount?: true;
  nextCursor: string | null;
  error: unknown;
};

export const LIST_REGISTRY: Record<string, ListDefinition> = {
  ...accountingLists,
  ...documentsLists,
  ...inventoryLists,
  ...invoicingLists,
  ...itemsLists,
  ...peopleLists,
  ...productionLists,
  ...projectsLists,
  ...purchasingLists,
  ...qualityLists,
  ...resourcesLists,
  ...salesLists,
  ...settingsLists,
  ...usersLists,
  ...workflowsLists
};

export function getListDefinition(key: string): ListDefinition | undefined {
  return Object.hasOwn(LIST_REGISTRY, key) ? LIST_REGISTRY[key] : undefined;
}

/**
 * Runs a list's query for one page and cuts it with `toPage`. Without
 * `paging`, the page is the one the URL asks for: 100 rows after `?after=`,
 * or the exact count for `?count=exact`.
 * `options.userId` is who reads the list, for a view of their own rows.
 * `options.companyGroupId` saves a group lookup for group-scoped lists.
 */
export async function fetchListPage<
  TRow extends Record<string, unknown>,
  TOut extends Record<string, unknown> = TRow
>(
  definition: ListDefinition<TRow, TOut>,
  client: SupabaseClient<Database>,
  companyId: string,
  params: URLSearchParams,
  paging?: ListPaging,
  options: { userId?: string; companyGroupId?: string } = {}
): Promise<ListPage<TRow>> {
  const {
    limit,
    cursor = null,
    exactCount,
    sorts = [],
    filters = []
  } = getGenericQueryFilters(params);
  const result = await definition.query(client, companyId, {
    ...(paging ?? { limit, cursor, exactCount }),
    params,
    sorts,
    filters,
    userId: options.userId,
    companyGroupId: options.companyGroupId,
    // A page from the URL is the table on screen; an export or a bulk action
    // passes its own `paging`.
    forScreen: !paging && !exactCount
  });
  const page = toPage(
    result.data ?? [],
    { limit: paging?.limit ?? limit, sorts },
    definition
  );
  return {
    rows: page.rows,
    count: result.count ?? 0,
    nextCursor: page.nextCursor,
    ...(!paging && exactCount ? { exactCount: true as const } : {}),
    error: result.error
  };
}

/**
 * One page's rows as the background CSV export writes them: the list's own
 * `rows` and `exportRows` lookups, the names of its `exportNames` columns,
 * then its columns'
 * `exportValues` under their keys.
 */
export async function exportListRows<
  TRow extends Record<string, unknown>,
  TOut extends Record<string, unknown>
>(
  definition: ListDefinition<TRow, TOut>,
  rows: TRow[],
  context: ListRowsContext,
  /** The file's column keys; the default id-name lookups skip the rest. */
  columns?: readonly string[]
): Promise<Record<string, unknown>[]> {
  const listRows = definition.rows
    ? await definition.rows(rows, context)
    : (rows as unknown as TOut[]);
  const exportRows = definition.exportRows
    ? await definition.exportRows(listRows, context)
    : listRows;
  const withRows = (await withExportNames(
    exportRows,
    definition.exportNames,
    new Set(Object.keys(definition.exportValues ?? {})),
    context,
    columns
  )) as TOut[];
  return definition.exportValues
    ? withExportValues(withRows, definition.exportValues)
    : withRows;
}

/**
 * The columns the browser computes (`meta.exportValue`) that the list writes
 * no value for in the background: the file would hold their raw value.
 */
export function uncoveredExportColumns(
  definition: Pick<ListDefinition, "exportNames" | "exportValues">,
  columns: { key: string; computed?: boolean }[]
): string[] {
  const covered = new Set([
    ...Object.keys(DEFAULT_EXPORT_NAMES),
    ...Object.keys(definition.exportNames ?? {}),
    ...Object.keys(definition.exportValues ?? {})
  ]);
  return columns
    .filter((column) => column.computed && !covered.has(column.key))
    .map((column) => column.key);
}

/**
 * The company's group for a group-scoped list (dimensions, intercompany):
 * the caller's when it passed one, else read from the company.
 */
export async function resolveCompanyGroupId(
  client: SupabaseClient<Database>,
  companyId: string,
  context: Pick<ListQueryContext, "companyGroupId">
): Promise<{ companyGroupId: string | null; error: unknown }> {
  if (context.companyGroupId) {
    return { companyGroupId: context.companyGroupId, error: null };
  }
  const company = await client
    .from("company")
    .select("companyGroupId")
    .eq("id", companyId)
    .single();
  return {
    companyGroupId: company.data?.companyGroupId ?? null,
    error: company.error
  };
}

type ParamReader = string | ((params: URLSearchParams) => unknown);

/**
 * A list whose service takes `(client, companyId, args)` and reads the
 * common args: the service gets `{ search, ...params, limit, cursor, sorts,
 * filters }`. `search` is `params.get("search")`; each entry of `params`
 * names a URL param (passed as `string | null`) or reads one itself.
 *
 * ```ts
 * export const salesOrdersList = searchList({
 *   key: "sales-orders",
 *   gate: Permissions.Sales.SalesOrders.View,
 *   paging: SALES_ORDERS_PAGING,
 *   service: getSalesOrders,
 *   params: { status: "status", customerId: "customerId" }
 * });
 * ```
 *
 * A service that takes a `DatabaseClient` (`@carbon/database/postgrest`) and
 * returns a counted query is given as `read` instead: its `Result` becomes
 * the page.
 *
 * A list with another service shape (a group id, a positional arg, two
 * services) writes its own `query`.
 */
export function searchList<
  TRow extends Record<string, unknown>,
  TArgs,
  TOut extends Record<string, unknown> = TRow
>({
  key,
  gate,
  paging,
  service,
  read,
  params: readers = {},
  rows,
  exportNames,
  exportValues
}: {
  key: string;
  gate: Gate;
  paging: Paging;
  params?: Record<string, ParamReader>;
  rows?: (rows: TRow[], context: ListRowsContext) => Promise<TOut[]>;
  exportNames?: ExportNames;
  exportValues?: Record<string, (row: TOut) => unknown>;
} & ListService<TRow, TArgs>): ListDefinition<TRow, TOut> {
  return {
    key,
    gate,
    ...paging,
    ...(rows ? { rows } : {}),
    ...(exportNames ? { exportNames } : {}),
    ...(exportValues ? { exportValues } : {}),
    query: (
      client,
      companyId,
      { params, limit, cursor, exactCount, sorts, filters, forScreen }
    ) => {
      const named: Record<string, unknown> = { search: params.get("search") };
      for (const [arg, reader] of Object.entries(readers)) {
        named[arg] =
          typeof reader === "string" ? params.get(reader) : reader(params);
      }
      const args = {
        ...named,
        limit,
        cursor,
        exactCount,
        forScreen,
        sorts,
        filters
      } as TArgs;
      return read
        ? listPage(read(database(client), companyId, args))
        : service(client, companyId, args);
    }
  };
}

type CountedRows<TRow> = { rows: TRow[]; count: number | null };

type ListService<TRow, TArgs> =
  | {
      service: (
        client: SupabaseClient<Database>,
        companyId: string,
        args: TArgs
      ) => PromiseLike<ListQueryResult<TRow>>;
      read?: never;
    }
  | {
      read: (
        client: DatabaseClient,
        companyId: string,
        args: TArgs
      ) => PromiseLike<Result<CountedRows<TRow>, DatabaseError>>;
      service?: never;
    };

/** A counted query's `Result` as the page a list reads. */
async function listPage<TRow>(
  query: PromiseLike<Result<CountedRows<TRow>, DatabaseError>>
): Promise<ListQueryResult<TRow>> {
  const result = await query;
  return result.isOk()
    ? { data: result.value.rows, count: result.value.count, error: null }
    : { data: null, count: null, error: result.error };
}
