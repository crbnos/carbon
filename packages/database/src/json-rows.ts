// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  AliasNode,
  CommonTableExpressionNameNode,
  CommonTableExpressionNode,
  DeleteQueryNode,
  IdentifierNode,
  InsertQueryNode,
  type CompiledQuery,
  PostgresQueryCompiler,
  type QueryId,
  type RootOperationNode,
  RawNode,
  SelectionNode,
  SelectQueryNode,
  TableNode,
  UpdateQueryNode,
  WithNode
} from "kysely";

const ROW = "row";

/**
 * Rows come back as PostgREST sends them: each is one JSON document Postgres
 * made, so a timestamp is an ISO string, a bigint a number and an enum array
 * an array, which is what the generated types say. node-postgres' own parsing
 * gives a `Date`, a string and text.
 *
 * A read becomes `SELECT to_json(t) FROM (…) t`, and a write that returns rows
 * `WITH t AS (…) SELECT to_json(t) FROM t`. `sql` templates run as they are.
 */
export class JsonRowsCompiler extends PostgresQueryCompiler {
  override compileQuery(
    node: RootOperationNode,
    queryId: QueryId
  ): CompiledQuery {
    const wrapped = wrap(node);
    if (!wrapped) return super.compileQuery(node, queryId);
    asksForJson.add(node);
    // Kysely reads the query it built off the result (does it return rows?).
    return { ...super.compileQuery(wrapped, queryId), query: node };
  }
}

const asksForJson = new WeakSet<RootOperationNode>();

/** The rows of a query `JsonRowsCompiler` compiled. */
export function jsonRows(query: CompiledQuery, rows: unknown[]): unknown[] {
  if (!asksForJson.has(query.query)) return rows;
  return rows.map((row) => (row as { [ROW]: unknown })[ROW]);
}

const isWrite = (node: RootOperationNode) =>
  InsertQueryNode.is(node) ||
  UpdateQueryNode.is(node) ||
  DeleteQueryNode.is(node);

function wrap(node: RootOperationNode): RootOperationNode | null {
  if (SelectQueryNode.is(node)) {
    // The query's own WITH stays outermost: Postgres allows one that writes
    // only there.
    const { with: own, ...query } = node;
    return {
      ...SelectQueryNode.createFrom([
        AliasNode.create(query, IdentifierNode.create("t"))
      ]),
      ...(own ? { with: own } : {}),
      selections: asJson
    };
  }
  if (isWrite(node) && "returning" in node && node.returning) {
    const { with: own, ...query } = node as InsertQueryNode;
    const write = CommonTableExpressionNode.create(
      CommonTableExpressionNameNode.create("t"),
      query
    );
    return {
      ...SelectQueryNode.createFrom([TableNode.create("t")]),
      with: own
        ? WithNode.cloneWithExpression(own, write)
        : WithNode.create(write),
      selections: asJson
    };
  }
  return null;
}

const asJson = [
  SelectionNode.create(
    AliasNode.create(
      RawNode.createWithSql("to_json(t)"),
      IdentifierNode.create(ROW)
    )
  )
];
