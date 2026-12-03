// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The operation catalog, built from the service-function registry at runtime:
// one entry per `defineServiceFn` const with `publish` set. The HTTP router, the
// MCP tool list, the OpenAPI document and the committed manifest digest are
// views of this list. The name comes from the router; the input schema from
// the function's own zod validator; the classification from its permission;
// the title and description from the definition. What only the type checker
// knows (the output, whether it pages, where its ids come from) comes from
// the generated operation facts (`OperationFacts`).

import {
  ACTIONS,
  type AnyGate,
  type AnyOfGate,
  LEVELS,
  type Level,
  levelHolds,
  moduleOf,
  PAGES,
  type PageGate,
  pageById
} from "@carbon/database/access";
import { z } from "zod";
import type {
  Classification,
  ManifestEntry,
  PermissionAction,
  ToolPermission
} from "./manifest-types";
import { type RowSpec, readGate } from "./permissions";
import type { Publish, ServiceFn } from "./service-fn.server";

/** A published operation: a manifest entry with the function it dispatches to. */
export type Operation = ManifestEntry & {
  fn: ServiceFn<z.ZodType, unknown>;
  publish: Publish;
};

/**
 * What `pnpm generate:mcp` reflects of one operation's TYPE: its output (as a
 * zod schema, built on first use), whether it pages itself (`paged()`), and the
 * lists that hold the ids its inputs take.
 */
export type OperationFacts = {
  paginates?: true;
  lookups?: Record<string, string[]>;
  output?: () => z.ZodType;
};

/** A module namespace as `router.server.ts` exports it: service functions by const name. */
export type ServiceRegistry = Record<string, Record<string, unknown>>;

function isServiceFn(value: unknown): value is ServiceFn<z.ZodType, unknown> {
  return (
    typeof value === "function" &&
    "input" in value &&
    "rule" in value &&
    value.input instanceof z.ZodType
  );
}

type Entry = [page: string, level: string];
type Published = { published: ToolPermission; actions: PermissionAction[] };

const GATE_LEVELS: readonly string[] = LEVELS.filter(
  (level) => level !== "None"
);
const PAGE_ORDER = new Map(PAGES.map((page, i) => [page.id as string, i]));
const byRegistry = (a: string, b: string) =>
  (PAGE_ORDER.get(a) ?? 0) - (PAGE_ORDER.get(b) ?? 0);

/** `[page, level]` when the page is the registry's and the level a gate level; else throws. */
function checkedEntry(name: string, [page, level]: Entry): Entry {
  if (!pageById(page)) {
    throw new Error(
      `${name}: permission names a page of the registry ({ "inventory.receipts": "Edit" }), not ${page}`
    );
  }
  if (!GATE_LEVELS.includes(level)) {
    throw new Error(
      `${name}: permission.${page} must be one of ${GATE_LEVELS.join(", ")}`
    );
  }
  return [page, level];
}

const entriesOf = (gate: object) =>
  Object.entries(gate).filter(([, level]) => level !== undefined) as Entry[];

const actionsAt = (level: string) =>
  ACTIONS.filter((action) => levelHolds(level as Level, action));

/** A gate as the alternatives of which any one passes, each as its entries. */
function alternativesOf(gate: AnyGate): Entry[][] {
  const list =
    "anyOf" in gate ? gate.anyOf : Array.isArray(gate) ? gate : [gate];
  return (list as PageGate[]).map(entriesOf);
}

