// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { emptyDefinition, readWorkflowVersion } from "./normalize";

const triggerNode = {
  id: "n1",
  type: "trigger",
  position: { x: 0, y: 0 },
  data: { events: ["purchaseOrder.status.changed"], origin: "Both" }
};

/** The definition, or a failure message, so assertions read either way. */
const read = (row: unknown) => {
  const result = readWorkflowVersion(row);
  return result.ok ? result.definition : result;
};

describe("readWorkflowVersion", () => {
  it("reads an undefined row as an empty canvas", () => {
    expect(read(undefined)).toEqual(emptyDefinition());
  });

  it("treats a missing formatVersion as v1, so its migration is not skipped", () => {
    const result = readWorkflowVersion({
      nodes: [
        triggerNode,
        {
          id: "n2",
          type: "lookup",
          position: { x: 1, y: 1 },
          data: {
            entity: "purchaseOrder",
            returns: "one",
            match: [
              {
                left: {
                  kind: "literal",
                  type: { kind: "primitive", of: "string" },
                  value: "a"
                },
                operator: "eq",
                right: {
                  kind: "literal",
                  type: { kind: "primitive", of: "string" },
                  value: "b"
                }
              }
            ]
          }
        }
      ]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definition.formatVersion).toBe(4);
    expect(result.definition.nodes[1]).toMatchObject({
      type: "lookup",
      data: { entity: "purchaseOrder", match: [] }
    });
  });

  describe("reports failure instead of silently returning a blank canvas", () => {
    it("rejects an unknown node type", () => {
      const result = readWorkflowVersion({
        formatVersion: 1,
        nodes: [{ ...triggerNode, type: "teleport" }],
        edges: []
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure).toBe("invalid");
    });

    it("rejects a document written by a newer release rather than emptying it", () => {
      const result = readWorkflowVersion({
        formatVersion: 5,
        nodes: [{ id: "n1", type: "brandNewKind", position: { x: 0, y: 0 } }],
        edges: []
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure).toBe("future-format");
    });
  });

  it("hands out a fresh empty canvas each time, so no caller can poison it", () => {
    const first = emptyDefinition();
    first.nodes.push(triggerNode as never);
    expect(emptyDefinition().nodes).toHaveLength(0);
  });

  describe("v2 → v3 migration: backfills node names", () => {
    it("reading the same document twice produces identical names", () => {
      const row = {
        formatVersion: 2,
        nodes: [
          {
            id: "n1",
            type: "trigger",
            position: { x: 0, y: 0 },
            data: { events: [], origin: "Both" }
          },
          {
            id: "n2",
            type: "action",
            position: { x: 1, y: 0 },
            data: { action: "", inputs: {} }
          }
        ],
        edges: []
      };
      const first = readWorkflowVersion(row);
      const second = readWorkflowVersion(row);
      expect(first).toEqual(second);
    });
  });
});
