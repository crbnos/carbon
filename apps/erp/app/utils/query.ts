// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { badRequest } from "@carbon/auth";
import { searchFilter } from "@carbon/utils/supabase";
import type { Cursor, DefaultSort, KeysetSort, Paging, Sort } from "./cursor";
import {
  buildKeysetFilter,
  cursorMatchesSorts,
  decodeCursor,
  resolveSorts
} from "./cursor";
import { PAGE_SIZE } from "./pagination";

export type { DefaultSort, Paging, Sort } from "./cursor";

/**
 * What the list helpers call on a query: both postgrest-js's builder and a
 * `@carbon/database/postgrest` query have it. The columns are strings the URL
 * or the list's paging named.
 */
export interface Filterable {
  eq(column: string, value: unknown): this;
  neq(column: string, value: unknown): this;
  gt(column: string, value: unknown): this;
  gte(column: string, value: unknown): this;
  lt(column: string, value: unknown): this;
  lte(column: string, value: unknown): this;
  ilike(column: string, pattern: string): this;
  in(column: string, values: readonly unknown[]): this;
  overlaps(column: string, value: readonly unknown[]): this;
  or(filters: string): this;
  order(
    column: string,
    options?: { ascending?: boolean; foreignTable?: string }
  ): this;
  limit(count: number): this;
  range(from: number, to: number): this;
}

/**
 * Count mode for every paged list endpoint — any query that goes through
 * `setGenericQueryFilters`. Counts that drive logic rather than a pager
 * (`head: true`, limits, "is this in use?") stay `exact`.
 *
 * PostgREST implements `exact` as `COUNT(*) OVER ()`, which makes Postgres
 * materialize the entire filtered result set purely to produce a total — so
 * `.limit()` paging limits what is transferred but not what is computed.
 *
 * `estimated` is a hybrid, not a blind guess: PostgREST still returns an exact
 * count when the planner's estimate is under `max-rows`, and only falls back to
 * the estimate for result sets far larger than any page a user is reading. The
 * totals stay accurate at the sizes where being off by a few would be visible.
 *
 * The big multi-join views (`parts`, `materials`, `salesOrders`,
 * `purchaseOrders`, the invoice views…) also pair it with an explicit `*_LIST_COLUMNS` constant rather
 * than `select("*")`, for the same reason: naming the columns lets Postgres
 * prune the views' unreferenced computed columns instead of materializing them
 * per row. Adding a column to one of those tables means adding it to the
 * constant — the `list-select-covers-columns` check (`@carbon/checks`) fails
 * if an `accessorKey` is missing, because the CSV export reads accessors untyped.
 */
export const LIST_COUNT = "estimated" as const;

/**
 * The count mode of a list query: none on a later page, `exact` for the
 * Table's count request (`?count=exact`), else `LIST_COUNT`.
 */
export function listCount(
  args?: Pick<GenericQueryFilters, "cursor" | "exactCount">
) {
  if (args?.exactCount) return "exact" as const;
  return args?.cursor ? undefined : LIST_COUNT;
}

export type Filter = {
  column: string;
  operator: string;
  value?: string;
};

export interface GenericQueryFilters {
  /** Rows per page; left out, the read is not paged. */
  limit?: number;
  /**
   * The last row of the previous page (`?after=`); null on the first page.
   * Set (even to null) by every list loader: it turns on cursor paging.
   */
  cursor?: Cursor | null;
  /**
   * Offset paging for callers outside the list pages: the MCP server and the
   * v1 API publish `limit` + `offset` for every `GenericQueryFilters` service
   * (`scripts/lib/service-metadata.ts`). Used only when `cursor` is absent.
   */
  offset?: number;
  /**
   * The Table's count request (`?count=exact`): an exact count and one row.
   * `LIST_COUNT` is an estimate from 1,000 rows up.
   */
  exactCount?: boolean;
  /**
   * The page is for the table on screen, not an export, a bulk action, the
   * count request or the API: a list may also read what only the screen
   * shows (the line items of `withSearchLines`).
   */
  forScreen?: boolean;
  sorts?: Sort[];
  filters?: Filter[];
}