/** A rule that picks one page per call: every page its branches name, at one level. */
function publishChoice(
  name: string,
  kind: "anyOf" | "row",
  gates: Entry[][]
): Published {
  const levels = new Set<string>();
  const pages = new Set<string>();
  for (const gate of gates) {
    const [entry, ...more] = gate;
    if (!entry || more.length > 0) {
      throw new Error(
        `${name}: each branch of a published ${kind} rule names one page`
      );
    }
    const [page, level] = checkedEntry(name, entry);
    levels.add(level);
    pages.add(page);
  }
  const [level] = levels;
  if (!level || levels.size > 1) {
    throw new Error(
      `${name}: a published ${kind} rule names its pages at one level`
    );
  }
  const sorted = [...pages].sort(byRegistry);
  const by =
    kind === "row"
      ? [
          ...new Set(
            sorted.flatMap((page) => {
              const shared = pageById(page)?.where;
              return shared ? [`${shared.table}.${shared.column}`] : [];
            })
          )
        ]
      : [];
  const actions = actionsAt(level);
  const modules = new Set(sorted.map(moduleOf));
  const [module] = modules;
  const single = modules.size === 1 && module;
  return {
    published: {
      module: single ? module : null,
      actions: single ? actions : [],
      oneOf: { pages: sorted, level, by }
    },
    actions
  };
}

/**
 * Page gates, one for a plain rule or one per value of a keyed rule: the
 * module of their pages (with the pages a one-page read widens to, as
 * `readGate` checks it), the page when there is one, and every action their
 * levels hold. One gate over several modules publishes each page as `allOf`.
 */
function publishGates(name: string, gates: unknown[]): Published {
  if (!gates.length || !gates.every((g) => typeof g === "object" && g)) {
    throw new Error(
      `${name}: a published keyed permission names a page gate for every value`
    );
  }
  const entries = (gates as object[]).map((gate) =>
    entriesOf(gate).map((entry) => checkedEntry(name, entry))
  );
  const reads = entries.map((gate) =>
    alternativesOf(readGate(Object.fromEntries(gate) as PageGate) as AnyGate)
  );
  if (reads.length === 1 && reads[0]!.length > 1) {
    return publishChoice(name, "anyOf", reads[0]!);
  }

  const modules = new Set<string>();
  const pages = new Set<string>();
  const held = new Set<PermissionAction>();
  const add = (page: string) => {
    modules.add(moduleOf(page));
    pages.add(page);
  };
  for (const alternatives of reads) {
    if (alternatives.length < 2) continue;
    for (const [entry] of alternatives) if (entry) add(entry[0]);
  }
  for (const [page, level] of entries.flat()) {
    add(page);
    for (const action of actionsAt(level)) held.add(action);
  }
  const actions = ACTIONS.filter((action) => held.has(action));
  const [module] = modules;
  const [page] = pages;
  if (modules.size === 1 && module) {
    return {
      published: { module, ...(pages.size === 1 ? { page } : {}), actions },
      actions
    };
  }
  if (entries.length === 1) {
    const allOf = [...entries[0]!]
      .sort(([a], [b]) => byRegistry(a, b))
      .map(([page, level]) => ({ page, level }));
    return { published: { module: null, actions, allOf }, actions };
  }
  return { published: { module: null, actions: [] }, actions };
}

/**
 * The permission as the catalog publishes it, from the rule as written.
 * `"employee"` and `"authenticated"` publish no page; `"system"` cannot be
 * published. The generator classifies with this same function, so the two
 * cannot disagree.
 */
export function publishedPermission(name: string, rule: unknown): Published {
  if (rule === "employee" || rule === "authenticated") {
    return { published: { module: null, actions: [] }, actions: [] };
  }
  if (typeof rule !== "object" || rule === null) {
    throw new Error(
      `${name}: a published service function names its permission ({ "<page>": "<Level>" }), not ${String(rule)}`
    );
  }
  if ("anyOf" in rule) {
    return publishChoice(
      name,
      "anyOf",
      alternativesOf(readGate(rule as AnyOfGate))
    );
  }
  if ("row" in rule) {
    const { cases } = (rule as { row: RowSpec }).row;
    return publishChoice(
      name,
      "row",
      cases.map((c) => entriesOf(c.then))
    );
  }
  if ("by" in rule && "rules" in rule) {
    return publishGates(
      name,
      Object.values((rule as { rules: Record<string, unknown> }).rules)
    );
  }
  return publishGates(name, [rule]);
}

