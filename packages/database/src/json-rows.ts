// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  AliasNode,
  ColumnNode,
  CommonTableExpressionNameNode,
  CommonTableExpressionNode,
  type CompiledQuery,
  DeleteQueryNode,
  IdentifierNode,
  InsertQueryNode,
  type OperationNode,
  OperationNodeTransformer,
  PostgresQueryCompiler,
  PrimitiveValueListNode,
  type QueryId,
  RawNode,
  type RootOperationNode,
  SelectionNode,
  SelectQueryNode,
  TableNode,
  UpdateQueryNode,
  ValueListNode,
  ValueNode,
  ValuesNode,
  WithNode
} from "kysely";

const ROW = "row";

/**
 * Rows come back as PostgREST sends them: each is one JSON document Postgres
 * made, so a timestamp is an ISO string, a bigint a number and an enum array
 * an array, which is what the generated types say. node-postgres' own parsing
 * gives a `Date`, a string and text. `sql` templates run as they are.
 *
 * Written the same way: an object or an array goes in as JSON that Postgres
 * casts to the column's type. node-postgres writes any array as a Postgres
 * array, which a jsonb column refuses. Inserting no rows does nothing.
 */
export class JsonRowsCompiler extends PostgresQueryCompiler {
  override compileQuery(
    node: RootOperationNode,
    queryId: QueryId
  ): CompiledQuery {
    const sent = wrap(asJsonValues.transformNode(node));
    if (sent !== node && SelectQueryNode.is(sent) && !sent.explain)
      asksForJson.add(node);
    // Kysely reads the query it built off the result (does it return rows?).
    return { ...super.compileQuery(sent, queryId), query: node };
  }
}

const asksForJson = new WeakSet<RootOperationNode>();

/** The rows of a query `JsonRowsCompiler` compiled. */
export function jsonRows(query: CompiledQuery, rows: unknown[]): unknown[] {
  if (!asksForJson.has(query.query)) return rows;
  return rows.map((row) => (row as { [ROW]: unknown })[ROW]);
}

function wrap(node: RootOperationNode): RootOperationNode {
  // The query's own WITH stays outermost: Postgres allows one that writes only
  // there.
  if (SelectQueryNode.is(node) && !node.explain) {
    const { with: own, ...query } = node;
    return {
      ...SelectQueryNode.createFrom([
        AliasNode.create(query, IdentifierNode.create("t"))
      ]),
      ...(own ? { with: own } : {}),
      selections: asJson
    };
  }
  if (isWrite(node) && node.returning) {
    const { with: own, ...query } = node;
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
  return node;
}

const isWrite = (
  node: RootOperationNode
): node is InsertQueryNode | UpdateQueryNode | DeleteQueryNode =>
  InsertQueryNode.is(node) ||
  UpdateQueryNode.is(node) ||
  DeleteQueryNode.is(node);

const asJson = [
  SelectionNode.create(
    AliasNode.create(
      RawNode.createWithSql("to_json(t)"),
      IdentifierNode.create(ROW)
    )
  )
];

/** The empty read an insert of no rows becomes. */
const NOTHING = RawNode.createWithSql("SELECT NULL AS row WHERE FALSE");

class JsonValues extends OperationNodeTransformer {
  override transformInsertQuery(node: InsertQueryNode): InsertQueryNode {
    const { into, columns, values } = node;
    if (!into || !columns || !values || !ValuesNode.is(values)) {
      return super.transformInsertQuery(node);
    }
    if (values.values.length === 0)
      return NOTHING as unknown as InsertQueryNode;
    const rows = values.values.map((row) => {
      const list: readonly OperationNode[] = PrimitiveValueListNode.is(row)
        ? row.values.map((value) => ValueNode.create(value))
        : row.values;
      return ValueListNode.create(
        list.map((value, i) => cast(value, into, columns[i]!))
      );
    });
    return super.transformInsertQuery({
      ...node,
      values: ValuesNode.create(rows)
    });
  }

  override transformUpdateQuery(node: UpdateQueryNode): UpdateQueryNode {
    const { table, updates } = node;
    if (!table || !TableNode.is(table) || !updates) {
      return super.transformUpdateQuery(node);
    }
    return super.transformUpdateQuery({
      ...node,
      updates: updates.map((update) =>
        ColumnNode.is(update.column)
          ? { ...update, value: cast(update.value, table, update.column) }
          : update
      )
    });
  }
}

const asJsonValues = new JsonValues();

/** An object or array bound for `column`, as a JSON document of one column. */
function cast(
  node: OperationNode,
  table: TableNode,
  column: ColumnNode
): OperationNode {
  if (!ValueNode.is(node)) return node;
  const { value } = node;
  if (
    typeof value !== "object" ||
    value === null ||
    value instanceof Date ||
    Buffer.isBuffer(value)
  ) {
    return node;
  }
  const name = column.column.name;
  return RawNode.create(
    ["(jsonb_populate_record(NULL::", ", ", "::jsonb)).", ""],
    [
      table,
      ValueNode.create(JSON.stringify({ [name]: value })),
      IdentifierNode.create(name)
    ]
  );
}
