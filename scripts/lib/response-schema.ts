// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * A TypeScript type as a JSON Schema: a service function's input and its
 * response. Nothing declares a response — it is whatever `run` returns — and
 * supabase-js infers the SELECTED columns from the select string, so the
 * compiler already knows the exact row shape.
 */

import type { Node } from "typescript/ast";
import {
  type Checker,
  type LiteralType,
  SymbolFlags,
  type Type,
  TypeFlags,
  type UnionType
} from "typescript/sync";

export type JsonSchema = Record<string, unknown>;

/** A type is only meaningful to the checker that made it, at a place in the code. */
export interface TypeReader {
  checker: Checker;
  /** The node types are resolved against: a property's type depends on it. */
  at: Node;
}

const isNullish = (type: Type) =>
  (type.flags & (TypeFlags.Null | TypeFlags.Undefined)) !== 0;

/**
 * Rows are wide (40+ columns) and embeds nest, so an uncapped walk can emit a
 * megabyte for one operation. Depth 6 covers the deepest real select — a row, an
 * embedded array, an embed of that, and their columns — which is where PostgREST
 * embeds actually stop. Measured: 5 and 6 cost 1.6 MB and 1.7 MB against 1.6 MB at
 * 4, so the cap is not what the size hinges on; capping too SHALLOW is visible,
 * since a truncated branch renders as a column of nulls in the docs sample.
 */
const MAX_DEPTH = 6;
/** A guard against pathological types, not a real limit — real rows sit well under. */
const MAX_PROPERTIES = 120;

/**
 * Collections `JSON.stringify` writes as `{}` — their members are methods and
 * symbol-keyed slots, none of which reach the wire. Walking them emitted the
 * checker's per-program symbol ids (`__@toStringTag@75448`) as property names,
 * so an unrelated edit anywhere renumbered them and flipped the tool's digest.
 */
const JSON_OPAQUE_COLLECTIONS = new Set([
  "Map",
  "ReadonlyMap",
  "WeakMap",
  "Set",
  "ReadonlySet",
  "WeakSet"
]);

/**
 * Peel the layers between the declared return type and the payload a caller sees:
 * `Promise<PostgrestSingleResponse<T>>` and the hand-rolled
 * `Promise<{ data: T | null; error }>` both reduce to `T`.
 *
 * This mirrors the result readers (`unwrap`, `paged` in
 * `@carbon/api/service-tools.server`), which unwrap the Supabase result to its
 * `data` — so the schema describes what a caller receives, not the driver's
 * envelope.
 */
export function unwrapResponseType(type: Type, reader: TypeReader): Type {
  const { checker, at } = reader;
  let current = type;
  for (let i = 0; i < 5; i++) {
    const name = current.getSymbol()?.name ?? current.getAliasSymbol()?.name;
    const args = current.isTypeReference()
      ? checker.getTypeArguments(current)
      : [];

    if (
      (name === "Promise" || /^Postgrest\w*Response$/.test(name ?? "")) &&
      args.length > 0
    ) {
      current = args[0]!;
      continue;
    }

    // A better-result `Result` (`Ok<T, E> | Err<T, E>`), as a service
    // function gives: the `Ok`'s value, read as `data` is below.
    if (current.isUnionType()) {
      const ok = current
        .getTypes()
        .find((member) => member.getSymbol()?.name === "Ok");
      const value = ok?.getProperty("value");
      if (value) {
        current = stripNullish(checker.getTypeOfSymbolAtLocation(value, at));
        continue;
      }
    }

    // `{ data: T | null; error: ... }` — the shape services hand-roll.
    const data = current.getProperty("data");
    if (data && current.getProperty("error")) {
      current = stripNullish(checker.getTypeOfSymbolAtLocation(data, at));
      continue;
    }

    break;
  }
  return current;
}

function stripNullish(type: Type): Type {
  if (!type.isUnionType()) return type;
  const concrete = type.getTypes().filter((t) => !isNullish(t));
  return concrete.length === 1 ? concrete[0]! : type;
}

/**
 * Walk a TypeScript type into JSON Schema. `seen` carries every ancestor's type
 * id, so a self-referential type (a tree node, a row embedding its own table)
 * terminates instead of recursing forever.
 */