/** READ when only `view` is required, DESTRUCTIVE when anything is deleted, else WRITE. */
export function classify(
  name: string,
  publish: Publish,
  actions: PermissionAction[]
): Classification {
  if (publish === "destructive") return "DESTRUCTIVE";
  if (publish === "read") {
    const writes = actions.filter((action) => action !== "view");
    if (writes.length > 0) {
      throw new Error(
        `${name}: publish "read" on a permission that requires ${writes.join(", ")}; a READ is offered as safe to run unasked`
      );
    }
    return "READ";
  }
  if (actions.includes("delete")) return "DESTRUCTIVE";
  if (actions.length > 0 && actions.every((action) => action === "view")) {
    return "READ";
  }
  return "WRITE";
}

/**
 * The input's JSON Schema, from the zod validator, as a request is written:
 * an optional or defaulted field is not required, a `z.object` lists its
 * properties and nothing else (an unknown key is refused by the MCP before
 * dispatch), a `z.looseObject` carries `additionalProperties`. Field
 * descriptions are the validator's `.describe()` texts.
 */
export function inputJsonSchema(input: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...schema } = z.toJSONSchema(input, {
    io: "input",
    unrepresentable: "any"
  }) as Record<string, unknown>;
  return schema;
}

/**
 * `GenericQueryFilters.filters` (`apps/erp/app/utils/query.ts`): what a paged
 * list read takes beside `limit` and `offset`. Published here and by the
 * generator from the one definition.
 */
export const GENERIC_FILTERS_SCHEMA: Record<string, unknown> = {
  type: "array",
  description:
    "Narrows the list: each filter names a column of the query the list is read from, usually one of the returned fields (a view may name its source columns differently). `in` and `contains` take a comma-separated list, `between` takes `from,to`.",
  items: {
    type: "object",
    properties: {
      column: { type: "string" },
      operator: {
        type: "string",
        enum: [
          "between",
          "contains",
          "eq",
          "gt",
          "gte",
          "in",
          "lt",
          "lte",
          "neq",
          "startsWith"
        ]
      },
      value: { type: "string" }
    },
    required: ["column", "operator", "value"]
  }
};

/** `GenericQueryFilters.sorts`. */
export const GENERIC_SORTS_SCHEMA: Record<string, unknown> = {
  type: "array",
  description:
    "Orders the list by columns of the query it is read from, first to last.",
  items: {
    type: "object",
    properties: {
      sortBy: { type: "string" },
      sortAsc: { type: "boolean" }
    },
    required: ["sortBy", "sortAsc"]
  }
};

/**
 * A paged list read's input also takes `filters` and `sorts`: the building
 * block applies them through `setGenericQueryFilters`, which the loose input
 * lets through unnamed. Published so `describe_tool` and the API document
 * list them (every paged read of the generated manifest had them).
 */
function withListFilters(
  schema: Record<string, unknown>,
  paginates: boolean
): Record<string, unknown> {
  const properties = schema.properties as Record<string, unknown> | undefined;
  if (!paginates || !properties || schema.additionalProperties === undefined) {
    return schema;
  }
  properties.filters ??= GENERIC_FILTERS_SCHEMA;
  properties.sorts ??= GENERIC_SORTS_SCHEMA;
  return schema;
}

/**
 * The response JSON Schema of a declared `output`, as the API sends it. The
 * row schemas' `meta` (`table`, `view`) and zod's `additionalProperties: false`
 * are stripped: they describe the source, not the wire.
 */
