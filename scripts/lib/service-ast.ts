// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Which relations a published service function reads, read off the code of its `run`. */
import {
  type CallExpression,
  isArrowFunction,
  isAsExpression,
  isAwaitExpression,
  isCallExpression,
  isClassDeclaration,
  isExportDeclaration,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isImportDeclaration,
  isMethodDeclaration,
  isNamedExports,
  isNamedImports,
  isNamespaceImport,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isStringLiteral,
  isTaggedTemplateExpression,
  isTypeAssertion,
  isVariableStatement,
  type ArrowFunction,
  type FunctionDeclaration,
  type FunctionExpression,
  type ImportDeclaration,
  type MethodDeclaration,
  type Node,
  type SourceFile
} from "typescript/ast";
import type { Program } from "typescript/sync";
import { descendantsOf, moduleFileOf, propertyOf } from "./program";

type ServiceFunctionNode =
  | FunctionDeclaration
  | ArrowFunction
  | FunctionExpression
  | MethodDeclaration;

/** Peel wrappers that do not change what an expression evaluates to. */
function unwrap(node: Node | undefined): Node | undefined {
  let current = node;
  while (
    current &&
    (isParenthesizedExpression(current) ||
      isAsExpression(current) ||
      isNonNullExpression(current) ||
      isAwaitExpression(current) ||
      isSatisfiesExpression(current) ||
      isTypeAssertion(current))
  ) {
    current = current.expression;
  }
  return current;
}

function memberName(call: CallExpression): string | undefined {
  const callee = unwrap(call.expression);
  if (callee && isPropertyAccessExpression(callee)) return callee.name.text;
  if (callee && isIdentifier(callee)) return callee.text;
  return undefined;
}

/** `x.storage.from("bucket")` names a storage bucket, not a relation. */
function isStorageFrom(call: CallExpression): boolean {
  const callee = unwrap(call.expression);
  if (!callee || !isPropertyAccessExpression(callee)) return false;
  const receiver = unwrap(callee.expression);
  return (
    receiver !== undefined &&
    isPropertyAccessExpression(receiver) &&
    receiver.name.text === "storage"
  );
}

const functionValue = (node: Node | undefined) =>
  node && (isArrowFunction(node) || isFunctionExpression(node))
    ? node
    : undefined;

/** The `run` of a `defineServiceFn({ … })` call. */
export function runOf(call: CallExpression): ServiceFunctionNode | undefined {
  const definition = call.arguments[0];
  if (!definition || !isObjectLiteralExpression(definition)) return undefined;
  const run = propertyOf(definition, "run");
  if (!run) return undefined;
  if (isMethodDeclaration(run)) return run;
  return isPropertyAssignment(run) ? functionValue(run.initializer) : undefined;
}

/** `.selectFrom("item as i")` / `.insertInto("item")` name a relation too (Kysely). */
const KYSELY_RELATION_CALLS = new Set([
  "selectFrom",
  "insertInto",
  "updateTable",
  "deleteFrom"
]);
/** `@carbon/database/rows` helpers: the relation is the second argument. */
const ROW_HELPERS = new Set([
  "selectRows",
  "selectRow",
  "insertRows",
  "updateRows",
  "deleteRows"
]);
/** Calls whose rows come from somewhere no relation name says. */
const OPAQUE_CALLS = new Set(["rpc", "rpcRows", "rpcValue"]);
/** How many calls deep the walk follows building blocks. */
const MAX_CALL_DEPTH = 6;

const LIFECYCLE_MODULE = "@carbon/database/lifecycle";

/**
 * Whether `receiver` is a lifecycle machine: a name imported from
 * `@carbon/database/lifecycle` (`salesOrderStatus.from(to)`), or a member of
 * that module imported whole (`lifecycle.jobStatus.from(to)`). Its `from`
 * lists states; it reads no relation.
 */