export function typeToJsonSchema(
  type: Type,
  reader: TypeReader,
  depth = 0,
  seen: ReadonlySet<number> = new Set(),
  /** For an INPUT: `undefined` means "may be left out", which `required`
   *  already says, so it is dropped instead of read as `null`. */
  undefinedIsAbsent = false
): JsonSchema {
  if (depth > MAX_DEPTH) return {};
  const { checker, at } = reader;
  const { flags } = type;

  if (flags & TypeFlags.StringLiteral) {
    return { type: "string", enum: [(type as LiteralType).value] };
  }
  if (flags & TypeFlags.NumberLiteral) {
    return { type: "number", enum: [(type as LiteralType).value] };
  }
  if (flags & TypeFlags.String) return { type: "string" };
  if (flags & TypeFlags.Number) return { type: "number" };
  if (flags & (TypeFlags.Boolean | TypeFlags.BooleanLiteral)) {
    return { type: "boolean" };
  }
  if (isNullish(type)) return { type: "null" };
  if (flags & (TypeFlags.Any | TypeFlags.Unknown)) return {};

  if (type.isUnionType()) {
    return unionToJsonSchema(type, reader, depth, seen, undefinedIsAbsent);
  }

  // An array, a readonly array and a tuple are all a list on the wire.
  if (checker.isArrayType(type) || type.isTupleType()) {
    const element = type.getNumberIndexType();
    return {
      type: "array",
      items: element
        ? typeToJsonSchema(element, reader, depth + 1, seen, undefinedIsAbsent)
        : {}
    };
  }

  if (flags & TypeFlags.Object) {
    const symbolName = type.getSymbol()?.name;
    if (symbolName && JSON_OPAQUE_COLLECTIONS.has(symbolName)) {
      return { type: "object" };
    }

    // Cycle: the type is already being expanded further up this branch.
    if (seen.has(type.id)) return { type: "object" };
    const nextSeen = new Set(seen).add(type.id);

    // `Record<K, V>` / any index signature. TypeScript reports these as an object
    // with ZERO NAMED PROPERTIES, so a plain property walk emits a bare
    // `{type:"object"}` and the map's value type is lost — that alone accounted for
    // 9 operations with no usable response, plus every Record nested inside one
    // that otherwise worked. `additionalProperties` is the JSON Schema equivalent,
    // and the docs SchemaTable already renders it as `Record<string, …>`.
    const indexValue = type.getStringIndexType() ?? type.getNumberIndexType();
    const additional = indexValue
      ? typeToJsonSchema(indexValue, reader, depth + 1, nextSeen, undefinedIsAbsent)
      : undefined;

    // Symbol-keyed members (`[Symbol.iterator]`, reported as `__@iterator@206`)
    // are dropped by JSON.stringify, and their names carry unstable checker ids.
    const properties = type
      .getProperties()
      .filter((property) => !property.name.startsWith("__@"));
    // A map with named keys too (a zod `looseObject`: its fields plus any
    // other key) publishes both; a bare map only its value type.
    if (properties.length === 0) {
      return additional
        ? { type: "object", additionalProperties: additional }
        : { type: "object" };
    }
    if (properties.length > MAX_PROPERTIES) return { type: "object" };

    const shape: Record<string, unknown> = {};
    const required: string[] = [];
    for (const property of properties) {
      shape[property.name] = typeToJsonSchema(
        checker.getTypeOfSymbolAtLocation(property, at),
        reader,
        depth + 1,
        nextSeen,
        undefinedIsAbsent
      );
      if (!(property.flags & SymbolFlags.Optional)) {
        required.push(property.name);
      }
    }

    const out: JsonSchema = { type: "object", properties: shape };
    if (required.length > 0) out.required = required;
    if (additional) out.additionalProperties = additional;
    return out;
  }

  return {};
}

function unionToJsonSchema(
  type: UnionType,
  reader: TypeReader,
  depth: number,
  seen: ReadonlySet<number>,
  undefinedIsAbsent: boolean
): JsonSchema {
  const members = type.getTypes();
  const concrete = members.filter((t) => !isNullish(t));
  const nullable = members.some(
    (t) =>
      t.flags & TypeFlags.Null ||
      (!undefinedIsAbsent && t.flags & TypeFlags.Undefined)
  );

  // A union of string literals is an enum — the single most useful thing this
  // reflection recovers, and invisible in a hand-written response example.
  if (concrete.length > 0 && concrete.every((t) => t.flags & TypeFlags.StringLiteral)) {
    const values = concrete.map((t) => (t as LiteralType).value);
    // A nullable enum lists null too: the input validator (`z.fromJSONSchema`)
    // checks `enum` as well as `type`, so without it null was refused.
    return nullable
      ? { type: ["string", "null"], enum: [...values, null] }
      : { type: "string", enum: values };
  }

  // `boolean` is internally `true | false`; keep it as one type.
  if (concrete.length > 0 && concrete.every((t) => t.flags & TypeFlags.BooleanLiteral)) {
    return { type: nullable ? ["boolean", "null"] : "boolean" };
  }

  if (concrete.length === 1) {
    const inner = typeToJsonSchema(
      concrete[0]!,
      reader,
      depth,
      seen,
      undefinedIsAbsent
    );
    if (nullable && typeof inner.type === "string") {
      return { ...inner, type: [inner.type, "null"] };
    }
    return inner;
  }

  // Dedupe: `boolean` is internally `true | false`, so a MIXED union (the `Json`
  // type is the common one — string | number | boolean | object | array) yields two
  // identical `{type:"boolean"}` members. The all-boolean shortcut above only fires
  // when every member is a boolean literal, so mixed unions need this.
  const anyOf = dedupe(
    concrete.map((t) =>
      typeToJsonSchema(t, reader, depth + 1, seen, undefinedIsAbsent)
    )
  );
  if (anyOf.length === 1 && !nullable) return anyOf[0]!;
  return nullable ? { anyOf: [...anyOf, { type: "null" }] } : { anyOf };
}

function dedupe(schemas: JsonSchema[]): JsonSchema[] {
  const seen = new Set<string>();
  const out: JsonSchema[] = [];
  for (const schema of schemas) {
    const key = JSON.stringify(schema);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(schema);
  }
  return out;
}