export function getGenericQueryFilters(
  params: URLSearchParams
): GenericQueryFilters & {
  limit: number;
  cursor: Cursor | null;
  sorts: Sort[];
  filters: Filter[];
} {
  const limit = PAGE_SIZE;
  const exactCount = params.get("count") === "exact";
  const cursor = exactCount ? null : decodeCursor(params.get("after"));

  const sortParams = params.getAll("sort");
  const sorts: Sort[] =
    sortParams.length > 0
      ? (sortParams
          .map((sort) => {
            const [sortBy, sortDirection] = sort.split(":");
            if (
              !sortBy ||
              !sortDirection ||
              !["asc", "desc"].includes(sortDirection)
            )
              return undefined;
            return { sortBy, sortAsc: sortDirection === "asc" };
          })
          .filter((sort) => sort !== undefined) as Sort[])
      : [];

  const filterParams = params.getAll("filter");
  const filters: Filter[] =
    filterParams.length > 0
      ? (filterParams
          .map((filter) => {
            const [column, operator, value] = filter.split(":");
            if (!column || !operator || !value) return undefined;
            return { column, operator, value };
          })
          .filter((filter) => filter !== undefined) as Filter[])
      : [];

  return {
    limit,
    cursor,
    sorts,
    filters,
    ...(exactCount ? { exactCount } : {})
  };
}

/**
 * Takes the filter on `column` out of `filters`, for a column the list
 * computes rather than selects (a warranty status, a technician on a child
 * row). Returns its values (`eq` gives one, `in` gives each) and the other
 * filters, which still go to `setGenericQueryFilters`.
 */
export function takeQueryFilter(
  filters: Filter[] | undefined,
  column: string
): { values: string[]; filters: Filter[] } {
  const rest: Filter[] = [];
  const values: string[] = [];
  for (const filter of filters ?? []) {
    if (filter.column === column && filter.value) {
      values.push(
        ...(filter.operator === "in" ? filter.value.split(",") : [filter.value])
      );
    } else {
      rest.push(filter);
    }
  }
  return { values, filters: rest };
}

/**
 * Value of a `between` filter: `from,to`, inclusive. Either side may be empty
 * for an open-ended range (`2026-10-01,` is "on or after").
 */
export function parseRangeFilter(value: string): {
  from: string | null;
  to: string | null;
} {
  const [from, to] = value.split(",");
  return { from: from || null, to: to || null };
}

/** Inverse of `parseRangeFilter`; null when neither bound is set. */
export function formatRangeFilter(
  from: string | null | undefined,
  to: string | null | undefined
): string | null {
  if (!from && !to) return null;
  return `${from ?? ""},${to ?? ""}`;
}

/**
 * One thing a list helper adds to a query, as plain data: a filter, an `or`
 * expression, an order, or the page. `applyQuerySteps` adds them in order.
 */
export type QueryStep =
  | {
      filter: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
      column: string;
      value: unknown;
    }
  | { filter: "ilike"; column: string; value: string }
  | { filter: "in" | "overlaps"; column: string; value: string[] }
  | { or: string }
  | { order: string; ascending: boolean; foreignTable?: string }
  | { limit: number }
  | { range: [from: number, to: number] };

export function applyQuerySteps<Q extends Filterable>(
  query: Q,
  steps: QueryStep[]
): Q {
  for (const step of steps) {
    if ("or" in step) query = query.or(step.or);
    else if ("order" in step)
      query = query.order(step.order, {
        ascending: step.ascending,
        foreignTable: step.foreignTable
      });
    else if ("limit" in step) query = query.limit(step.limit);
    else if ("range" in step) query = query.range(...step.range);
    else if (step.filter === "ilike")
      query = query.ilike(step.column, step.value);
    else if (step.filter === "in") query = query.in(step.column, step.value);
    else if (step.filter === "overlaps")
      query = query.overlaps(step.column, step.value);
    else query = query[step.filter](step.column, step.value);
  }
  return query;
}

