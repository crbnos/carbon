// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The app's PostgREST client: postgrest-js's query builder, whose `await`
// gives a `Result` instead of `{ data, error }`. The chain is the one
// supabase-js has; only the methods the code uses are offered, filters take
// the row's real column names, and the row types come from `./select.ts`.
//
//   const unit = await db.from("unitOfMeasure").select("id, name").eq("id", id).single();
//   if (unit.isErr()) return unit;      // DatabaseError, with a reason when the caller can act
//   unit.value.name;
//
// A write's `.select("id").single()` that changed no row is an `Err` with
// reason `notApplied`. `select(columns, { count })` gives `{ rows, count }`,
// and with `head: true` the count alone. `.all()` reads every row of a list,
// past PostgREST's 1000-row cap.

import type { SupabaseClient } from "@supabase/supabase-js";
import { type InferOk, Result } from "better-result";
import {
  DatabaseError,
  type PostgrestFailure,
  toDatabaseError
} from "../database-error.ts";
import type { Database } from "../types.ts";
import type { Fields, RelationName, RowOf } from "./select.ts";

// The Result a query gives, from the one copy of better-result the app has:
// `instanceof Ok` and `instanceof Err` hold across packages.
export {
  Err,
  type InferErr,
  type InferOk,
  isTaggedError,
  Ok,
  Result,
  TaggedError,
  type TaggedErrorClass,
  type TaggedErrorInstance
} from "better-result";
export {
  type Classification,
  classify,
  DatabaseError,
  type DatabaseErrorKind,
  type PostgrestFailure,
  toDatabaseError
} from "../database-error.ts";
export type { Fields, RelationName, RowOf, SelectError } from "./select.ts";

type Public = Database["public"];
type Tables = Public["Tables"];
type Functions = Public["Functions"];
type TableName = keyof Tables & string;
type FunctionName = keyof Functions & string;

type InsertOf<T> = T extends TableName ? Tables[T]["Insert"] : never;
type UpdateOf<T> = T extends TableName ? Tables[T]["Update"] : never;

type CountMethod = "exact" | "planned" | "estimated";

export type SelectOptions = { count?: CountMethod; head?: boolean };

/** The value of a select that asked for a count: the rows and the total, or the total alone. */
type Counted<Rows, O> = O extends { head: true }
  ? O extends { count: CountMethod }
    ? number
    : number | null
  : O extends { count: unknown }
    ? {
        rows: Rows;
        count: O extends { count: CountMethod } ? number : number | null;
      }
    : Rows;

/** A column of the row, or a dotted path into an embed (`"memo.status"`). */
export type ColumnOf<Row> = (keyof Row & string) | `${string}.${string}`;

type ValueAt<Row, C> = C extends keyof Row ? NonNullable<Row[C]> : unknown;

type Element<Out> = Out extends readonly (infer E)[] ? E : Out;

type OrderOptions = { ascending?: boolean; nullsFirst?: boolean };

/** An option that applies to an embed's rows instead of the top level. */
type OnEmbed = { referencedTable?: string; foreignTable?: string };

/**
 * A query being built. Every method changes this query and returns it, so a
 * filter added without reassigning still applies. `await` gives the result.
 */
export interface Query<T extends string, Row, Out> extends PromiseLike<
  Result<Out, DatabaseError>
> {
  eq<C extends ColumnOf<Row>>(column: C, value: ValueAt<Row, C>): this;
  neq<C extends ColumnOf<Row>>(column: C, value: ValueAt<Row, C>): this;
  gt<C extends ColumnOf<Row>>(column: C, value: ValueAt<Row, C>): this;
  gte<C extends ColumnOf<Row>>(column: C, value: ValueAt<Row, C>): this;
  lt<C extends ColumnOf<Row>>(column: C, value: ValueAt<Row, C>): this;
  lte<C extends ColumnOf<Row>>(column: C, value: ValueAt<Row, C>): this;
  like(column: ColumnOf<Row>, pattern: string): this;
  ilike(column: ColumnOf<Row>, pattern: string): this;
  is(column: ColumnOf<Row>, value: null | boolean): this;
  in<C extends ColumnOf<Row>>(
    column: C,
    values: readonly ValueAt<Row, C>[]
  ): this;
  contains(
    column: ColumnOf<Row>,
    value: string | readonly unknown[] | Record<string, unknown>
  ): this;
  overlaps(column: ColumnOf<Row>, value: string | readonly unknown[]): this;
  match(query: Partial<Row> | Record<string, unknown>): this;
  not(column: ColumnOf<Row>, operator: string, value: unknown): this;
  filter(column: ColumnOf<Row>, operator: string, value: unknown): this;
  /** A raw PostgREST logic tree: `"name.ilike.%a%,code.ilike.%a%"`. */
  or(filters: string, options?: OnEmbed): this;
  order(column: ColumnOf<Row>, options?: OrderOptions): this;
  /** Orders an embed's rows: the column is the embed's. */
  order(
    column: string,
    options: OrderOptions &
      ({ referencedTable: string } | { foreignTable: string })
  ): this;
  limit(count: number, options?: OnEmbed): this;
  range(from: number, to: number, options?: OnEmbed): this;
  /** Exactly one row: none (or several) is an `Err`. */
  single(): Query<T, Row, Element<Out>>;
  /** One row or null: several is an `Err`. */
  maybeSingle(): Query<T, Row, Element<Out> | null>;
  /**
   * Every row, in pages of 1000: PostgREST stops a single read at 1000 rows
   * in production, and the local stack does not, so a short read ships
   * unnoticed. Give the query an `.order()` on a unique column, or rows can
   * move between pages.
   */
  all(): Out extends readonly unknown[]
    ? PromiseLike<Result<Out, DatabaseError>>
    : never;
  /** After a write, the rows it changed, read back. */
  select<S extends string = "*">(
    columns?: S
  ): Query<T, Row, Fields<T, S, Row>[]>;
}

