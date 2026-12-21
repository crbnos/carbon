// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { isErpFormRequest } from "@carbon/auth/client.server";
import { currentRequest } from "@carbon/logger/context.server";
import {
  AliasNode,
  ColumnNode,
  ColumnUpdateNode,
  IdentifierNode,
  type KyselyPlugin,
  ReferenceNode,
  sql,
  TableNode,
  type UpdateQueryNode,
  ValueNode
} from "kysely";

// Some services encode JSON before handing it to Kysely. Leave other JSON
// shapes, SQL expressions and driver-specific values to their callers.
function patchObject(value: unknown) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return;
    }
  }
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return value;
  }
}

// In UPDATE ... FROM, both sides may have a customFields column.
function storedFields({ table, from }: UpdateQueryNode) {
  if (from && table) {
    if (AliasNode.is(table) && IdentifierNode.is(table.alias)) {
      return sql.id(table.alias.name, "customFields");
    }
    if (TableNode.is(table)) {
      return sql.id(table.table.identifier.name, "customFields");
    }
  }
  return sql.ref("customFields");
}

/** Merge against the row PostgreSQL locks. Creates, including ON CONFLICT
 * takeovers of a deleted item's number, must never inherit old fields. */
export function customFieldsPlugin(request = currentRequest): KyselyPlugin {
  return {
    transformQuery({ node }) {
      if (node.kind !== "UpdateQueryNode" || !node.updates) return node;
      const assignment = node.updates.find(({ column }) => {
        const target = ReferenceNode.is(column) ? column.column : column;
        return ColumnNode.is(target) && target.column.name === "customFields";
      });
      if (
        !assignment ||
        !ValueNode.is(assignment.value) ||
        !isErpFormRequest(request())
      ) {
        return node;
      }
      const patch = patchObject(assignment.value.value);
      if (!patch) return node;

      const empty = Object.keys(patch).length === 0;
      if (empty && node.updates.length > 1) {
        return {
          ...node,
          updates: node.updates.filter((u) => u !== assignment)
        };
      }
      // SET needs at least one assignment, even for a form with no edits.
      const stored = storedFields(node);
      const value = empty
        ? stored
        : sql`util.merge_custom_fields(${stored}::jsonb, ${JSON.stringify(patch)}::jsonb)`;
      const merged = ColumnUpdateNode.create(
        assignment.column,
        value.toOperationNode()
      );
      return {
        ...node,
        updates: node.updates.map((u) => (u === assignment ? merged : u))
      };
    },
    async transformResult({ result }) {
      return result;
    }
  };
}
