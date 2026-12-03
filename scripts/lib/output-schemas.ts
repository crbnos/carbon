// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * A reflected return type (`response-schema.ts`) as zod source, for the
 * generated operation facts. A row the database types already describe is
 * written as that row schema (`rows.customer`), a subset of one as a `.pick()`,
 * a row with joined fields as `.extend()`, and an enum as `enums.<name>`, so
 * the generated file reads like the schemas a person would write.
 */

import { z } from "zod";
import { enums, rows } from "../../packages/database/src/row-schemas";
import type { JsonSchema } from "./response-schema";

type Canonical = Record<string, unknown>;

/** JSON with keys in one order, so two equal schemas print the same. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v as object)
            .sort()
            .map((k) => [k, (v as Record<string, unknown>)[k]])
        )
      : v
  );
}

const JSON_TYPES = ["array", "boolean", "number", "object", "string"];

/**
 * One form for the reflected dialect and zod's: nullability as a flag, a
 * one-value `const` as an `enum`, the recursive `Json` union as unknown (`{}`),
 * descriptions and strictness dropped.
 */
export function canonical(schema: unknown): Canonical {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return {};
  const s = schema as JsonSchema;
  if ("const" in s) return canonical({ ...s, const: undefined, enum: [s.const] });
  if (Array.isArray(s.anyOf)) {
    const members = (s.anyOf as unknown[]).map(canonical);
    const values = members.filter((m) => m.type !== "null");
    const nullable = values.length < members.length ? { nullable: true } : {};
    if (values.length === 0) return { type: "null" };
    if (values.some((m) => Object.keys(m).length === 0)) return {};
    if (JSON_TYPES.every((t) => values.some((m) => m.type === t))) return {};
    if (values.length === 1) return { ...values[0], ...nullable };
    const sorted = values.map(stable).sort().map((m) => JSON.parse(m));
    return { anyOf: sorted, ...nullable };
  }
  const listed = [s.type ?? []].flat() as string[];
  const types = listed.filter((t) => t !== "null");
  const values = Array.isArray(s.enum) ? (s.enum as unknown[]) : undefined;
  const nullable = types.length < listed.length || !!values?.includes(null);
  if (types.length === 0) return listed.length ? { type: "null" } : {};
  if (types.length > 1) {
    return canonical({ anyOf: listed.map((type) => ({ ...s, type })) });
  }
  const out: Canonical = { type: types[0] };
  if (nullable) out.nullable = true;
  if (values) out.enum = values.filter((v) => v !== null).sort();
  if (out.type === "array") out.items = canonical(s.items);
  if (out.type === "object") {
    const properties = s.properties as Record<string, unknown> | undefined;
    if (properties && Object.keys(properties).length > 0) {
      const required = new Set((s.required as string[] | undefined) ?? []);
      out.properties = Object.fromEntries(
        Object.keys(properties)
          .sort()
          .map((k) => [
            k,
            {
              ...canonical(properties[k]),
              ...(required.has(k) ? {} : { optional: true })
            }
          ])
      );
    } else {
      const extra = s.additionalProperties;
      out.additional = extra && typeof extra === "object" ? canonical(extra) : {};
    }
  }
  return out;
}

const key = JSON.stringify;

/** The row schemas and enums, indexed for matching. */
interface Index {
  /** canonical row → its relation names, sorted. */
  whole: Map<string, string[]>;
  /** `field \0 canonical field` → the relations that have it. */
  fields: Map<string, string[]>;
  /** relation → its field count. */
  width: Map<string, number>;
  /** canonical enum values → the enum's name. */
  enumNames: Map<string, string>;
}

let built: Index | undefined;

function index(): Index {
  if (built) return built;
  const whole = new Map<string, string[]>();
  const fields = new Map<string, string[]>();
  const width = new Map<string, number>();
  for (const name of Object.keys(rows).sort()) {
    const schema = canonical(
      z.toJSONSchema(rows[name as keyof typeof rows], {
        io: "output",
        unrepresentable: "any"
      })
    );
    const props = (schema.properties ?? {}) as Record<string, Canonical>;
    width.set(name, Object.keys(props).length);
    const own = stable(schema);
    whole.set(own, [...(whole.get(own) ?? []), name]);
    for (const [field, value] of Object.entries(props)) {
      const at = `${field}\0${stable(value)}`;
      fields.set(at, [...(fields.get(at) ?? []), name]);
    }
  }
  const enumNames = new Map<string, string>();
  for (const [name, schema] of Object.entries(enums)) {
    const values = stable([...(schema.options as string[])].sort());
    if (!enumNames.has(values)) enumNames.set(values, name);
  }
  built = { whole, fields, width, enumNames };
  return built;
}

