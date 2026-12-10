// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import { applyChanges } from "./apply-changes";
import { buildWhereUsed, cellDropChanges, NO_OPERATION } from "./where-used";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

const head: MethodDocument = {
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 1,
    status: "Draft",
    itemId: "ASSY",
    readableId: "ASSY",
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      row("op30", { order: 3, description: "Assemble", makeMethodId: "mm" }),
      row("op10", { order: 1, description: "Kit", makeMethodId: "mm" }),
      row("op20", { order: 2, description: "Join", makeMethodId: "mm" })
    ],
    step: [
      row("s20", { operationId: "op20", sortOrder: 1, name: "Fasten" }),
      row("s30", { operationId: "op30", sortOrder: 1, name: "Torque" })
    ],
    slide: [],
    parameter: [],
    tool: [
      row("t20", { operationId: "op20", toolId: "WRENCH", quantity: 1 }),
      row("t30", { operationId: "op30", toolId: "WRENCH", quantity: 1 })
    ],
    material: [
      row("kit", {
        makeMethodId: "mm",
        methodOperationId: "op10",
        itemId: "KIT-1",
        quantity: 1,
        kit: true,
        order: 1
      }),
      row("glue", {
        makeMethodId: "mm",
        methodOperationId: null,
        itemId: "GLUE",
        quantity: 2,
        order: 2
      })
    ]
  },
  toolSteps: [{ toolId: "t20", stepId: "s20" }],
  materialSteps: [],
  materialUses: [
    {
      id: "u20",
      kitMaterialId: "kit",
      itemId: "BOLT",
      stepId: "s20",
      quantity: 4
    },
    {
      id: "u30",
      kitMaterialId: "kit",
      itemId: "BOLT",
      stepId: "s30",
      quantity: 4
    }
  ],
  kitContents: new Map([["kit", new Map([["BOLT", 8]])]]),
  labels: {
    items: {},
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {}
  }
};

const whereUsed = (changes: Parameters<typeof applyChanges>[1] = []) =>
  buildWhereUsed(applyChanges(head, changes), "methodOperationId");

describe("buildWhereUsed", () => {
  it("orders the columns by operation and keeps parts on no operation", () => {
    const matrix = whereUsed();
    expect(matrix.operations.map((op) => op.id)).toEqual([
      "op10",
      "op20",
      "op30"
    ]);
    expect(matrix.hasNoOperation).toBe(true);
    const glue = matrix.rows.find((r) => r.itemId === "GLUE")!;
    expect(glue.cells.get(NO_OPERATION)?.quantity).toBe(2);
  });

  it("shows a kit part at each point of use and totals it at the quantity per kit", () => {
    const bolt = whereUsed().rows.find((r) => r.itemId === "BOLT")!;
    expect(bolt.via).toEqual({ kitLineageId: "L-kit", kitItemId: "KIT-1" });
    expect(bolt.cells.get("L-op20")).toEqual({
      quantity: 4,
      steps: ["Fasten"],
      sources: []
    });
    expect(bolt.cells.get("L-op30")?.steps).toEqual(["Torque"]);
    expect(bolt.total).toBe(8);
  });

  it("puts a kit's parts right after the kit", () => {
    expect(whereUsed().rows.map((r) => r.key)).toEqual([
      "material:KIT-1",
      "kit:L-kit:BOLT",
      "material:GLUE",
      "tool:WRENCH"
    ]);
  });

  it("gives one row per tool with a cell per operation and the steps that use it", () => {
    const wrench = whereUsed().rows.find((r) => r.key === "tool:WRENCH")!;
    expect(wrench.cells.get("L-op20")?.steps).toEqual(["Fasten"]);
    expect(wrench.cells.get("L-op30")?.steps).toEqual([]);
    expect(wrench.total).toBe(2);
  });

  it("leaves deleted rows out", () => {
    const matrix = whereUsed([
      { op: "delete", entity: "material", lineageId: "L-glue" }
    ]);
    expect(matrix.rows.some((r) => r.itemId === "GLUE")).toBe(false);
    expect(matrix.hasNoOperation).toBe(false);
  });
});

describe("cellDropChanges", () => {
  const wrench = () => whereUsed().rows.find((r) => r.key === "tool:WRENCH")!;

  it("moves each row the cell stands for", () => {
    expect(
      cellDropChanges(wrench().cells.get("L-op20")!, "L-op20", "L-op10")
    ).toEqual([
      {
        op: "move",
        entity: "tool",
        lineageId: "L-t20",
        to: { operation: { lineageId: "L-op10" } }
      }
    ]);
  });

  it("takes a part off every operation, but never a tool", () => {
    const glue = whereUsed().rows.find((r) => r.itemId === "KIT-1")!;
    expect(
      cellDropChanges(glue.cells.get("L-op10")!, "L-op10", NO_OPERATION)
    ).toEqual([
      {
        op: "move",
        entity: "material",
        lineageId: "L-kit",
        to: { operation: null }
      }
    ]);
    expect(
      cellDropChanges(wrench().cells.get("L-op20")!, "L-op20", NO_OPERATION)
    ).toEqual([]);
  });

  it("makes nothing for a drop on its own column or a kit part's use", () => {
    expect(
      cellDropChanges(wrench().cells.get("L-op20")!, "L-op20", "L-op20")
    ).toEqual([]);
    const bolt = whereUsed().rows.find((r) => r.itemId === "BOLT")!;
    expect(
      cellDropChanges(bolt.cells.get("L-op20")!, "L-op20", "L-op30")
    ).toEqual([]);
  });
});
