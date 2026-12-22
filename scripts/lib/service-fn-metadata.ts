// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Manifest entries for the service functions (`defineServiceFn`) that the ERP
 * router publishes. The router (`apps/erp/app/modules/router.server.ts`) is the
 * source: a leaf is published when its TSDoc carries `@mcp`. The summary line
 * is the title, `@remarks` the description, and `@mcp read`, `@mcp write` or
 * `@mcp destructive` overrides the classification. Input and response schemas
 * come from the leaf's TYPE, through the same reflection the legacy tools use.
 */

import type {
  Classification,
  ManifestEntry,
  PermissionAction,
  ToolPermission
} from "../../packages/api/src/manifest-types";
import { readGate } from "../../packages/api/src/permissions";
import {
  ACTIONS,
  type AnyGate,
  type AnyOfGate,
  type Level,
  LEVELS,
  levelHolds,
  moduleOf,
  PAGES,
  type PageGate,
  pageById,
  tableReadGate
} from "../../packages/database/src/access";
import {
  type CallExpression,
  formatSyntaxKind,
  getTextOfJSDocComment,
  isArrayLiteralExpression,
  isAsExpression,
  isCallExpression,
  isIdentifier,
  isInterfaceDeclaration,
  isJSDoc,
  isJSDocParameterTag,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSourceFile,
  isStringLiteral,
  isTypeAliasDeclaration,
  isVariableDeclaration,
  type Node,
  type ObjectLiteralExpression,
  type VariableDeclaration
} from "typescript/ast";
import {
  type Checker,
  type Program,
  type Symbol as TsSymbol,
  type Type,
  TypeFlags
} from "typescript/sync";
import { appliesGenericFilters, inputFieldDescriptions } from "./input-docs";
import { canonicalJson } from "./manifest-digest";
import {
  checkerOf,
  declarationOf,
  definitionOf,
  propertyOf,
  ROUTER_FILE,
  unaliased,
  valueOf
} from "./program";
import {
  type JsonSchema,
  typeToJsonSchema,
  unwrapResponseType
} from "./response-schema";

const GATE_LEVELS: readonly string[] = LEVELS.filter(
  (level) => level !== "None"
);

/** A property's name as written: `"inventory.receipts"` or `documents`. */
function literalName(entry: Node): string | undefined {
  if (!isPropertyAssignment(entry)) return undefined;
  const { name } = entry;
  return isStringLiteral(name) || isIdentifier(name) ? name.text : undefined;
}

