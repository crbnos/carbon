// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { PostgrestError } from "@supabase/postgrest-js";
import {
  type Insertable,
  type InsertQueryBuilder,
  type InsertResult,
  type RawBuilder,
  type SelectQueryBuilder,
  sql
} from "kysely";
import type { Kysely, KyselyDatabase } from "./client.ts";
import { queryError } from "./query-error.ts";
import type { Database } from "./types.ts";

/** A read that worked, or the failure the database reported. */
export type Settled<T> =
  | { data: T; error: null }
  | { data: null; error: PostgrestError };

type Query<Row> = { execute(): Promise<Row[]> };

/** PostgREST's code for a query that should find one row and did not. */
const NOT_ONE_ROW = "PGRST116";

/** Every row. */
export async function fetchMany<Row>(
  query: Query<Row>
): Promise<Settled<Row[]>> {
  try {
    return { data: await query.execute(), error: null };
  } catch (error) {
    return { data: null, error: queryError(error) };
  }
}

/** The one row: none, or more than one, is an error. */
export async function fetchOne<Row>(query: Query<Row>): Promise<Settled<Row>> {
  const { data, error } = await fetchMany(query);
  if (error) return { data: null, error };
  return data.length === 1
    ? { data: data[0]!, error: null }
    : { data: null, error: notOne(data.length) };
}

/** The row if there is one: more than one is an error. */
export async function fetchMaybeOne<Row>(
  query: Query<Row>
): Promise<{ data: Row | null; error: PostgrestError | null }> {
  const { data, error } = await fetchMany(query);
  if (error) return { data: null, error };
  return data.length <= 1
    ? { data: data[0] ?? null, error: null }
    : { data: null, error: notOne(data.length) };
}

/** A write whose rows nobody reads. */
export async function runWrite(query: {
  execute(): Promise<unknown>;
}): Promise<{ data: null; error: PostgrestError | null }> {
  try {
    await query.execute();
    return { data: null, error: null };
  } catch (error) {
    return { data: null, error: queryError(error) };
  }
}

const notOne = (rows: number) =>
  new PostgrestError({
    code: NOT_ONE_ROW,
    message: "Cannot coerce the result to a single JSON object",
    details: `The result contains ${rows} rows`,
    hint: ""
  });

/** `column = any(values)`: no row when `values` is empty, where `in ()` is a
 *  syntax error. */
export const inList = <T>(values: readonly T[]): RawBuilder<T> =>
  sql<T>`any(${values})`;

type Functions = Database["public"]["Functions"];
type Returned<F extends keyof Functions> =
  Functions[F]["Returns"] extends (infer Row)[] ? Row : Functions[F]["Returns"];

/**
 * A database function's rows, to select from: `db.selectFrom(call("f",
 * {…}).as("f"))`. An argument left out, or undefined, takes its default.
 */
export function dbCall<F extends keyof Functions & string>(
  name: F,
  args: Functions[F]["Args"]
): RawBuilder<Returned<F>> {
  const named = Object.entries((args ?? {}) as Record<string, unknown>)
    .filter(([, value]) => value !== undefined)
    .map(([arg, value]) => sql`${sql.ref(arg)} => ${value}`);
  return sql`${sql.ref(name)}(${sql.join(named)})`;
}

/** A jsonb argument: node-postgres would write an array as a Postgres array. */
export const jsonArg = <T>(value: T): T =>
  (value === null || value === undefined ? value : JSON.stringify(value)) as T;

/** Above this many rows, an `estimated` count is the planner's. */
const COUNTED_UP_TO = 1000;

/**
 * A list's page, and how many rows the list has in all: `exact`, or
 * `estimated` (the planner's above 1,000, else exact). `query` is the
 * page; its order, limit and offset are left out of the count.
 */
export async function fetchCounted<DB, TB extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, TB, Row>,
  how: "exact" | "estimated" | undefined
): Promise<
  | { data: Row[]; error: null; count: number | null }
  | { data: null; error: PostgrestError; count: null }
> {
  const [page, count] = await Promise.all([
    fetchMany(query),
    how ? countOf(query, how) : { data: null, error: null }
  ]);
  const error = page.error ?? count.error;
  if (error) return { data: null, error, count: null };
  return { data: page.data as Row[], error: null, count: count.data };
}

/** How many rows `query` has, without its order, limit and offset. */
export async function countOf<DB, TB extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, TB, Row>,
  how: "exact" | "estimated" = "exact"
): Promise<
  { data: number; error: null } | { data: null; error: PostgrestError }
> {
  const every = query.clearSelect().clearOrderBy().clearLimit().clearOffset();
  try {
    if (how === "estimated") {
      const [plan] = await every.select(sql`1`.as("one")).explain<{
        "QUERY PLAN": [{ Plan: { "Plan Rows": number } }];
      }>("json");
      const rows = plan?.["QUERY PLAN"][0].Plan["Plan Rows"] ?? 0;
      if (rows > COUNTED_UP_TO) return { data: rows, error: null };
    }
    const [row] = await every
      .select(sql<number>`count(*)`.as("count"))
      .execute();
    return { data: (row as { count: number }).count, error: null };
  } catch (error) {
    return { data: null, error: queryError(error) };
  }
}

/** A list's count alone, where a caller reads `.count`. */
export async function fetchCount<DB, TB extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, TB, Row>,
  how: "exact" | "estimated"
): Promise<{ data: null; error: PostgrestError | null; count: number | null }> {
  const { data, error } = await countOf(query, how);
  return { data: null, error, count: data };
}

/** The most rows PostgREST returns from one read. */
export const MAX_ROWS = 1000;

/** What a function that returns one value returns. */
export async function fetchValue<T>(
  db: Kysely<KyselyDatabase>,
  value: RawBuilder<T>
): Promise<Settled<T>> {
  const { data, error } = await fetchMany(
    db.selectNoFrom(value.as("value")) as Query<{ value: T }>
  );
  if (error) return { data: null, error };
  return { data: data[0]!.value, error: null };
}

type TableName = keyof KyselyDatabase & string;

/** Inserts the rows, and where one exists by `columns`, updates it instead. */
export function upsert<T extends TableName>(
  db: Kysely<KyselyDatabase>,
  table: T,
  values: Insertable<KyselyDatabase[T]> | Insertable<KyselyDatabase[T]>[],
  columns: readonly (keyof KyselyDatabase[T] & string)[],
  { ignoreDuplicates = false } = {}
): InsertQueryBuilder<KyselyDatabase, T, InsertResult> {
  const rows = (Array.isArray(values) ? values : [values]) as object[];
  const written = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return db
    .insertInto(table)
    .values(values as never)
    .onConflict((conflict) => {
      const on = conflict.columns(columns as never);
      return ignoreDuplicates
        ? on.doNothing()
        : on.doUpdateSet(
            Object.fromEntries(
              written.map((column) => [column, sql.ref(`excluded.${column}`)])
            ) as never
          );
    }) as InsertQueryBuilder<KyselyDatabase, T, InsertResult>;
}
