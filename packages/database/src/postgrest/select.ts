// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The row a PostgREST select string returns, read from the generated schema.
//
// postgrest-js types the same thing, but it resolves every embed by scanning
// the foreign keys of the whole schema, about 11,000 type instantiations per
// query. Here each relation's incoming foreign keys are indexed once per
// program (`IncomingOf`), and a query costs a few hundred.
//
// Supported, because the code uses it: `*`, columns, `alias:column`, embeds
// by table, foreign key name or foreign key column (`rel(…)`, `rel!fk(…)`,
// `alias:fkColumn(…)`), `!inner` and `!left`, spreads (`...rel(…)`) and
// nesting. Anything else is a `SelectError` that names the problem.

import type { Database } from "../types.ts";

type Public = Database["public"];
type Tables = Public["Tables"];
type Views = Public["Views"];

/** A table or view in the public schema. */
export type RelationName = (keyof Tables | keyof Views) & string;

type RelationOf<T> = T extends keyof Tables
  ? Tables[T]
  : T extends keyof Views
    ? Views[T]
    : never;

/** The row type of a table or view. */
export type RowOf<T> = RelationOf<T> extends { Row: infer R } ? R : never;

type ForeignKey = {
  foreignKeyName: string;
  columns: readonly string[];
  isOneToOne?: boolean;
  referencedRelation: string;
};

type OutgoingOf<T> =
  RelationOf<T> extends {
    Relationships: infer F extends readonly unknown[];
  }
    ? Extract<F[number], ForeignKey>
    : never;

// Every foreign key that points at T, with the relation it comes from. The
// checker caches it per T, so the schema is scanned once per target.
type IncomingOf<T> = {
  [S in RelationName]: OutgoingOf<S> extends infer F
    ? F extends ForeignKey & { referencedRelation: T }
      ? { from: S; key: F }
      : never
    : never;
}[RelationName];

/** In place of a value the select string cannot produce, with the reason. */
export type SelectError<Message extends string> = {
  readonly selectError: Message;
};

type Whitespace = " " | "\n" | "\t" | "\r";
type Trim<S extends string> = S extends `${Whitespace}${infer R}`
  ? Trim<R>
  : S extends `${infer R}${Whitespace}`
    ? Trim<R>
    : S;

// Split on top-level commas: commas inside an embed's parentheses stay.
type Split<
  S extends string,
  Depth extends 0[] = [],
  Current extends string = "",
  Out extends string[] = []
> = S extends `${infer C}${infer Rest}`
  ? C extends "("
    ? Split<Rest, [...Depth, 0], `${Current}${C}`, Out>
    : C extends ")"
      ? Split<
          Rest,
          Depth extends [0, ...infer D extends 0[]] ? D : [],
          `${Current}${C}`,
          Out
        >
      : C extends ","
        ? Depth extends []
          ? Split<Rest, [], "", [...Out, Current]>
          : Split<Rest, Depth, `${Current}${C}`, Out>
        : Split<Rest, Depth, `${Current}${C}`, Out>
  : [...Out, Current];

type Head = { name: string; hint: string; inner: boolean };

// `rel`, `rel!hint`, `rel!inner`, `rel!left`, `rel!hint!inner`, `rel!hint!left`.
type ParseHead<S extends string> = S extends `${infer N}!${infer Rest}`
  ? Rest extends `${infer A}!${infer B}`
    ? { name: N; hint: A; inner: B extends "inner" ? true : false }
    : Rest extends "inner"
      ? { name: N; hint: ""; inner: true }
      : Rest extends "left"
        ? { name: N; hint: ""; inner: false }
        : { name: N; hint: Rest; inner: false }
  : { name: S; hint: ""; inner: false };

type NotNull<
  R,
  Columns extends readonly string[]
> = Columns[number] extends keyof R
  ? null extends R[Columns[number]]
    ? false
    : true
  : false;

type Target = { to: string; many: boolean; nullable: boolean };