/** `GenericQueryFilters.filters` (`apps/erp/app/utils/query.ts`). */
const GENERIC_FILTERS_SCHEMA: JsonSchema = {
  type: "array",
  description:
    "Narrows the list: each filter compares one returned field. `in` and `contains` take a comma-separated list, `between` takes `from,to`.",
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
const GENERIC_SORTS_SCHEMA: JsonSchema = {
  type: "array",
  description: "Orders the list by returned fields, first to last.",
  items: {
    type: "object",
    properties: {
      sortBy: { type: "string" },
      sortAsc: { type: "boolean" }
    },
    required: ["sortBy", "sortAsc"]
  }
};

export interface ServiceFnLeaf {
  path: string[];
  declaration: VariableDeclaration;
  call: CallExpression;
}

function defineCall(declaration: VariableDeclaration): CallExpression | null {
  const init = declaration.initializer;
  return init &&
    isCallExpression(init) &&
    init.expression.getText() === "defineServiceFn"
    ? init
    : null;
}

/** Every `defineServiceFn` leaf of the router, with its path. */
export function routerLeaves(
  program: Program,
  routerFile = ROUTER_FILE
): ServiceFnLeaf[] {
  const checker = checkerOf(program);
  const file = program.getSourceFile(routerFile);
  const module = file && checker.getSymbolAtLocation(file);
  const router =
    module &&
    checker.getExportsOfModule(module).find((symbol) => symbol.name === "router");
  const root = declarationOf(router, isVariableDeclaration)?.initializer;
  if (!root || !isObjectLiteralExpression(root)) {
    throw new Error(`${routerFile}: \`router\` must be an object literal`);
  }

  const leaves: ServiceFnLeaf[] = [];
  const walk = (node: ObjectLiteralExpression, at: string[]) => {
    for (const property of node.properties) {
      let symbol: TsSymbol | undefined;
      let value: Node | undefined;
      if (isShorthandPropertyAssignment(property)) {
        // The name's own symbol is the property; the value is what it names.
        symbol = checker.getShorthandAssignmentValueSymbol(property);
      } else if (isPropertyAssignment(property)) {
        value = property.initializer;
        if (isIdentifier(value)) symbol = checker.getSymbolAtLocation(value);
      } else {
        throw new Error(
          `${property.getSourceFile().fileName}: a router entry must be a property, not ${formatSyntaxKind(property.kind)}`
        );
      }

      const path = [...at, property.name.getText()];
      if (value && isObjectLiteralExpression(value)) {
        walk(value, path);
        continue;
      }
      // `import * as sales from "./sales/sales.server"`: the module's API is
      // every service function the file exports, under its own name.
      const named = unaliased(program, symbol);
      const moduleFile = declarationOf(named, isSourceFile);
      if (named && moduleFile) {
        for (const exported of checker.getExportsOfModule(named)) {
          const { name } = exported;
          const target = unaliased(program, exported);
          const declaration = declarationOf(target, isVariableDeclaration);
          if (
            !declaration &&
            (declarationOf(target, isTypeAliasDeclaration) ||
              declarationOf(target, isInterfaceDeclaration))
          ) {
            continue;
          }
          const call = declaration && defineCall(declaration);
          if (!call) {
            throw new Error(
              `${moduleFile.fileName}: export ${name} is not a defineServiceFn (a server file exports only service functions)`
            );
          }
          leaves.push({ path: [...path, name], declaration, call });
        }
        continue;
      }
      const declaration = declarationOf(named, isVariableDeclaration);
      const init = declaration?.initializer;
      if (!declaration || !init) {
        throw new Error(
          `router.${path.join(".")}: cannot find the declaration it names`
        );
      }
      const call = defineCall(declaration);
      if (call) {
        leaves.push({ path, declaration, call });
      } else if (isObjectLiteralExpression(init)) {
        walk(init, path);
      } else {
        throw new Error(
          `router.${path.join(".")}: must be a namespace object or a defineServiceFn`
        );
      }
    }
  };
  walk(root, []);
  return leaves;
}

export interface LeafDocs {
  title: string;
  description: string;
  /** `@param name - text`: published on the input field of that name. */
  params: Record<string, string>;
  published: boolean;
  destructive: boolean;
  /** `@mcp read`: changes nothing, whatever its permission names. */
  read: boolean;
  /** `@mcp write`: changes something although its permission is View alone. */
  write: boolean;
}

/** The leaf's TSDoc: the summary, `@remarks`, and `@mcp [read|write|destructive]`. */
export function leafDocs(leaf: ServiceFnLeaf): LeafDocs {
  const where = `router.${leaf.path.join(".")}`;
  const doc = leaf.declaration.parent.parent.jsDoc?.filter(isJSDoc).at(-1);
  const summary =
    getTextOfJSDocComment(doc?.comment)?.trim().split(/\n\s*\n/)[0] ?? "";
  const title = summary.replace(/\s+/g, " ").replace(/\.$/, "");
  const tags = doc?.tags ?? [];
  const text = (name: string) => {
    const tag = tags.find((candidate) => candidate.tagName.text === name);
    return getTextOfJSDocComment(tag?.comment)?.trim();
  };
  const remarks = text("remarks");
  const returns = text("returns");
  const params: Record<string, string> = {};
  for (const tag of tags) {
    if (!isJSDocParameterTag(tag)) continue;
    const description = getTextOfJSDocComment(tag.comment)
      ?.replace(/^\s*-\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!description) throw new Error(`${where}: @param needs a name and a text`);
    params[tag.name.getText()] = description;
  }
  const mcp = tags.filter((tag) => tag.tagName.text === "mcp");
  if (mcp.length > 1) throw new Error(`${where}: more than one @mcp tag`);
  const modifier = getTextOfJSDocComment(mcp[0]?.comment)?.trim() ?? "";
  if (!["", "read", "write", "destructive"].includes(modifier)) {
    throw new Error(
      `${where}: @mcp takes nothing, "read", "write" or "destructive", not "${modifier}"`
    );
  }
  if (mcp.length > 0 && !title) {
    throw new Error(`${where}: a published service function needs a summary`);
  }
  // A summary someone cut short: it is the tool's title and description.
  if (
    /(…|\.\.\.)$/.test(title) ||
    (title.match(/`/g)?.length ?? 0) % 2 === 1 ||
    (title.match(/\(/g)?.length ?? 0) !== (title.match(/\)/g)?.length ?? 0)
  ) {
    throw new Error(`${where}: the summary is cut off: "${title}"`);
  }
  const sentence = title ? `${title}.` : "";
  const parts = [sentence, remarks, returns ? `Returns ${returns}` : ""];
  return {
    title,
    description: parts.filter(Boolean).join("\n\n"),
    params,
    published: mcp.length > 0,
    destructive: modifier === "destructive",
    read: modifier === "read",
    write: modifier === "write"
  };
}

function stringsOf(node: Node | undefined): string[] | null {
  if (!node) return null;
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))
    return [node.text];
  if (isArrayLiteralExpression(node)) {
    const values = node.elements.map((element) => stringsOf(element));
    return values.every((v) => v?.length === 1)
      ? values.map((v) => v![0]!)
      : null;
  }
  return null;
}

/**
 * The permission's object literal: written in place, or a constant it names
 * (`service.closeJobPermission`, the one a ported posting body shares with
 * its callers), through `satisfies` / `as const`.
 */
function permissionLiteral(
  program: Program,
  node: Node | undefined
): Node | undefined {
  let current = node;
  for (let hops = 0; current && hops < 8; hops++) {
    if (isSatisfiesExpression(current) || isAsExpression(current)) {
      current = current.expression;
      continue;
    }
    if (isIdentifier(current) || isPropertyAccessExpression(current)) {
      const name: Node = isIdentifier(current) ? current : current.name;
      const declaration = definitionOf(program, name);
      // `Permissions.Sales.Quotes.Edit` names no variable: its gate is its type.
      if (!declaration || !isVariableDeclaration(declaration)) return current;
      current = declaration.initializer;
      continue;
    }
    return current;
  }
  return current;
}

/** A union's members, or the type itself. */
function membersOf(type: Type): readonly Type[] {
  return type.isUnionType() ? type.getTypes() : [type];
}

/** The page gates a type lists: one object per gate, each `{ page: level }`. */
function gatesOfType(
  checker: Checker,
  type: Type,
  at: Node
): [string, string][][] {
  return membersOf(type).map((gate) =>
    gate.getProperties().flatMap((property) => {
      const level = checker
        .getTypeOfSymbolAtLocation(property, at)
        .getNonNullableType();
      // An array literal's union gives each member the others' keys as `?: undefined`.
      if (level.flags & (TypeFlags.Never | TypeFlags.Undefined)) return [];
      return [
        [property.name, level.isStringLiteralType() ? level.value : ""] as [
          string,
          string
        ]
      ];
    })
  );
}

/**
 * An `anyOf` or row rule, read off its TYPE: a helper call
 * (`itemRule("Edit", { id: "itemId" })`) and a constant read like a literal.
 * The gates are each branch's `then` (a row rule) or entry (`anyOf`).
 */
function choiceGates(
  checker: Checker,
  node: Node
): { kind: "anyOf" | "row"; gates: [string, string][][] } | null {
  const propertyType = (type: Type | undefined, name: string) => {
    const property = type?.getProperty(name);
    return property && checker.getTypeOfSymbolAtLocation(property, node);
  };
  const type = checker.getTypeAtLocation(node);
  // `Permissions.some(...)`: a list, any one of whose gates passes.
  if (checker.isArrayType(type) || type.isTupleType()) {
    const entry = type.getNumberIndexType();
    return { kind: "anyOf", gates: entry ? gatesOfType(checker, entry, node) : [] };
  }
  const anyOf = propertyType(type, "anyOf");
  if (anyOf) {
    const entry = anyOf.getNumberIndexType();
    return { kind: "anyOf", gates: entry ? gatesOfType(checker, entry, node) : [] };
  }
  const row = propertyType(type, "row");
  if (!row) return null;
  const rowCase = propertyType(row, "cases")?.getNumberIndexType();
  const gates = rowCase
    ? membersOf(rowCase).flatMap((member) => {
        const then = propertyType(member, "then");
        return then ? gatesOfType(checker, then, node) : [];
      })
    : [];
  return { kind: "row", gates };
}

/**
 * The gate of `tableReadGate("<table>")`, or null for any other permission.
 * Its pages are the table's RLS readers, which only the registry knows, so
 * the reader calls it; keyed on the call's name, as `defineServiceFn` is.
 */
function tableReadGateOf(where: string, node: Node): AnyOfGate | null {
  if (
    !isCallExpression(node) ||
    node.expression.getText() !== "tableReadGate"
  ) {
    return null;
  }
  const [table, ...more] = node.arguments;
  if (!table || more.length > 0 || !isStringLiteral(table)) {
    throw new Error(
      `${where}: tableReadGate names its table as a string literal, not ${node.getText()}`
    );
  }
  const gate = tableReadGate(table.text);
  if (gate.anyOf.length === 0) {
    throw new Error(`${where}: no page reads ${table.text}`);
  }
  return gate;
}

/**
 * A rule that picks one page per call, as the manifest publishes it: every
 * page its branches name at one level, and what picks (`item.type`).
 */
function publishChoice(
  where: string,
  { kind, gates }: { kind: "anyOf" | "row"; gates: [string, string][][] }
): { permission: ToolPermission; actions: PermissionAction[] } {
  const levels = new Set<string>();
  const pages: string[] = [];
  for (const gate of gates) {
    const [entry, ...more] = gate;
    if (!entry || more.length > 0) {
      throw new Error(
        `${where}: each branch of a published ${kind} rule names one page`
      );
    }
    const [page, level] = checkedEntry(where, entry);
    levels.add(level);
    if (!pages.includes(page)) pages.push(page);
  }
  const [level] = levels;
  if (!level || levels.size > 1) {
    throw new Error(
      `${where}: a published ${kind} rule names its pages at one level`
    );
  }
  // Registry order: a union's member order moves with the checker's type ids.
  const order = PAGES.map((page) => page.id as string);
  pages.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const by =
    kind === "row"
      ? [
          ...new Set(
            pages.flatMap((page) => {
              const shared = pageById(page)?.where;
              return shared ? [`${shared.table}.${shared.column}`] : [];
            })
          )
        ]
      : [];
  const actions = ACTIONS.filter((action) =>
    levelHolds(level as Level, action)
  );
  const modules = new Set(pages.map(moduleOf));
  const [module] = modules;
  return {
    permission: {
      module: modules.size === 1 && module ? module : null,
      actions: modules.size === 1 ? actions : [],
      oneOf: { pages, level, by }
    },
    actions
  };
}

/**
 * The API gate's view of the declared permission: the module of its pages,
 * the page when the gate names one, and every action its levels hold. A gate
 * of several pages also publishes each page and level as `allOf` (module
 * `null` when they are in several modules); a keyed rule over several modules
 * publishes module `null` alone.
 * `"employee"` (any employee of the company) and `"authenticated"` (any caller
 * signed in) publish no page. A keyed rule publishes every
 * page its rules name; an `anyOf` or row rule also publishes them as `oneOf`,
 * and `tableReadGate("<table>")` the table's RLS readers the same way.
 * `"system"` is refused.
 */
export function leafPermission(
  program: Program,
  leaf: ServiceFnLeaf
): {
  permission: ToolPermission;
  actions: PermissionAction[];
} {
  const where = `router.${leaf.path.join(".")}`;
  const definition = leaf.call.arguments[0];
  const value = permissionLiteral(
    program,
    definition && isObjectLiteralExpression(definition)
      ? valueOf(definition, "permission")
      : undefined
  );
  if (!value) throw new Error(`${where}: no literal \`permission\``);

  // `"employee"`: any employee of the company, or a key holding some grant
  // there (`admits`). No page to publish.
  if (
    isStringLiteral(value) &&
    (value.text === "employee" || value.text === "authenticated")
  ) {
    return { permission: { module: null, actions: [] }, actions: [] };
  }

  const exact = tableReadGateOf(where, value);
  if (exact)
    return publishChoice(where, {
      kind: "anyOf",
      gates: alternativesOf(exact)
    });

  const choice = choiceGates(checkerOf(program), value);
  if (choice)
    return publishChoice(
      where,
      choice.kind === "anyOf"
        ? {
            kind: "anyOf",
            gates: alternativesOf(
              readGate({ anyOf: choice.gates.map(asGate) })
            )
          }
        : choice
    );

  // A keyed rule publishes every page its rules name: the gate picks one
  // rule by the input, the manifest describes them all.
  const keyed = isObjectLiteralExpression(value) && !!propertyOf(value, "by");
  let gates: Node[] = [value];
  if (keyed) {
    const literal = permissionLiteral(program, valueOf(value, "rules"));
    const values =
      literal && isObjectLiteralExpression(literal)
        ? literal.properties.map((rule) =>
            isPropertyAssignment(rule)
              ? permissionLiteral(program, rule.initializer)
              : undefined
          )
        : [];
    if (!values.length || !values.every((v) => v !== undefined)) {
      throw new Error(
        `${where}: a published keyed permission names a page gate for every value, not ${value.getText()}`
      );
    }
    gates = values as Node[];
  }

  // Publish what `defineServiceFn` checks: the rule as its read (`readGate`),
  // every page a widened read admits.
  const entries = gates.map((gate) => gateEntries(program, where, gate));
  const asRule = entries.map(asGate);
  const read = readGate(
    gates.length === 1 && !keyed
      ? asRule[0]!
      : {
          by: "value",
          rules: Object.fromEntries(asRule.map((gate, i) => [i, gate]))
        }
  );
  const reads = ("rules" in read ? Object.values(read.rules) : [read]).map(
    (gate) => alternativesOf(gate as AnyGate)
  );
  if (reads.length === 1 && reads[0]!.length > 1)
    return publishChoice(where, { kind: "anyOf", gates: reads[0]! });

  const modules = new Set<string>();
  const pages = new Set<string>();
  const actions = new Set<PermissionAction>();
  for (const read of reads) {
    if (read.length < 2) continue;
    for (const gate of read as [string, string][][]) {
      const page = gate[0]?.[0];
      if (!page) continue;
      modules.add(moduleOf(page));
      pages.add(page);
    }
  }
  for (const [page, level] of entries.flat()) {
    modules.add(moduleOf(page));
    pages.add(page);
    for (const action of ACTIONS) {
      if (levelHolds(level as Level, action)) actions.add(action);
    }
  }
  const held = ACTIONS.filter((action) => actions.has(action));
  const [module] = modules;
  const [page] = pages;
  // One gate of several pages needs every entry, in one module or several:
  // publish each page and level, or the API is told any page of the module works.
  if (entries.length === 1 && entries[0]!.length > 1) {
    const order = PAGES.map((page) => page.id as string);
    const allOf = [...entries[0]!]
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([page, level]) => ({ page, level }));
    return {
      permission: {
        module: modules.size === 1 && module ? module : null,
        actions: held,
        allOf
      },
      actions: held
    };
  }
  if (modules.size === 1 && module) {
    return {
      permission: {
        module,
        ...(pages.size === 1 && page ? { page } : {}),
        actions: held
      },
      actions: held
    };
  }
  return { permission: { module: null, actions: [] }, actions: held };
}

/**
 * A gate's `[page, level]` entries, each checked (`checkedEntry`): a literal's
 * own, or read off its type (`Permissions.Sales.Quotes.Edit`, a spread of them).
 */
function gateEntries(
  program: Program,
  where: string,
  gate: Node
): [string, string][] {
  if (
    isObjectLiteralExpression(gate) &&
    gate.properties.every((entry) => isPropertyAssignment(entry))
  ) {
    return entriesOf(where, gate);
  }
  const checker = checkerOf(program);
  const [entries, ...more] = gatesOfType(
    checker,
    checker.getTypeAtLocation(gate),
    gate
  );
  if (!entries?.length || more.length > 0) {
    throw new Error(
      `${where}: a published service function names its permission (Permissions.<Module>.<Page>.<Level>), not ${gate.getText()}`
    );
  }
  return entries.map((entry) => checkedEntry(where, entry));
}

/** A gate literal's `[page, level]` entries, each checked (`checkedEntry`). */
function entriesOf(
  where: string,
  gate: ObjectLiteralExpression
): [string, string][] {
  return gate.properties.map((entry) => {
    const page = literalName(entry);
    const level = isPropertyAssignment(entry)
      ? stringsOf(entry.initializer)
      : null;
    return checkedEntry(where, [
      page ?? entry.getText(),
      level?.length === 1 ? level[0]! : ""
    ]);
  });
}

/** `[page, level]` when the page is the registry's and the level a gate level; else throws. */
function checkedEntry(
  where: string,
  [page, level]: [string, string]
): [string, string] {
  if (!pageById(page)) {
    throw new Error(
      `${where}: permission names a page of the registry ({ "inventory.receipts": "Edit" }), not ${page}`
    );
  }
  if (!GATE_LEVELS.includes(level)) {
    throw new Error(
      `${where}: permission.${page} must be one of ${GATE_LEVELS.join(", ")}`
    );
  }
  return [page, level];
}

const asGate = (entries: [string, string][]) =>
  Object.fromEntries(entries) as PageGate;

/** A gate as the alternatives of which any one passes, each as its entries. */
function alternativesOf(gate: AnyGate): [string, string][][] {
  const list = "anyOf" in gate ? gate.anyOf : Array.isArray(gate) ? gate : [gate];
  return list.map(
    (alternative: PageGate) => Object.entries(alternative) as [string, string][]
  );
}

/**
 * A READ operation runs through call_read_tool, which clients may allow
 * unasked, so READ is inferred only when the gate is View alone AND the name
 * says it reads. A View gate alone does not: anyone who sees a record may
 * comment on it. Any other name is WRITE unless tagged `@mcp read`, so a
 * write never becomes READ by its name; at worst a read asks first.
 */
const READ_VERB = /^(get|list|search|check|preview|suggest|expand)[A-Z]/;

function classify(
  name: string,
  actions: PermissionAction[],
  docs: Pick<LeafDocs, "read" | "write" | "destructive">
): Classification {
  if (docs.read) return "READ";
  if (docs.destructive || actions.includes("delete")) return "DESTRUCTIVE";
  if (docs.write) return "WRITE";
  return actions.length > 0 &&
    actions.every((a) => a === "view") &&
    READ_VERB.test(name)
    ? "READ"
    : "WRITE";
}

/**
 * The compiler orders a union's members by where their types are declared, so
 * moving a file could reorder one and change the schema's digest. JSON Schema
 * gives `enum` and `anyOf` no order: sort both, with null last in `anyOf`.
 */
function sortUnions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortUnions);
  if (!value || typeof value !== "object") return value;
  const out: JsonSchema = {};
  for (const [key, child] of Object.entries(value)) {
    const sorted = sortUnions(child);
    out[key] =
      key === "enum" && Array.isArray(sorted)
        ? sorted.sort()
        : key === "anyOf" && Array.isArray(sorted)
          ? sortMembers(sorted)
          : sorted;
  }
  return out;
}

