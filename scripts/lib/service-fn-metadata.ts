// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * What the type checker knows about the service functions the ERP router
 * publishes, and the runtime cannot: what each returns, whether it pages
 * itself, and (with `id-lookups.ts`) where its id inputs come from. The rest of
 * an operation (title, description, permission, input schema) is read at
 * runtime from its definition (`packages/api/src/catalog.server.ts`); the
 * permission is read here only to classify the operation, through the
 * catalog's own `publishedPermission` and `classify`.
 */

import type { Classification } from "../../packages/api/src/manifest-types";
import {
  classify,
  publishedPermission
} from "../../packages/api/src/catalog.server";
import type { Publish } from "../../packages/api/src/service-fn.server";
import {
  type CallExpression,
  formatSyntaxKind,
  isCallExpression,
  isIdentifier,
  isInterfaceDeclaration,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSourceFile,
  isSpreadAssignment,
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
  type TypeReference,
  TypeFlags
} from "typescript/sync";
import { appliesGenericFilters } from "./list-filters";
import { canonicalJson } from "./manifest-digest";
import {
  checkerOf,
  declarationOf,
  ROUTER_FILE,
  unaliased,
  valueOf
} from "./program";
import {
  type JsonSchema,
  typeToJsonSchema,
  unwrapResponseType
} from "./response-schema";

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

/**
 * `publish` as written on the definition. A spread could hide it, so the
 * definition must be an object literal without one.
 */
export function leafPublish(leaf: ServiceFnLeaf): Publish | undefined {
  const where = `router.${leaf.path.join(".")}`;
  const definition = leaf.call.arguments[0];
  if (!definition || !isObjectLiteralExpression(definition)) {
    throw new Error(`${where}: the definition must be an object literal`);
  }
  const spread = definition.properties.find(isSpreadAssignment);
  if (spread) {
    throw new Error(
      `${where}: the definition spreads ${spread.expression.getText()}; write publish as a literal property`
    );
  }
  const node = valueOf(definition, "publish");
  if (!node) return undefined;
  if (node.getText() === "true") return true;
  if (isStringLiteral(node) && (node.text === "read" || node.text === "destructive")) {
    return node.text;
  }
  throw new Error(
    `${where}: publish takes true, "read" or "destructive", not ${node.getText()}`
  );
}

/**
 * Every value a type describes, where it pins them: literals, objects and
 * arrays of them. A union is each of its members, and an object with a union
 * property is one object per member (`{ then: A | B }` is `{ then: A }` and
 * `{ then: B }`), which is how a row rule's cases read once the checker has
 * merged them. A property the type does not pin (`string`) is left out. A
 * permission is data (`PermissionRule`), so this reads it whether it is
 * written in place, named by a constant or built by a helper
 * (`itemRule("Edit", { id: "itemId" })`).
 */
export function valuesOfType(
  checker: Checker,
  type: Type,
  at: Node,
  depth = 0
): unknown[] {
  if (depth > 8) return [undefined];
  if (type.isStringLiteralType() || type.isNumberLiteralType()) return [type.value];
  if (type.flags & TypeFlags.BooleanLiteral) return [checker.typeToString(type) === "true"];
  const values = (member: Type) => valuesOfType(checker, member, at, depth + 1);
  if (type.isUnionType()) {
    return type
      .getTypes()
      .filter((member) => !(member.flags & (TypeFlags.Undefined | TypeFlags.Null)))
      .flatMap(values);
  }
  if (checker.isTupleType(type)) {
    return [checker.getTypeArguments(type as TypeReference).map((t) => values(t)[0])];
  }
  if (checker.isArrayType(type)) {
    const element = type.getNumberIndexType();
    return [element ? values(element) : []];
  }
  if (!(type.flags & TypeFlags.Object) || type.getCallSignatures().length > 0) {
    return [undefined];
  }
  let objects: Record<string, unknown>[] = [{}];
  for (const symbol of type.getProperties()) {
    const property = checker.getTypeOfSymbolAtLocation(symbol, at);
    // An array literal's union gives each member the others' keys as `?: undefined`.
    if (property.flags & (TypeFlags.Undefined | TypeFlags.Never)) continue;
    const options = values(property).filter((v) => v !== undefined);
    if (options.length === 0) continue;
    objects = objects.flatMap((object) =>
      options.map((option) => ({ ...object, [symbol.name]: option }))
    );
  }
  return objects;
}

/** The permission rule as the value its type describes (`valuesOfType`). */
export function leafRule(program: Program, leaf: ServiceFnLeaf): unknown {
  const where = `router.${leaf.path.join(".")}`;
  const definition = leaf.call.arguments[0] as ObjectLiteralExpression;
  const node = valueOf(definition, "permission");
  if (!node) throw new Error(`${where}: no \`permission\``);
  const checker = checkerOf(program);
  const rules = valuesOfType(checker, checker.getTypeAtLocation(node), node);
  if (rules.length !== 1) {
    throw new Error(
      `${where}: the permission's type names ${rules.length} rules; write one`
    );
  }
  return rules[0];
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

/** What the generator reflects of one published operation. */
export interface ReflectedOperation {
  name: string;
  classification: Classification;
  paginates: boolean;
  /** The input as its TYPE says, for the lookups; the catalog publishes the validator's. */
  schema: JsonSchema;
  responseSchema?: JsonSchema;
}

/** The published leaves, as the type checker sees them. */
export function reflectOperations(
  program: Program,
  routerFile = ROUTER_FILE,
  leaves = routerLeaves(program, routerFile)
): ReflectedOperation[] {
  return leaves.flatMap((leaf) => {
    const publish = leafPublish(leaf);
    if (!publish) return [];
    const where = `router.${leaf.path.join(".")}`;
    if (leaf.path.length < 2) {
      throw new Error(`${where}: a published leaf needs a module namespace`);
    }
    const name = leaf.path.join("_");
    const { input, response: returned } = schemasOf(program, leaf);
    const rows = pagedRows(returned);
    if (rows && ![rows.type].flat().includes("array")) {
      throw new Error(
        `${where}: a paged result's rows must be a list, not ${JSON.stringify(rows.type ?? rows)}`
      );
    }
    const response = rows ?? returned;
    // A loose input that reaches `setGenericQueryFilters` takes the list
    // filters: the lookups count such a read as a general list.
    const properties = (input as { properties?: Record<string, JsonSchema> })
      .properties;
    if (
      properties &&
      (input as { additionalProperties?: unknown }).additionalProperties !==
        undefined &&
      appliesGenericFilters(leaf.call)
    ) {
      properties.filters ??= { type: "array" };
    }
    return [
      {
        name,
        classification: classify(
          name,
          publish,
          publishedPermission(name, leafRule(program, leaf)).actions
        ),
        paginates: rows !== undefined,
        schema: input,
        ...(response ? { responseSchema: response } : {})
      }
    ];
  });
}