// Every way `name!hint` reaches another relation from T: an outgoing key to
// that relation (or on that column), or an incoming key from it.
type Targets<T extends string, N extends string, H extends string> =
  | (OutgoingOf<T> extends infer F
      ? F extends ForeignKey
        ? (
            F["referencedRelation"] extends N
              ? true
              : F["columns"] extends readonly [N]
                ? true
                : false
          ) extends true
          ? H extends "" | F["foreignKeyName"] | F["columns"][0]
            ? {
                to: F["referencedRelation"];
                many: false;
                nullable: NotNull<RowOf<T>, F["columns"]> extends true
                  ? false
                  : true;
              }
            : never
          : never
        : never
      : never)
  | (IncomingOf<T> extends infer I
      ? I extends {
          from: infer S extends string;
          key: infer F extends ForeignKey;
        }
        ? S extends N
          ? H extends "" | F["foreignKeyName"] | F["columns"][0]
            ? {
                to: S;
                many: F["isOneToOne"] extends true ? false : true;
                nullable: true;
              }
            : never
          : never
        : never
      : never);

type IsUnion<U, A = U> = U extends unknown
  ? [A] extends [U]
    ? false
    : true
  : never;

// A foreign key on a table is repeated for every view built over the table
// it references. Reached through its column or its name, it means the table.
type PreferTables<C> = [Extract<C, { to: keyof Tables }>] extends [never]
  ? C
  : Extract<C, { to: keyof Tables }>;

type Resolved<T extends string, H extends Head> = PreferTables<
  Targets<T, H["name"], H["hint"]>
>;

type Embed<T extends string, H extends Head, Inner extends string> = [
  Resolved<T, H>
] extends [never]
  ? SelectError<`no relation "${H["name"]}" from "${T}"`>
  : true extends IsUnion<Resolved<T, H>>
    ? SelectError<`"${H["name"]}" is ambiguous from "${T}": add a !hint`>
    : Resolved<T, H> extends infer E extends Target
      ? E["many"] extends true
        ? Fields<E["to"], Inner>[]
        : H["inner"] extends true
          ? Fields<E["to"], Inner>
          : E["nullable"] extends true
            ? Fields<E["to"], Inner> | null
            : Fields<E["to"], Inner>
      : never;

// `count` with no such column is PostgREST's aggregate: the number of rows.
type Column<T extends string, R, C extends string> = C extends keyof R
  ? R[C]
  : C extends "count" | "count()"
    ? number
    : SelectError<`no column "${C}" on "${T}"`>;

// The value one field selects: an embed or a column.
type Value<
  T extends string,
  R,
  F extends string
> = F extends `${infer H}(${infer Inner})`
  ? Embed<T, ParseHead<Trim<H>>, Inner>
  : Column<T, R, F>;

// A spread lifts the embed's fields into the row: each one nullable when the
// embed may be missing, and a list when the embed is.
// The tuples keep `X | null` whole: a bare conditional would split it.
type Spread<V> = [V] extends [SelectError<string>]
  ? V
  : [V] extends [(infer X)[]]
    ? { [K in keyof X]: X[K][] }
    : null extends V
      ? { [K in keyof NonNullable<V>]: NonNullable<V>[K] | null }
      : V;

// An embed is read up to its first parenthesis, so an alias inside it
// (`rel(*, a:b(c))`) is not taken for the embed's own.
type Field<T extends string, R, F extends string> = F extends "*"
  ? R
  : F extends `...${infer E}`
    ? Spread<Value<T, R, Trim<E>>>
    : F extends `${infer Before}(${infer Inner})`
      ? Before extends `${infer Alias}:${infer H}`
        ? { [K in Trim<Alias>]: Embed<T, ParseHead<Trim<H>>, Inner> }
        : {
            [K in ParseHead<Trim<Before>>["name"]]: Embed<
              T,
              ParseHead<Trim<Before>>,
              Inner
            >;
          }
      : F extends `${infer Alias}:${infer C}`
        ? { [K in Trim<Alias>]: Column<T, R, Trim<C>> }
        : { [K in F]: Column<T, R, F> };

type Merge<Parts extends unknown[], Acc = unknown> = Parts extends [
  infer P,
  ...infer Rest
]
  ? Merge<Rest, Acc & P>
  : { [K in keyof Acc]: Acc[K] };

type FieldsOf<T extends string, R, Parts extends string[]> = {
  [I in keyof Parts]: Field<T, R, Trim<Parts[I]>>;
};

/**
 * The row `select(S)` returns from relation T. `R` is the row the columns
 * come from: T's own, or an RPC's.
 */
export type Fields<T extends string, S extends string, R = RowOf<T>> = Merge<
  FieldsOf<T, R, Split<Trim<S>>>
>;
