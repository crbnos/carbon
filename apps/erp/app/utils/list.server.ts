// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// `setGenericQueryFilters` and `setSearchFilter` (`./query`) for a Kysely query.

import { badRequest } from "@carbon/auth";
import { inList } from "@carbon/database/query";
import { escapeLike } from "@carbon/utils/supabase";
import {
  type Expression,
  type SelectQueryBuilder,
  type SqlBool,
  sql
} from "kysely";
import {
  type Cursor,
  type CursorValue,
  cursorMatchesSorts,
  type DefaultSort,
  type KeysetSort,
  type Paging,
  resolveSorts
} from "./cursor";
import {
  type GenericQueryFilters,
  getSearchTokens,
  parseRangeFilter
} from "./query";
import { type SearchLine, searchTerms } from "./search";

const CUSTOM_FIELD = "customFields->>";

/** A column by name: one of the table's, or one custom field as text. The name
 *  may come from the URL: Kysely quotes it, and a wrong one is an error. */
const ref = (column: string): Expression<unknown> =>
  column.startsWith(CUSTOM_FIELD)
    ? sql`${sql.ref("customFields")} ->> ${column.slice(CUSTOM_FIELD.length)}`
    : sql.ref(column);

const safeNumber = (value: string) => {
  const number = Number(value);
  return Number.isNaN(number) ? value : number;
};

function filterOf(
  column: string,
  operator: string,
  value: string
): Expression<SqlBool>[] {
  const c = ref(column);
  switch (operator) {
    case "eq":
      return [sql`${c} = ${value}`];
    case "neq":
      return [sql`${c} <> ${value}`];
    case "gt":
      return [sql`${c} > ${safeNumber(value)}`];
    case "gte":
      return [sql`${c} >= ${safeNumber(value)}`];
    case "lt":
      return [sql`${c} < ${safeNumber(value)}`];
    case "lte":
      return [sql`${c} <= ${safeNumber(value)}`];
    case "contains":
      return [sql`${c} && ${value.split(",")}`];
    case "startsWith":
      return [sql`${c} ilike ${`${value}%`}`];
    case "in":
      return [sql`${c} = ${inList(value.split(","))}`];
    case "between": {
      const { from, to } = parseRangeFilter(value);
      return [
        ...(from ? [sql<SqlBool>`${c} >= ${safeNumber(from)}`] : []),
        ...(to ? [sql<SqlBool>`${c} <= ${safeNumber(to)}`] : [])
      ];
    }
    default:
      throw badRequest(`Invalid filter operator: ${operator}`);
  }
}

/** The rows after `cursor`: `buildKeysetFilter` (`./cursor`), as conditions. */
function afterCursor(
  sorts: KeysetSort[],
  cursor: Cursor,
  idColumn: string
): Expression<SqlBool> {
  const branches: Expression<SqlBool>[] = [];
  const ties: Expression<SqlBool>[] = [];
  const add = (condition: Expression<SqlBool>) =>
    branches.push(sql`(${sql.join([...ties, condition], sql` and `)})`);
  sorts.forEach(({ column, ascending }, i) => {
    const value: CursorValue = cursor.values[i] ?? null;
    const c = ref(column);
    // Ascending orders nulls last, descending first.
    if (ascending && value !== null) {
      add(sql`${c} > ${value}`);
      add(sql`${c} is null`);
    }
    if (!ascending) {
      add(value === null ? sql`${c} is not null` : sql`${c} < ${value}`);
    }
    ties.push(value === null ? sql`${c} is null` : sql`${c} = ${value}`);
  });
  if (sorts.at(-1)?.column !== idColumn) {
    add(sql`${ref(idColumn)} > ${cursor.id}`);
  }
  return branches.length > 0
    ? sql`(${sql.join(branches, sql` or `)})`
    : sql`false`;
}

/**
 * Applies the filters, the order and the page to a list query: what
 * `setGenericQueryFilters` does, for Kysely.
 */
export function applyListFilters<DB, TB extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, TB, Row>,
  args: Partial<GenericQueryFilters>,
  paging?: Paging | DefaultSort[]
): SelectQueryBuilder<DB, TB, Row> {
  const { defaultSorts, idColumn = "id" } = Array.isArray(paging)
    ? { defaultSorts: paging }
    : (paging ?? { defaultSorts: [] });
  let list = query;
  for (const { column, operator, value } of args.filters ?? []) {
    if (!value) continue;
    for (const condition of filterOf(column, operator, value)) {
      list = list.where(condition);
    }
  }
  const { orders, keyset } = resolveSorts(args.sorts, defaultSorts);
  if (args.cursor) {
    list = list.where(
      cursorMatchesSorts(args.cursor, keyset)
        ? afterCursor(keyset, args.cursor, idColumn)
        : sql<SqlBool>`false`
    );
  }
  for (const { column, ascending, foreignTable } of orders) {
    if (foreignTable) throw new Error(`Order ${foreignTable} in its own query`);
    list = list.orderBy(ref(column), ascending ? "asc" : "desc");
  }
  const ordered = orders.length > 0 || args.cursor !== undefined;
  if (ordered && keyset.at(-1)?.column !== idColumn) {
    list = list.orderBy(ref(idColumn));
  }
  if (args.cursor !== undefined) {
    if (args.exactCount) return list.limit(1);
    if (typeof args.limit === "number") return list.limit(args.limit + 1);
  } else if (Number.isInteger(args.offset) && Number.isInteger(args.limit)) {
    return list.offset(args.offset!).limit(args.limit!);
  }
  return list;
}

/** Each word of `search` must occur in one of `columns`. */
export function applySearch<DB, TB extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, TB, Row>,
  search: string | null | undefined,
  columns: string[]
): SelectQueryBuilder<DB, TB, Row> {
  let list = query;
  for (const token of search ? getSearchTokens(search) : []) {
    list = list.where(matches(columns, token));
  }
  return list;
}

/** `term`, as typed, anywhere in any of `columns` (`searchFilter`). */
export function matches(columns: string[], term: string): Expression<SqlBool> {
  const pattern = `%${escapeLike(term)}%`;
  return sql`(${sql.join(
    columns.map((column) => sql`${ref(column)} ilike ${pattern}`),
    sql` or `
  )})`;
}

type Split<List extends string> = List extends `${infer Column},${infer Rest}`
  ? [Column, ...Split<Rest>]
  : [List];

/** A list's `*_LIST_COLUMNS`, as the columns a query selects. */
export const columnsOf = <const List extends string>(list: List) =>
  list.split(",") as Split<List>;

/** The matching lines of a searched document list (`withSearchLines`): the
 *  `searchLines` function of the rows of `relation`. */
export const searchLines = (relation: string) =>
  sql<SearchLine[]>`${sql.ref("searchLines")}(${sql.ref(relation)})`.as(
    "searchLines"
  );

export const showsSearchLines = (args: {
  forScreen?: boolean;
  search: string | null;
}) => Boolean(args.forScreen) && searchTerms(args.search).length > 0;