function sortMembers(members: JsonSchema[]): JsonSchema[] {
  const key = (member: JsonSchema) =>
    (member.type === "null" ? "1" : "0") + canonicalJson(member);
  return members
    .map((member) => ({ member, key: key(member) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ member }) => member);
}

function schemasOf(
  program: Program,
  leaf: ServiceFnLeaf
): {
  input: JsonSchema;
  response?: JsonSchema;
} {
  const checker = checkerOf(program);
  const at = leaf.declaration;
  const reader = { checker, at };
  const signature = checker.getTypeAtLocation(at).getCallSignatures()[0];
  const parameter = signature?.getParameters()[1];
  if (!signature || !parameter) {
    throw new Error(`router.${leaf.path.join(".")}: not a callable service function`);
  }
  const input = typeToJsonSchema(
    checker.getTypeOfSymbolAtLocation(parameter, at),
    reader,
    0,
    new Set(),
    true
  );
  const response = typeToJsonSchema(
    unwrapResponseType(signature.getReturnType(), reader),
    reader
  );
  return {
    input:
      Object.keys(input).length > 0
        ? (sortUnions(input) as JsonSchema)
        : { type: "object" },
    ...(Object.keys(response).length > 0
      ? { response: sortUnions(response) as JsonSchema }
      : {})
  };
}

