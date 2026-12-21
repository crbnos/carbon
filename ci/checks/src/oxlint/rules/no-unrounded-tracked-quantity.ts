// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  ancestors,
  calleeName,
  contains,
  memberName,
  type Node,
  type Rule,
  stringValue
} from "../syntax.ts";

/** The helpers that satisfy the standard at the write. */
const rounds = (node: Node) =>
  node.type === "CallExpression" &&
  /^(?:round|settleQuantity|resolveCountedEntity)$/.test(
    calleeName(node) ?? ""
  );

const isArithmetic = (node: Node) =>
  (node.type === "BinaryExpression" && /^[-+*/]$/.test(node.operator)) ||
  (node.type === "UnaryExpression" && node.operator === "-");

/** `….updateTable("trackedEntity")….set(…)` */
function setsTrackedEntity(node: Node): boolean {
  if (node.type !== "CallExpression" || memberName(node.callee) !== "set")
    return false;
  let chain: Node = node;
  while (
    chain.type === "CallExpression" &&
    chain.callee.type === "MemberExpression"
  ) {
    if (calleeName(chain) === "updateTable")
      return stringValue(chain.arguments[0]) === "trackedEntity";
    chain = chain.callee.object;
  }
  return false;
}

/** `entity.quantity`, `x.trackedEntity.quantity`, also inside `Number(…)`. */
function isEntityQuantity(node: Node): boolean {
  if (node.type === "CallExpression" && calleeName(node) === "Number")
    return node.arguments.some(isEntityQuantity);
  if (node.type !== "MemberExpression" || memberName(node) !== "quantity")
    return false;
  const { object } = node;
  const row = object.type === "Identifier" ? object.name : memberName(object);
  return /[Ee]ntity\w*$/.test(row ?? "");
}

/** `> 0`, `!== 1`, `=== null`: "is there any stock", "is this a serial". */
const isConstant = (node: Node) =>
  node.type === "Literal" ||
  (node.type === "UnaryExpression" && node.argument.type === "Literal") ||
  (node.type === "Identifier" && node.name === "undefined");

/**
 * A tracked entity's quantity is the physical truth about a lot on a shelf, and
 * `trackedEntity.quantity` is a bare NUMERIC, so whatever float a writer hands
 * it is what is stored. Two defect classes follow, and both shipped:
 *
 * 1. Unrounded arithmetic reaching storage. A lot left holding
 *    `0.020000000000000018` after an earlier split reads "0.02" in every UI and
 *    behaves like 0.02 nowhere. Round at the persist boundary with `round()`,
 *    or better `settleQuantity()` (`entity-drain.ts`), which rounds, refuses a
 *    negative, and applies the drain-to-Consumed rule in one step.
 * 2. A raw compare on that stored float deciding a split. `entity.quantity !==
 *    drawn` reads a residue full draw as PARTIAL, and the split builder then
 *    throws its own `draw >= parentQty` guard as a 500 on a legitimate full
 *    pick, or mints a child entity holding 1.8e-17. Use `isFullDraw()`
 *    (`batch-split.ts`, the one split gate, so a caller's decision and the
 *    builder's guard can never disagree) or `equals()` on rounded values.
 *
 * The rule reports only what one file can prove: arithmetic spelled out in the
 * `.set`, unless that expression itself is rounded, and a compare of a
 * `.quantity` read straight off a row. Two locals are presumed rounded where
 * they were defined. See `apps/erp/app/modules/inventory/docs/traceability-model.md`
 * and `.claude/rules/numeric-precision.md`.
 */
export const noUnroundedTrackedQuantity: Rule = {
  create(context) {
    return {
      Property(node) {
        if (
          node.key.type !== "Identifier" ||
          node.key.name !== "quantity" ||
          !contains(context, node.value, isArithmetic) ||
          contains(context, node.value, rounds)
        )
          return;
        for (const around of ancestors(node)) {
          if (rounds(around)) return;
          if (!setsTrackedEntity(around)) continue;
          context.report({
            node,
            message:
              "Unrounded arithmetic written to trackedEntity.quantity — the column is bare NUMERIC, so this float is what gets stored. Round at the persist boundary with round(), or settle the whole write with settleQuantity() from @carbon/utils."
          });
          return;
        }
      },
      BinaryExpression(node) {
        const { left, operator, right } = node;
        if (!/^(?:[=!]==|[<>]=?)$/.test(operator)) return;
        if (!isEntityQuantity(left) && !isEntityQuantity(right)) return;
        if (isConstant(left) || isConstant(right)) return;
        context.report({
          node,
          message:
            "Raw compare on a stored tracked-entity quantity — a residue value (0.020000000000000018) makes a full draw read as partial. Use isFullDraw() from @carbon/utils for a split gate, or round both sides."
        });
      }
    };
  }
};
