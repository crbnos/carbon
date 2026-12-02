// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * The TypeScript program the generator reads, and the few lookups it needs on
 * top of TypeScript's own API. The compiler runs in its own process, so a
 * program is only good until its `API` closes.
 */
import * as path from "node:path";
import {
  isPropertyAssignment,
  isSpreadAssignment,
  isStringLiteral,
  type Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type SourceFile
} from "typescript/ast";
import { createFileSystemWithLib } from "typescript/fs";
import {
  API,
  type Program,
  SymbolFlags,
  type Symbol as TsSymbol
} from "typescript/sync";

const ROOT = path.resolve(import.meta.dirname, "../..");

export const ROUTER_FILE = path.join(
  ROOT,
  "apps/erp/app/modules/router.server.ts"
);

export interface OpenProgram extends Disposable {
  program: Program;
}

/** The ERP router and everything it imports, under the ERP's own options. */
export function openRouterProgram(): OpenProgram {
  const api = new API({ cwd: ROOT });
  const { options } = api.parseConfigFile(
    path.join(ROOT, "apps/erp/tsconfig.json")
  );
  const program = api.createProgram([ROUTER_FILE], options);
  return { program, [Symbol.dispose]: () => api.close() };
}

/** A program of files that exist only here, for a test. */
export function openInMemoryProgram(
  files: Record<string, string>,
  rootFile: string
): OpenProgram {
  const api = new API();
  const snapshot = api.createSnapshot({
    fileSystem: createFileSystemWithLib(Object.entries(files)),
    createPrograms: [
      { rootFiles: [rootFile], compilerOptions: { strict: true } }
    ]
  });
  const [program] = snapshot.operation.createdPrograms;
  return { program, [Symbol.dispose]: () => api.close() };
}

export const checkerOf = (program: Program) => program.getProject().checker;

/** What an import or re-export stands for. */
export function unaliased(
  program: Program,
  symbol: TsSymbol | undefined
): TsSymbol | undefined {
  return symbol && symbol.flags & SymbolFlags.Alias
    ? checkerOf(program).getAliasedSymbol(symbol)
    : symbol;
}

/** The symbol's first declaration of one kind of syntax. */
export function declarationOf<T extends Node>(
  symbol: TsSymbol | undefined,
  is: (node: Node) => node is T
): T | undefined {
  for (const handle of symbol?.declarations ?? []) {
    const node = handle.resolve();
    if (node && is(node)) return node;
  }
  return undefined;
}

/** Where the thing `name` refers to is declared, through its imports. */
export function definitionOf(program: Program, name: Node): Node | undefined {
  return unaliased(
    program,
    checkerOf(program).getSymbolAtLocation(name)
  )?.declarations[0]?.resolve();
}

const moduleFiles = new WeakMap<Node, SourceFile | null>();

/** The file an import or export's `from "…"` names, when the program has it. */
export function moduleFileOf(
  program: Program,
  specifier: Node
): SourceFile | undefined {
  if (!isStringLiteral(specifier)) return undefined;
  let file = moduleFiles.get(specifier);
  if (file === undefined) {
    const resolved = program.getResolvedModuleFromModuleSpecifier(
      specifier,
      specifier.getSourceFile().fileName
    );
    file = resolved?.resolvedFileName
      ? (program.getSourceFile(resolved.resolvedFileName) ?? null)
      : null;
    moduleFiles.set(specifier, file);
  }
  return file ?? undefined;
}

/** Every node below `node` of one kind, in source order. */
export function descendantsOf<T extends Node>(
  node: Node,
  is: (node: Node) => node is T
): T[] {
  const out: T[] = [];
  const visit = (child: Node): void => {
    if (is(child)) out.push(child);
    child.forEachChild(visit);
  };
  node.forEachChild(visit);
  return out;
}

/** The member of an object literal called `name`. */
export function propertyOf(
  object: ObjectLiteralExpression,
  name: string
): ObjectLiteralElementLike | undefined {
  return object.properties.find(
    (property) =>
      !isSpreadAssignment(property) &&
      property.name.getText().replace(/^["']|["']$/g, "") === name
  );
}

/** What `name: …` is set to in an object literal. */
export function valueOf(
  object: ObjectLiteralExpression,
  name: string
): Node | undefined {
  const property = propertyOf(object, name);
  return property && isPropertyAssignment(property)
    ? property.initializer
    : undefined;
}