/**
 * A `paged` result (`{ rows, count }`) is a list the function pages itself:
 * published as its rows, with `paginates`, so HTTP sends `{ results, count }`
 * and MCP fills `limit`/`offset`.
 */
function pagedRows(response: JsonSchema | undefined): JsonSchema | undefined {
  const properties = (response as { properties?: Record<string, JsonSchema> })
    ?.properties;
  if (!properties) return undefined;
  const keys = Object.keys(properties).sort();
  if (keys.join() !== "count,rows") return undefined;
  return properties.rows;
}

/** The published leaves as manifest entries. */
export function buildServiceFnTools(
  program: Program,
  routerFile = ROUTER_FILE,
  leaves = routerLeaves(program, routerFile)
): ManifestEntry[] {
  return leaves.flatMap((leaf) => {
    const docs = leafDocs(leaf);
    if (!docs.published) return [];
    const where = `router.${leaf.path.join(".")}`;
    if (leaf.path.length < 2) {
      throw new Error(`${where}: a published leaf needs a module namespace`);
    }
    const { permission, actions } = leafPermission(program, leaf);
    const writes = actions.filter((action) => action !== "view");
    if (docs.read && writes.length > 0) {
      // A READ tool is offered as safe to run unasked; a permission that
      // names a write says the function may change something.
      throw new Error(
        `${where}: @mcp read on a function whose permission names ${writes.join(", ")}; drop "read" or gate it on view`
      );
    }
    const classification = classify(leaf.path.at(-1)!, actions, docs);
    const { input, response: returned } = schemasOf(program, leaf);
    const rows = pagedRows(returned);
    if (rows && ![rows.type].flat().includes("array")) {
      throw new Error(
        `${where}: a paged result's rows must be a list, not ${JSON.stringify(rows.type ?? rows)}`
      );
    }
    const response = rows ?? returned;
    const properties = (input as { properties?: Record<string, JsonSchema> })
      .properties;
    for (const [name, text] of inputFieldDescriptions(program, leaf.call)) {
      const property = properties?.[name];
      if (property && !property.description) property.description = text;
    }
    // A loose input that reaches `setGenericQueryFilters` takes the list
    // filters too; they were accepted but published nowhere.
    if (
      properties &&
      (input as { additionalProperties?: unknown }).additionalProperties !==
        undefined &&
      appliesGenericFilters(leaf.call)
    ) {
      properties.filters ??= GENERIC_FILTERS_SCHEMA;
      properties.sorts ??= GENERIC_SORTS_SCHEMA;
    }
    for (const [name, text] of Object.entries(docs.params)) {
      const property = properties?.[name];
      if (!property) {
        throw new Error(`${where}: @param ${name} is not a field of its input`);
      }
      property.description = text;
    }
    return [
      {
        name: leaf.path.join("_"),
        module: leaf.path[0]!,
        classification,
        title: docs.title,
        description: docs.description,
        permission,
        paginates: rows !== undefined,
        schema: input,
        ...(response ? { responseSchema: response } : {}),
        serviceFn: { path: leaf.path }
      }
    ];
  });
}