export function getGenericFilter<Q extends Filterable>(
  query: Q,
  column: string,
  operator: string,
  value: string
): Q {
  return applyQuerySteps(query, genericFilterSteps(column, operator, value));
}

/** The steps of one list filter from the URL (`column:operator:value`). */
export function genericFilterSteps(
  column: string,
  operator: string,
  value: string
): QueryStep[] {
  switch (operator) {
    case "eq":
    case "neq":
      return [{ filter: operator, column, value }];
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return [{ filter: operator, column, value: getSafeNumber(value) }];
    case "contains":
      return [{ filter: "overlaps", column, value: value.split(",") }];
    case "startsWith":
      return [{ filter: "ilike", column, value: `${value}%` }];
    case "in":
      return [{ filter: "in", column, value: value.split(",") }];
    case "between": {
      const { from, to } = parseRangeFilter(value);
      const steps: QueryStep[] = [];
      if (from)
        steps.push({ filter: "gte", column, value: getSafeNumber(from) });
      if (to) steps.push({ filter: "lte", column, value: getSafeNumber(to) });
      return steps;
    }
    default:
      throw badRequest(`Invalid filter operator: ${operator}`);
  }
}

function toPaging(paging: Paging | DefaultSort[] | undefined): Paging {
  if (!paging) return { defaultSorts: [] };
  return Array.isArray(paging) ? { defaultSorts: paging } : paging;
}

/**
 * The sorts the cursor follows for these args. Loaders pass the result to
 * `toPage` so the cursor reads the same columns the query orders by.
 */
export function getEffectiveSorts(
  args: Pick<Partial<GenericQueryFilters>, "sorts">,
  paging?: Paging | DefaultSort[]
): KeysetSort[] {
  return resolveSorts(args.sorts, toPaging(paging).defaultSorts).keyset;
}

/**
 * Applies the filters, the order and the page to a list query.
 *
 * - `paging` is the list's `X_PAGING` (a bare `DefaultSort[]` still works for
 *   a query that is not a paged list).
 * - With `args.cursor` set (even to null), it pages by cursor: the keyset
 *   filter after the cursor, and `limit + 1` rows for `toPage`. A cursor cut
 *   for another order (a hand-edited URL, a sort changed mid-request) gives an
 *   empty page, so the list ends rather than restarting at page 1.
 * - Without `args.cursor`, it pages by `offset` + `limit` (MCP, v1 API).
 */
export function setGenericQueryFilters<Q extends Filterable>(
  query: Q,
  args: Partial<GenericQueryFilters>,
  paging?: Paging | DefaultSort[]
): Q {
  return applyQuerySteps(query, genericQuerySteps(args, paging));
}