function isMachine(receiver: Node): boolean {
  const root = isPropertyAccessExpression(receiver)
    ? unwrap(receiver.expression)
    : receiver;
  if (!root || !isIdentifier(root)) return false;
  return root.getSourceFile().statements.some((statement) => {
    if (!isImportDeclaration(statement)) return false;
    const from = statement.moduleSpecifier;
    if (!isStringLiteral(from) || from.text !== LIFECYCLE_MODULE) return false;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) return false;
    if (isNamespaceImport(bindings)) {
      return isPropertyAccessExpression(receiver) && bindings.name.text === root.text;
    }
    return (
      isNamedImports(bindings) &&
      bindings.elements.some((element) => element.name.text === root.text)
    );
  });
}

/**
 * A supabase `.from(…)`: not a storage bucket, and not a global's `from`
 * (`Array.from`, `Buffer.from`, `Observable.from`) — a query client is never
 * a capitalised global.
 */
function isQueryFrom(call: CallExpression, name: string): boolean {
  if (name !== "from" || isStorageFrom(call)) return false;
  const callee = unwrap(call.expression);
  const receiver =
    callee && isPropertyAccessExpression(callee) ? unwrap(callee.expression) : undefined;
  if (receiver && isMachine(receiver)) return false;
  return !(receiver && isIdentifier(receiver) && /^[A-Z]/.test(receiver.text));
}

function relationName(node: Node | undefined): string | undefined {
  const arg = unwrap(node);
  if (!arg || !(isStringLiteral(arg) || isNoSubstitutionTemplateLiteral(arg))) {
    return undefined;
  }
  const relation = arg.text.split(/\s+as\s+/i)[0]?.trim();
  return relation && /^\w+$/.test(relation) ? relation : undefined;
}

interface Declared {
  functions: Map<string, ServiceFunctionNode>;
  /** Consts and classes too: they are no building block. */
  names: Set<string>;
}

const declaredIn = new WeakMap<SourceFile, Declared>();

/** What `file` declares at its top level. */
function declaredBy(file: SourceFile): Declared {
  let declared = declaredIn.get(file);
  if (declared) return declared;
  declared = { functions: new Map(), names: new Set() };
  declaredIn.set(file, declared);
  for (const statement of file.statements) {
    if (isFunctionDeclaration(statement)) {
      // An overload has no body: the implementation is the function.
      if (statement.name && statement.body) {
        declared.functions.set(statement.name.text, statement);
      }
    } else if (isClassDeclaration(statement)) {
      if (statement.name) declared.names.add(statement.name.text);
    } else if (isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!isIdentifier(name)) continue;
        declared.names.add(name.text);
        const fn = functionValue(initializer);
        if (fn) declared.functions.set(name.text, fn);
      }
    }
  }
  return declared;
}

/** App code: a building block whose reads are the operation's. Packages are plumbing. */
const isAppFile = (file: SourceFile) => file.fileName.includes("/apps/");

type CallTarget =
  | { kind: "function"; fn: ServiceFunctionNode }
  /** App code the walk cannot follow to a function body. */
  | { kind: "unresolved" }
  /** A package, a library or no function at all: not a read of the operation's. */
  | { kind: "other" };

/**
 * `name` as `file` exports it: declared there, or re-exported
 * (`export { sanitize } from "@carbon/utils"`, `export * from "./x"`).
 */
function exportedFunction(
  program: Program,
  file: SourceFile,
  name: string,
  hops = 0
): CallTarget {
  if (!isAppFile(file)) return { kind: "other" };
  const declared = declaredBy(file);
  const fn = declared.functions.get(name);
  if (fn) return { kind: "function", fn };
  if (hops >= 3) return { kind: "unresolved" };
  for (const declaration of file.statements.filter(isExportDeclaration)) {
    const { exportClause, moduleSpecifier } = declaration;
    const target = moduleSpecifier && moduleFileOf(program, moduleSpecifier);
    if (exportClause && isNamedExports(exportClause)) {
      const named = exportClause.elements.find((e) => e.name.text === name);
      if (!named) continue;
      const original = (named.propertyName ?? named.name).text;
      return target
        ? exportedFunction(program, target, original, hops + 1)
        : { kind: "other" };
    }
    if (target) {
      const found = exportedFunction(program, target, name, hops + 1);
      if (found.kind !== "unresolved") return found;
    }
  }
  return declared.names.has(name) ? { kind: "other" } : { kind: "unresolved" };
}