/** A field name as an object key: bare when it can be. */
const property = (name: string) =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? name : key(name);

/** A row schema by relation name. */
const rowRef = (name: string) =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? `rows.${name}` : `rows[${key(name)}]`;

/** The zod source of a canonical schema. */
function emit(schema: Canonical, depth: number): string {
  const nullable = schema.nullable ? ".nullable()" : "";
  const { nullable: _, ...shape } = schema;
  return `${emitShape(shape, depth)}${nullable}`;
}

function emitShape(schema: Canonical, depth: number): string {
  if (Object.keys(schema).length === 0) return "z.unknown()";
  if (Array.isArray(schema.anyOf)) {
    const members = (schema.anyOf as Canonical[]).map((m) => emit(m, depth + 1));
    return `z.union([${members.join(", ")}])`;
  }
  if (Array.isArray(schema.enum)) return emitEnum(schema.enum as unknown[]);
  switch (schema.type) {
    case "string":
    case "number":
    case "boolean":
    case "null":
      return `z.${schema.type}()`;
    case "array":
      return `z.array(${emit(schema.items as Canonical, depth)})`;
    case "object":
      return schema.properties
        ? emitObject(schema, depth)
        : `z.record(z.string(), ${emit(schema.additional as Canonical, depth)})`;
  }
  throw new Error(`output schemas: cannot write ${stable(schema)}`);
}

function emitEnum(values: unknown[]): string {
  if (values.every((v) => typeof v === "string")) {
    const name = index().enumNames.get(stable(values));
    if (name) return `enums.${name}`;
    return values.length === 1
      ? `z.literal(${key(values[0])})`
      : `z.enum([${values.map((v) => key(v)).join(", ")}])`;
  }
  const literals = values.map((v) => `z.literal(${key(v)})`);
  return literals.length === 1 ? literals[0]! : `z.union([${literals.join(", ")}])`;
}

/** The fields of an object, written one per line at `depth`. */
function fieldsOf(
  props: Record<string, Canonical>,
  names: string[],
  depth: number
): string {
  const pad = "  ".repeat(depth + 1);
  const lines = names.map((name) => {
    const { optional, ...value } = props[name]!;
    return `${pad}${property(name)}: ${emit(value, depth + 1)}${optional ? ".optional()" : ""},`;
  });
  return `{\n${lines.join("\n")}\n${"  ".repeat(depth)}}`;
}

/**
 * An object as a row schema when one matches: the whole row, a `.pick()` of
 * at least three of its fields, plus `.extend()` for fields it does not have
 * (an embedded join). The row that covers the most fields wins, then the
 * narrowest, then the first by name.
 */
function emitObject(schema: Canonical, depth: number): string {
  const { whole, fields, width } = index();
  const exact = whole.get(stable(schema));
  if (exact) return rowRef(exact[0]!);

  const props = schema.properties as Record<string, Canonical>;
  const names = Object.keys(props);
  const tally = new Map<string, number>();
  for (const name of names) {
    for (const relation of fields.get(`${name}\0${stable(props[name])}`) ?? []) {
      tally.set(relation, (tally.get(relation) ?? 0) + 1);
    }
  }
  let best: string | undefined;
  let count = 0;
  for (const [relation, n] of tally) {
    const better =
      n > count ||
      (n === count &&
        best !== undefined &&
        (width.get(relation)! < width.get(best)! ||
          (width.get(relation) === width.get(best) && relation < best)));
    if (better) [best, count] = [relation, n];
  }
  if (!best || count < 3) return `z.object(${fieldsOf(props, names, depth)})`;

  const matched = names.filter((name) =>
    fields.get(`${name}\0${stable(props[name])}`)?.includes(best)
  );
  const rest = names.filter((name) => !matched.includes(name));
  const base =
    matched.length === width.get(best)
      ? rowRef(best)
      : `${rowRef(best)}.pick({ ${matched.map((name) => `${property(name)}: true`).join(", ")} })`;
  return rest.length > 0 ? `${base}.extend(${fieldsOf(props, rest, depth)})` : base;
}

/** A reflected return type as zod source. */
export function outputSource(response: JsonSchema): string {
  return emit(canonical(response), 1);
}