/** The steps `setGenericQueryFilters` adds, in order. */
export function genericQuerySteps(
  args: Partial<GenericQueryFilters>,
  paging?: Paging | DefaultSort[]
): QueryStep[] {
  const { defaultSorts, idColumn = "id" } = toPaging(paging);
  const steps: QueryStep[] = [];

  args.filters?.forEach((filter) => {
    if (!filter.value) return;
    steps.push(
      ...genericFilterSteps(filter.column, filter.operator, filter.value)
    );
  });

  const { orders, keyset } = resolveSorts(args.sorts, defaultSorts);

  if (args.cursor) {
    steps.push({
      or: cursorMatchesSorts(args.cursor, keyset)
        ? buildKeysetFilter(keyset, args.cursor, idColumn)
        : // No row: the id is never both null and not null.
          `and(${idColumn}.is.null,${idColumn}.not.is.null)`
    });
  }

  orders.forEach((sort) => {
    steps.push({
      order: sort.column,
      ascending: sort.ascending,
      foreignTable: sort.foreignTable
    });
  });

  // The id breaks ties, so the order is total and every row has one place.
  // A query nothing orders keeps its own order (an RPC's ORDER BY), unless
  // it pages by cursor, which needs the id order.
  const ordered = orders.length > 0 || args.cursor !== undefined;
  if (ordered && keyset[keyset.length - 1]?.column !== idColumn) {
    steps.push({ order: idColumn, ascending: true });
  }

  if (args.cursor !== undefined) {
    // Cursor paging (list loaders). One extra row tells `toPage` that a next
    // page exists. A count request needs no rows.
    if (args.exactCount) {
      steps.push({ limit: 1 });
    } else if (typeof args.limit === "number") {
      steps.push({ limit: args.limit + 1 });
    }
  } else if (Number.isInteger(args.offset) && Number.isInteger(args.limit)) {
    // Offset paging (MCP, v1 API): the exact page, as before cursor paging.
    steps.push({ range: [args.offset!, args.offset! + args.limit! - 1] });
  }

  return steps;
}

export function getSearchTokens(search: string): string[] {
  // Commas and parentheses separate words, as spaces do ("Washer, Flat").
  return search
    .replace(/[,()\\]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function setSearchFilter<Q extends Filterable>(
  query: Q,
  search: string | null | undefined,
  columns: string[]
): Q {
  return applyQuerySteps(
    query,
    searchFilters(search, columns).map((or) => ({ or }))
  );
}

/**
 * The `or` filters of a search: each token must match at least one column,
 * and all tokens must match, so "M8 washer" finds "Washer, Flat, M8". Chained
 * `.or(...)` calls are ANDed.
 */
export function searchFilters(
  search: string | null | undefined,
  columns: string[]
): string[] {
  if (!search) return [];
  return getSearchTokens(search).map((token) => searchFilter(columns, token));
}

const getSafeNumber = (value: string) => {
  const number = Number(value);
  return Number.isNaN(number) ? value : number;
};

const filterOperators = {
  eq: "equals",
  neq: "not equals",
  gt: "greater than",
  gte: "greater than or equal to",
  lt: "less than",
  lte: "less than or equal to",
  contains: "contains",
  startsWith: "starts with"
};

export const filterOperatorLabels = Object.entries(filterOperators).map(
  ([key, value]) => ({
    operator: key,
    label: value
  })
);

/** Array values sort by their first entry. */
export function pageInMemory<T extends Record<string, unknown>>(
  rows: T[],
  searchParams: URLSearchParams,
  searchable: (row: T) => (string | null | undefined)[]
): { rows: T[]; count: number } {
  const search = searchParams.get("search")?.trim().toLowerCase() ?? "";
  const { sorts } = getGenericQueryFilters(searchParams);
  // The drawers that use this have no pager: without `limit` every match is
  // one page (the Table renders only the rows in view).
  const offset = Math.max(0, Number(searchParams.get("offset")) || 0);
  const requestedLimit = Number(searchParams.get("limit"));

  const matching = search
    ? rows.filter((row) =>
        searchable(row).some((value) =>
          (value ?? "").toLowerCase().includes(search)
        )
      )
    : [...rows];

  const sortValue = (row: T, key: string) => {
    const value = row[key];
    return Array.isArray(value) ? value[0] : value;
  };
  for (const { sortBy, sortAsc } of [...(sorts ?? [])].reverse()) {
    matching.sort((a, b) => {
      const left = sortValue(a, sortBy);
      const right = sortValue(b, sortBy);
      const order =
        typeof left === "number" && typeof right === "number"
          ? left - right
          : String(left ?? "").localeCompare(String(right ?? ""), undefined, {
              numeric: true
            });
      return sortAsc ? order : -order;
    });
  }

  return {
    rows: matching.slice(
      offset,
      requestedLimit > 0 ? offset + requestedLimit : undefined
    ),
    count: matching.length
  };
}