/** A table or view, before the query says what it does. */
export interface Relation<T extends RelationName> {
  select<S extends string = "*", O extends SelectOptions = {}>(
    columns?: S,
    options?: O
  ): Query<T, RowOf<T>, Counted<Fields<T, S>[], O>>;
  insert(
    values: InsertOf<T> | readonly InsertOf<T>[],
    options?: { defaultToNull?: boolean }
  ): Query<T, RowOf<T>, null>;
  upsert(
    values: InsertOf<T> | readonly InsertOf<T>[],
    options?: {
      onConflict?: string;
      ignoreDuplicates?: boolean;
      defaultToNull?: boolean;
    }
  ): Query<T, RowOf<T>, null>;
  update(values: UpdateOf<T>): Query<T, RowOf<T>, null>;
  delete(): Query<T, RowOf<T>, null>;
}

type ArgsOf<F extends FunctionName> = Functions[F]["Args"];
type ReturnsOf<F extends FunctionName> = Functions[F]["Returns"];
// A set-returning function that returns a relation's rows can embed from it.
type RpcRelation<F extends FunctionName> = Functions[F] extends {
  SetofOptions: { to: infer To extends string };
}
  ? To
  : never;
type RpcRow<F extends FunctionName> = Element<ReturnsOf<F>>;

export interface DatabaseClient {
  from<T extends RelationName>(relation: T): Relation<T>;
  rpc<F extends FunctionName, O extends SelectOptions & { get?: boolean } = {}>(
    fn: F,
    args?: ArgsOf<F>,
    options?: O
  ): Query<RpcRelation<F>, RpcRow<F>, Counted<ReturnsOf<F>, O>>;
}

/** What a function that returns a query gives when it succeeds: `QueryValue<typeof getX>`. */
export type QueryValue<
  F extends (...args: never[]) => PromiseLike<Result<unknown, unknown>>
> = InferOk<Awaited<ReturnType<F>>>;

// The runtime below forwards each call to postgrest-js under the same name
// and remembers what the query returns. It has no types of its own: the
// interfaces above are the API, applied once in `database()`. Typing the
// classes against them made the checker expand the select parser for every
// relation at once (about 4 million instantiations).

type Response = {
  data: unknown;
  error: PostgrestFailure | null;
  count: number | null;
  /** The HTTP status; 0 when the request got no answer. */
  status: number;
};

// A postgrest-js builder, called by method name.
type Builder = PromiseLike<Response> & Record<string, unknown>;

type Shape = { write: boolean; counted: boolean; head: boolean };

const PAGE_SIZE = 1000;
// Backstop only: a server that ignored the range would page forever.
const MAX_PAGES = 1000;

const WRITE: Shape = { write: true, counted: false, head: false };

/**
 * Every row `fetchPage` gives, a page of 1000 at a time until a short page:
 * the paging of `.all()`. The first page that fails fails the read.
 */
export async function allPages(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<Result<unknown[], DatabaseError>>
): Promise<Result<unknown[], DatabaseError>> {
  const rows: unknown[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const result = await fetchPage(from, from + PAGE_SIZE - 1);
    if (result.isErr()) return result;
    rows.push(...result.value);
    if (result.value.length < PAGE_SIZE) return Result.ok(rows);
  }
  // The server ignored the range: a defect, whose detail is for the log.
  return Result.err(
    new DatabaseError({
      kind: "defect",
      reason: null,
      code: "CARBON_TOO_MANY_PAGES",
      cause: {
        message: `The read passed ${MAX_PAGES} pages of ${PAGE_SIZE} rows and was stopped.`
      }
    })
  );
}