export function outputJsonSchema(output: z.ZodType): Record<string, unknown> {
  const schema = z.toJSONSchema(output, {
    io: "output",
    unrepresentable: "any"
  }) as Record<string, unknown>;
  // Walks schema nodes only: a `properties` map's keys are field names, and a
  // field may well be called `table` or `view`.
  const strip = (node: unknown): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const record = node as Record<string, unknown>;
    delete record.$schema;
    delete record.table;
    delete record.view;
    if (record.additionalProperties === false) {
      delete record.additionalProperties;
    }
    strip(record.items);
    strip(record.additionalProperties);
    for (const member of (record.anyOf as unknown[] | undefined) ?? []) {
      strip(member);
    }
    for (const member of (record.prefixItems as unknown[] | undefined) ?? []) {
      strip(member);
    }
    const properties = record.properties as Record<string, unknown> | undefined;
    if (properties) for (const value of Object.values(properties)) strip(value);
  };
  strip(schema);
  return schema;
}

/** The sentence a looked-up field gets: `See sales_getCustomersList.` */
export function lookupSentence(lookups: string[]): string {
  const names =
    lookups.length > 1
      ? `${lookups.slice(0, -1).join(", ")} or ${lookups[lookups.length - 1]}`
      : lookups[0];
  return `See ${names}.`;
}

/** Appends each looked-up field's `See …` sentence to its description. */
function withLookupSentences(
  schema: Record<string, unknown>,
  lookups: Record<string, string[]> | undefined
): Record<string, unknown> {
  const properties = schema.properties as
    | Record<string, Record<string, unknown>>
    | undefined;
  if (!lookups || !properties) return schema;
  for (const [field, names] of Object.entries(lookups)) {
    const property = properties[field];
    if (!property) continue;
    const sentence = lookupSentence(names);
    const description = property.description;
    property.description =
      typeof description === "string" && description.trim()
        ? `${description.trim().replace(/\.?$/, ".")} ${sentence}`
        : sentence;
  }
  return schema;
}

/** The operation's description: the title as a sentence, then the prose. */
export function operationDescription(
  title: string,
  description: string | undefined
): string {
  const sentence = /[.!?]$/.test(title) ? title : `${title}.`;
  return description ? `${sentence}\n\n${description}` : sentence;
}

/**
 * Every published operation of a registry, in router order, with its
 * generated facts. Throws on a definition that cannot be published (no title,
 * a system permission, a `"read"` that writes), so a bad definition fails the
 * first boot rather than a caller's request. An operation the facts do not
 * name yet (`pnpm generate:mcp` not run) publishes no output and no lookups;
 * CI fails on the stale file.
 */
export function buildOperationCatalog(
  registry: ServiceRegistry,
  facts: Readonly<Record<string, OperationFacts>> = {}
): Operation[] {
  const operations: Operation[] = [];
  for (const [module, namespace] of Object.entries(registry)) {
    if (typeof namespace !== "object" || namespace === null) continue;
    for (const [constName, value] of Object.entries(namespace)) {
      if (!isServiceFn(value) || value.publish === undefined) continue;
      const name = `${module}_${constName}`;
      const title = value.title?.trim();
      if (!title) {
        throw new Error(`${name}: a published service function needs a title`);
      }
      const { published, actions } = publishedPermission(name, value.rule);
      const { paginates = false, lookups, output } = facts[name] ?? {};
      const input = value.input;
      let schema: Record<string, unknown> | undefined;
      let responseSchema: Record<string, unknown> | undefined;
      const operation = {
        name,
        module,
        classification: classify(name, value.publish, actions),
        title,
        description: operationDescription(title, value.description?.trim()),
        permission: published,
        paginates,
        ...(lookups ? { lookups } : {}),
        serviceFn: { path: [module, constName] },
        fn: value,
        publish: value.publish
      } as Operation;
      // Lazy: about 1,900 conversions, and nothing needs them before the
      // first OpenAPI render or MCP describe.
      Object.defineProperty(operation, "schema", {
        enumerable: true,
        get: () =>
          (schema ??= withLookupSentences(
            withListFilters(inputJsonSchema(input), paginates),
            lookups
          ))
      });
      Object.defineProperty(operation, "responseSchema", {
        enumerable: true,
        get: () =>
          output ? (responseSchema ??= outputJsonSchema(output())) : undefined
      });
      operations.push(operation);
    }
  }
  return operations;
}
