// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The schema, read from the generated types: what the codemod needs to know of
// each table, view and function.

import { Node, Project, type TypeLiteralNode } from "ts-morph";

export type ForeignKey = {
  name: string;
  columns: string[];
  to: string;
  toColumns: string[];
  oneToOne: boolean;
};

export type Relation = {
  view: boolean;
  columns: Set<string>;
  nullable: Set<string>;
  foreignKeys: ForeignKey[];
};

export type Schema = {
  relations: Map<string, Relation>;
  functions: Map<string, { json: Set<string>; returns: "rows" | "scalar" }>;
};

export function readSchema(source: string): Schema {
  const file = new Project({
    useInMemoryFileSystem: true
  }).createSourceFile("types.ts", source);
  const database = file.getTypeAliasOrThrow("Database").getTypeNodeOrThrow();
  const pub = member(database, "public");
  const schema: Schema = { relations: new Map(), functions: new Map() };
  for (const kind of ["Tables", "Views"] as const) {
    for (const [name, type] of members(member(pub, kind))) {
      const row = members(member(type, "Row"));
      schema.relations.set(name, {
        view: kind === "Views",
        columns: new Set(row.keys()),
        nullable: new Set(
          [...row].filter(([, t]) => /\bnull\b/.test(t.getText())).map(([c]) => c)
        ),
        foreignKeys: foreignKeys(type)
      });
    }
  }
  for (const [name, type] of members(member(pub, "Functions"))) {
    // An overloaded function is a union of its signatures: not described.
    if (!Node.isTypeLiteral(type)) continue;
    const args = members(type).get("Args");
    const returns = members(type).get("Returns")!;
    const rows =
      Node.isArrayTypeNode(returns) &&
      Node.isTypeLiteral(returns.getElementTypeNode());
    schema.functions.set(name, {
      json: new Set(
        args && Node.isTypeLiteral(args)
          ? [...members(args)]
              .filter(([, t]) => /\bJson\b/.test(t.getText()))
              .map(([arg]) => arg)
          : []
      ),
      returns: rows ? "rows" : "scalar"
    });
  }
  return schema;
}

function foreignKeys(type: Node): ForeignKey[] {
  const list = members(type).get("Relationships");
  if (!list || !Node.isTupleTypeNode(list)) return [];
  return list.getElements().map((element) => {
    const of = members(element);
    const texts = (name: string) =>
      [...of.get(name)!.getText().matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    return {
      name: texts("foreignKeyName")[0]!,
      columns: texts("columns"),
      to: texts("referencedRelation")[0]!,
      toColumns: texts("referencedColumns"),
      oneToOne: of.get("isOneToOne")!.getText() === "true"
    };
  });
}

function members(type: Node): Map<string, Node> {
  const out = new Map<string, Node>();
  if (!Node.isTypeLiteral(type)) return out;
  for (const property of (type as TypeLiteralNode).getProperties()) {
    const name = property.getName().replace(/^["']|["']$/g, "");
    const node = property.getTypeNode();
    if (node) out.set(name, node);
  }
  return out;
}

function member(type: Node, name: string): Node {
  const found = members(type).get(name);
  if (!found) throw new Error(`The generated types have no ${name}`);
  return found;
}