/**
 * The building block a call runs, found through the file's imports alone
 * (`service.getX(…)` from `import * as service`, a named or default import, or
 * a function of the same file), never through the types.
 */
function callTarget(program: Program, call: CallExpression): CallTarget {
  const callee = unwrap(call.expression);
  const file = call.getSourceFile();
  const imports = file.statements.filter(isImportDeclaration);
  const via = (declaration: ImportDeclaration, name: string): CallTarget => {
    const { moduleSpecifier } = declaration;
    const target = moduleFileOf(program, moduleSpecifier);
    if (target) return exportedFunction(program, target, name);
    const specifier = isStringLiteral(moduleSpecifier) ? moduleSpecifier.text : "";
    return specifier.startsWith(".") || specifier.startsWith("~/")
      ? { kind: "unresolved" }
      : { kind: "other" };
  };
  if (callee && isIdentifier(callee)) {
    const name = callee.text;
    const local = declaredBy(file).functions.get(name);
    if (local) return { kind: "function", fn: local };
    for (const declaration of imports) {
      const clause = declaration.importClause;
      if (clause?.name?.text === name) return via(declaration, "default");
      const bindings = clause?.namedBindings;
      const named =
        bindings && isNamedImports(bindings)
          ? bindings.elements.find((n) => n.name.text === name)
          : undefined;
      if (named) return via(declaration, (named.propertyName ?? named.name).text);
    }
    return { kind: "other" };
  }
  if (!callee || !isPropertyAccessExpression(callee)) return { kind: "other" };
  const namespace = unwrap(callee.expression);
  if (!namespace || !isIdentifier(namespace)) return { kind: "other" };
  const declaration = imports.find((d) => {
    const bindings = d.importClause?.namedBindings;
    return bindings && isNamespaceImport(bindings) && bindings.name.text === namespace.text;
  });
  return declaration ? via(declaration, callee.name.text) : { kind: "other" };
}

export interface QueriedRelations {
  relations: Set<string>;
  /**
   * False when some rows come from where no relation name says: an RPC, raw
   * SQL, a call into app code the walk cannot follow, or a chain deeper than
   * it goes. The relations are then only part of what the operation reads.
   * Package code (auth, logging, envelopes) is plumbing and is not walked.
   */
  complete: boolean;
}

/**
 * The relations a leaf's `run` queries: `.from("t")`, Kysely's calls and the
 * row helpers, in `run` and in every app-code building block it reaches.
 */
export function queriedRelations(
  program: Program,
  run: ServiceFunctionNode
): QueriedRelations {
  const out: QueriedRelations = { relations: new Set(), complete: true };
  const seen = new Set<Node>([run]);
  const walk = (fn: Node, depth: number) => {
    if (descendantsOf(fn, isTaggedTemplateExpression).some((t) => t.tag.getText() === "sql")) {
      out.complete = false;
    }
    for (const call of descendantsOf(fn, isCallExpression)) {
      const name = memberName(call) ?? "";
      if (OPAQUE_CALLS.has(name)) out.complete = false;
      const argument = isQueryFrom(call, name) || KYSELY_RELATION_CALLS.has(name)
        ? 0
        : ROW_HELPERS.has(name)
          ? 1
          : undefined;
      if (argument !== undefined) {
        const relation = relationName(call.arguments[argument]);
        // `client.from(table)`: a relation is read, but not one a name says.
        if (relation) out.relations.add(relation);
        else out.complete = false;
        continue;
      }
      const target = callTarget(program, call);
      if (target.kind === "unresolved") out.complete = false;
      if (target.kind !== "function" || seen.has(target.fn)) continue;
      seen.add(target.fn);
      if (depth >= MAX_CALL_DEPTH) out.complete = false;
      else walk(target.fn, depth + 1);
    }
  };
  walk(run, 0);
  return out;
}