function readShape(options: SelectOptions | undefined): Shape {
  return {
    write: false,
    counted: options !== undefined && "count" in options,
    head: options?.head === true
  };
}

function call(
  target: Record<string, unknown>,
  method: string,
  args: unknown[]
) {
  const fn = target[method] as (...args: unknown[]) => Builder;
  return fn.apply(target, args);
}

class QueryBuilder {
  constructor(
    private builder: Builder,
    private readonly shape: Shape
  ) {}

  private chain(method: string, args: unknown[]) {
    this.builder = call(this.builder, method, args);
    return this;
  }

  eq(...args: unknown[]) {
    return this.chain("eq", args);
  }
  neq(...args: unknown[]) {
    return this.chain("neq", args);
  }
  gt(...args: unknown[]) {
    return this.chain("gt", args);
  }
  gte(...args: unknown[]) {
    return this.chain("gte", args);
  }
  lt(...args: unknown[]) {
    return this.chain("lt", args);
  }
  lte(...args: unknown[]) {
    return this.chain("lte", args);
  }
  like(...args: unknown[]) {
    return this.chain("like", args);
  }
  ilike(...args: unknown[]) {
    return this.chain("ilike", args);
  }
  is(...args: unknown[]) {
    return this.chain("is", args);
  }
  in(...args: unknown[]) {
    return this.chain("in", args);
  }
  contains(...args: unknown[]) {
    return this.chain("contains", args);
  }
  overlaps(...args: unknown[]) {
    return this.chain("overlaps", args);
  }
  match(...args: unknown[]) {
    return this.chain("match", args);
  }
  not(...args: unknown[]) {
    return this.chain("not", args);
  }
  filter(...args: unknown[]) {
    return this.chain("filter", args);
  }
  or(...args: unknown[]) {
    return this.chain("or", args);
  }
  order(...args: unknown[]) {
    return this.chain("order", args);
  }
  limit(...args: unknown[]) {
    return this.chain("limit", args);
  }
  range(...args: unknown[]) {
    return this.chain("range", args);
  }
  single() {
    return this.chain("single", []);
  }
  maybeSingle() {
    return this.chain("maybeSingle", []);
  }
  select(...args: unknown[]) {
    return this.chain("select", args);
  }

  all(): Promise<Result<unknown[], DatabaseError>> {
    return allPages(async (from, to) => {
      // `range` replaces the offset, and each await sends the query again.
      this.chain("range", [from, to]);
      return this.settle(await this.builder) as Result<
        unknown[],
        DatabaseError
      >;
    });
  }

  then<A, B>(
    onfulfilled?:
      | ((value: Result<unknown, DatabaseError>) => A | PromiseLike<A>)
      | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null
  ): PromiseLike<A | B> {
    return this.builder
      .then((response) => this.settle(response))
      .then(onfulfilled, onrejected);
  }

  private settle(response: Response): Result<unknown, DatabaseError> {
    if (response.error) {
      return Result.err(
        toDatabaseError(response.error, {
          write: this.shape.write,
          from: "postgrest",
          status: response.status
        })
      );
    }
    if (this.shape.head) return Result.ok(response.count);
    if (this.shape.counted) {
      return Result.ok({ rows: response.data, count: response.count });
    }
    return Result.ok(response.data);
  }
}

class RelationBuilder {
  constructor(private readonly relation: Record<string, unknown>) {}

  select(columns = "*", options?: SelectOptions) {
    return new QueryBuilder(
      call(this.relation, "select", [columns, options]),
      readShape(options)
    );
  }
  insert(...args: unknown[]) {
    return new QueryBuilder(call(this.relation, "insert", args), WRITE);
  }
  upsert(...args: unknown[]) {
    return new QueryBuilder(call(this.relation, "upsert", args), WRITE);
  }
  update(...args: unknown[]) {
    return new QueryBuilder(call(this.relation, "update", args), WRITE);
  }
  delete() {
    return new QueryBuilder(call(this.relation, "delete", []), WRITE);
  }
}

/** The app's client over a Supabase client: RLS applies as it does to that client. */
export function database(client: SupabaseClient<Database>): DatabaseClient {
  const untyped = client as unknown as {
    from(relation: string): Record<string, unknown>;
    rpc(fn: string, args?: unknown, options?: SelectOptions): Builder;
  };
  const db = {
    from: (relation: string) => new RelationBuilder(untyped.from(relation)),
    rpc: (fn: string, args?: unknown, options?: SelectOptions) =>
      new QueryBuilder(untyped.rpc(fn, args, options), readShape(options))
  };
  // The one place the runtime meets its types: see the note above.
  return db as unknown as DatabaseClient;
}
