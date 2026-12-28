// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodFlowCorrection } from "../../items.utils";
import type { FlowInput, FlowOperation, FlowPart } from "./flow-input";
import { type FlowEdge, layoutMethodFlow } from "./flow-layout";
import type { RowKey } from "./state/model";

const op = (
  name: string,
  overrides: Partial<FlowOperation> = {}
): FlowOperation => ({
  key: `operation:${name}` as RowKey,
  id: name,
  number: 0,
  operationOrder: "After Previous",
  operationType: "Process",
  description: name,
  processId: null,
  workCenterId: "wc",
  operationSupplierProcessId: null,
  procedureId: null,
  steps: [],
  parameterCount: 0,
  toolCount: 0,
  parts: [],
  change: { isNew: false, edited: false, moved: false },
  ...overrides,
  label: overrides.label ?? String(overrides.number ?? 0)
});

const listStep = (name: string) => ({
  key: `step:${name}` as RowKey,
  id: name,
  name,
  type: "List" as const,
  listValues: ["OK", "Loose", "Tight"],
  minValue: null,
  maxValue: null,
  unitOfMeasureCode: null
});

const correction = (
  id: string,
  overrides: Partial<MethodFlowCorrection> = {}
): MethodFlowCorrection => ({
  id,
  name: id,
  returnTo: "Re-inspect",
  targetOperationKey: null,
  targetStepKey: null,
  maxAttempts: null,
  operations: [
    {
      key: `${id}-1`,
      order: 1,
      operationOrder: "After Previous",
      operationType: "Process",
      description: "Fix",
      processId: null,
      workCenterId: null,
      operationSupplierProcessId: null,
      steps: [],
      toolCount: 0
    }
  ],
  materials: [],
  triggers: [],
  ...overrides
});

const layout = (overrides: Partial<FlowInput>) =>
  layoutMethodFlow({
    operations: [],
    unassignedParts: [],
    corrections: [],
    rework: [],
    deleted: [],
    offOperationKeys: new Set(),
    offStepIds: new Set(),
    ...overrides
  });

const placeOf = (result: ReturnType<typeof layout>, id: string) => {
  const node = result.nodes.find((n) => n.id === id);
  return node && { column: node.column, lane: node.lane, slot: node.slot };
};

const edgesOf = (result: ReturnType<typeof layout>, kind: FlowEdge["kind"]) =>
  result.edges
    .filter((e) => e.kind === kind)
    .map(({ source, target, label }) => ({ source, target, label }));

// Op 20 checks the torque: Loose goes to Re-torque, Tight to Sand.
const torque = () => {
  const step = listStep("torque");
  return {
    operations: [op("op10"), op("op20", { steps: [step] }), op("op30")],
    step
  };
};

describe("layoutMethodFlow", () => {
  it("places a single operation in column 0 and links it to done", () => {
    const result = layout({ operations: [op("op10")] });
    expect(placeOf(result, "op:operation:op10")).toEqual({
      column: 0,
      lane: 0,
      slot: 0
    });
    expect(placeOf(result, "end:done")).toEqual({
      column: 1,
      lane: 0,
      slot: 0
    });
    expect(edgesOf(result, "main")).toEqual([
      { source: "op:operation:op10", target: "end:done", label: null }
    ]);
  });

  it("stacks a With Previous operation in the column before it and adds a join point", () => {
    const result = layout({
      operations: [
        op("op10"),
        op("op20"),
        op("op30", { operationOrder: "With Previous" })
      ]
    });
    expect(placeOf(result, "op:operation:op20")).toEqual({
      column: 1,
      lane: 0,
      slot: 0
    });
    expect(placeOf(result, "op:operation:op30")).toEqual({
      column: 1,
      lane: 0,
      slot: 1
    });
    expect(placeOf(result, "join:main:0")).toEqual({
      column: 0.75,
      lane: 0,
      slot: 0
    });
    expect(edgesOf(result, "main")).toEqual([
      { source: "op:operation:op10", target: "join:main:0", label: null },
      { source: "join:main:0", target: "op:operation:op20", label: null },
      { source: "join:main:0", target: "op:operation:op30", label: null },
      { source: "op:operation:op20", target: "join:main:1", label: null },
      { source: "op:operation:op30", target: "join:main:1", label: null },
      { source: "join:main:1", target: "end:done", label: null }
    ]);
  });

  it("joins operations that run together into the one after them", () => {
    // 8a and 8b run together; both feed Op 9.
    const result = layout({
      operations: [
        op("op7"),
        op("op8a"),
        op("op8b", { operationOrder: "With Previous" }),
        op("op9")
      ]
    });
    expect(placeOf(result, "op:operation:op9")?.column).toBe(2);
    expect(edgesOf(result, "main")).toEqual([
      { source: "op:operation:op7", target: "join:main:0", label: null },
      { source: "join:main:0", target: "op:operation:op8a", label: null },
      { source: "join:main:0", target: "op:operation:op8b", label: null },
      { source: "op:operation:op8a", target: "join:main:1", label: null },
      { source: "op:operation:op8b", target: "join:main:1", label: null },
      { source: "join:main:1", target: "op:operation:op9", label: null },
      { source: "op:operation:op9", target: "end:done", label: null }
    ]);
  });

  it("starts a new column when the first operation is With Previous", () => {
    const result = layout({
      operations: [op("op10", { operationOrder: "With Previous" }), op("op20")]
    });
    expect(placeOf(result, "op:operation:op10")?.column).toBe(0);
    expect(placeOf(result, "op:operation:op20")?.column).toBe(1);
    expect(result.nodes.some((n) => n.kind === "join")).toBe(false);
  });

  // An item method's trigger names its step by key, not by the row's id.
  it("labels a result arrow from triggers that name their step by key", () => {
    const { operations, step } = torque();
    const result = layout({
      operations,
      corrections: [
        correction("retorque", {
          triggers: [
            { stepId: step.key, listValue: "Loose", measurementCondition: null }
          ]
        })
      ]
    });
    expect(edgesOf(result, "result")).toEqual([
      {
        source: "decision:step:torque",
        target: "correction:retorque",
        label: { result: "list", value: "Loose" }
      }
    ]);
  });

  it("draws a decision point with one result edge per correction and an other edge", () => {
    const { operations, step } = torque();
    const result = layout({
      operations,
      corrections: [
        correction("retorque", {
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null }
          ]
        }),
        correction("sand", {
          triggers: [
            { stepId: step.id, listValue: "Tight", measurementCondition: null }
          ]
        })
      ]
    });
    expect(placeOf(result, "decision:step:torque")).toEqual({
      column: 1.5,
      lane: 0,
      slot: 0
    });
    expect(edgesOf(result, "result")).toEqual([
      {
        source: "decision:step:torque",
        target: "correction:retorque",
        label: { result: "list", value: "Loose" }
      },
      {
        source: "decision:step:torque",
        target: "correction:sand",
        label: { result: "list", value: "Tight" }
      }
    ]);
    expect(edgesOf(result, "other")).toEqual([
      {
        source: "decision:step:torque",
        target: "op:operation:op30",
        label: { other: true }
      }
    ]);
    expect(placeOf(result, "correction:retorque")).toEqual({
      column: 1,
      lane: 1,
      slot: 0
    });
    expect(placeOf(result, "correction:sand")?.lane).toBe(2);
  });

  it("joins the results that lead to the same correction on one arrow", () => {
    const { operations, step } = torque();
    const result = layout({
      operations,
      corrections: [
        correction("retorque", {
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null },
            { stepId: step.id, listValue: "Tight", measurementCondition: null }
          ]
        })
      ]
    });
    expect(edgesOf(result, "result")).toEqual([
      {
        source: "decision:step:torque",
        target: "correction:retorque",
        label: { result: "list", value: "Loose, Tight" }
      }
    ]);
  });

  it("returns a Re-inspect correction to each triggering operation with its limit", () => {
    const { operations, step } = torque();
    const result = layout({
      operations,
      corrections: [
        correction("retorque", {
          maxAttempts: 3,
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null }
          ]
        })
      ]
    });
    expect(edgesOf(result, "return")).toEqual([
      {
        source: "correction:retorque",
        target: "op:operation:op20",
        label: { reinspect: 3 }
      }
    ]);
  });

  it("returns a Continue correction to the next column, or to done after the last", () => {
    const step = listStep("torque");
    const measured = { ...step, key: "step:gauge" as RowKey, id: "gauge" };
    const result = layout({
      operations: [
        op("op10", { steps: [step] }),
        op("op20", { steps: [measured] })
      ],
      corrections: [
        correction("sand", {
          returnTo: "Continue",
          triggers: [
            {
              stepId: "torque",
              listValue: "Tight",
              measurementCondition: null
            },
            {
              stepId: "gauge",
              listValue: null,
              measurementCondition: "Above Maximum"
            }
          ]
        })
      ]
    });
    expect(edgesOf(result, "return")).toEqual([
      {
        source: "correction:sand",
        target: "op:operation:op20",
        label: { continue: true }
      },
      {
        source: "correction:sand",
        target: "end:done",
        label: { continue: true }
      }
    ]);
    expect(
      edgesOf(result, "result").find((e) => e.source === "decision:step:gauge")
        ?.label
    ).toEqual({ result: "above" });
  });

  it("stacks a column's Re-inspect cards first and its Continue cards last, whatever their names", () => {
    const step = listStep("torque");
    const trigger = (listValue: string) => [
      { stepId: step.id, listValue, measurementCondition: null }
    ];
    const result = layout({
      operations: [
        op("op10", { number: 1 }),
        op("op20", { number: 2, steps: [step] })
      ],
      corrections: [
        correction("a-touch-up", {
          returnTo: "Continue",
          triggers: trigger("OK")
        }),
        correction("b-rebuild", {
          returnTo: "Earlier Operation",
          targetOperationKey: "operation:op10",
          triggers: trigger("Loose")
        }),
        correction("c-retorque", { triggers: trigger("Tight") })
      ]
    });
    expect(
      ["c-retorque", "b-rebuild", "a-touch-up"].map(
        (id) => placeOf(result, `correction:${id}`)?.lane
      )
    ).toEqual([1, 2, 3]);
  });

  it("sends an Earlier Operation correction back to its operation once, with its limit", () => {
    const step = listStep("torque");
    const operations = [
      op("op10", { number: 1 }),
      op("op20", { number: 2 }),
      op("op30", { number: 3, steps: [step] })
    ];
    const result = layout({
      operations,
      corrections: [
        correction("recut", {
          returnTo: "Earlier Operation",
          targetOperationKey: "operation:op20",
          maxAttempts: 2,
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null },
            { stepId: step.id, listValue: "Tight", measurementCondition: null }
          ]
        })
      ]
    });
    expect(edgesOf(result, "return")).toEqual([
      {
        source: "correction:recut",
        target: "op:operation:op20",
        label: { back: { label: "2", attempts: 2 } }
      }
    ]);
    const card = result.nodes.find((n) => n.id === "correction:recut");
    expect(card?.kind === "correction" && card.back).toEqual({
      to: "2",
      through: "3"
    });
  });

  it("says which step the check is, and which step a correction goes back to", () => {
    const [wipe, check, pack] = ["wipe", "check", "pack"].map((id) =>
      listStep(id)
    );
    const [clean, press] = ["clean", "press"].map((id) => listStep(id));
    const triggers = (listValue: string) => [
      { stepId: check!.id, listValue, measurementCondition: null }
    ];
    const result = layout({
      operations: [
        op("op10", { number: 1, steps: [clean!, press!] }),
        op("op20", { number: 2, steps: [wipe!, check!, pack!] })
      ],
      corrections: [
        correction("redo", {
          returnTo: "Earlier Operation",
          targetOperationKey: "operation:op10",
          targetStepKey: press!.key,
          triggers: triggers("Loose")
        }),
        correction("wipe-again", {
          targetStepKey: check!.key,
          maxAttempts: 3,
          triggers: triggers("Tight")
        })
      ]
    });

    const decision = result.nodes.find((n) => n.kind === "decision");
    expect(decision?.kind === "decision" && decision.steps).toMatchObject([
      { number: 2, of: 3 }
    ]);
    expect(edgesOf(result, "return").map((e) => e.label)).toEqual(
      expect.arrayContaining([
        { back: { label: "1", step: 2, attempts: null } },
        { reinspect: 3, step: 2 }
      ])
    );
    const card = result.nodes.find((n) => n.id === "correction:redo");
    expect(card?.kind === "correction" && card.startsAt).toEqual({
      number: 2,
      name: press!.name
    });
  });

  it("draws no return for an Earlier Operation correction whose operation is gone", () => {
    const { operations, step } = torque();
    const result = layout({
      operations,
      corrections: [
        correction("recut", {
          returnTo: "Earlier Operation",
          targetOperationKey: null,
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null }
          ]
        })
      ]
    });
    expect(edgesOf(result, "return")).toEqual([]);
    const card = result.nodes.find((n) => n.id === "correction:recut");
    expect(card?.kind === "correction" && card.back).toBeNull();
  });

  it("draws no box and no return for an operation that is off", () => {
    const step = listStep("torque");
    // Op 20 is off: left out of the operations, its number kept by the rest.
    const result = layout({
      operations: [
        op("op10", { number: 1 }),
        op("op30", { number: 3, steps: [step] })
      ],
      offOperationKeys: new Set(["operation:op20"]),
      corrections: [
        correction("recut", {
          returnTo: "Earlier Operation",
          targetOperationKey: "operation:op20",
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null }
          ]
        })
      ]
    });
    expect(result.nodes.some((n) => n.id === "op:operation:op20")).toBe(false);
    expect(edgesOf(result, "return")).toEqual([]);
    const card = result.nodes.find((n) => n.id === "correction:recut");
    expect(card?.kind === "correction" && card.back).toBeNull();
  });

  it("exits past the attempt limit to Scrap or a quality issue", () => {
    const { operations, step } = torque();
    const result = layout({
      operations,
      corrections: [
        correction("retorque", {
          maxAttempts: 2,
          triggers: [
            { stepId: step.id, listValue: "Loose", measurementCondition: null }
          ]
        })
      ]
    });
    // Above its decision point, away from the rework below it.
    expect(placeOf(result, "end:scrap:step:torque")).toEqual({
      column: 1.5,
      lane: -1,
      slot: 0
    });
    expect(edgesOf(result, "exit")).toEqual([
      {
        source: "decision:step:torque",
        target: "end:scrap:step:torque",
        label: { attempts: 2 }
      }
    ]);
  });

  it("places a correction with no trigger at the end with no edge in", () => {
    const result = layout({
      operations: [op("op10"), op("op20")],
      corrections: [correction("spare")]
    });
    expect(placeOf(result, "correction:spare")).toEqual({
      column: 2,
      lane: 1,
      slot: 0
    });
    expect(result.edges.some((e) => e.target === "correction:spare")).toBe(
      false
    );
  });

  it("adds a reject exit to every Inspection operation", () => {
    const result = layout({
      operations: [op("op10"), op("op20", { operationType: "Inspection" })]
    });
    expect(placeOf(result, "end:reject:operation:op20")).toEqual({
      column: 1,
      lane: -1,
      slot: 0
    });
    expect(edgesOf(result, "reject")).toEqual([
      {
        source: "op:operation:op20",
        target: "end:reject:operation:op20",
        label: { reject: true }
      }
    ]);
  });

  it("moves a job's rework operations into a lane with a quantity edge", () => {
    const result = layout({
      operations: [op("op10"), op("op20"), op("rw1"), op("rw2")],
      corrections: [correction("retorque")],
      rework: [
        {
          id: "run",
          triggeredAtOperationId: "op20",
          targetOperationId: "op20",
          correctionId: "retorque",
          quantity: 2,
          reason: "Loose nut",
          operationIds: ["rw1", "rw2"]
        }
      ]
    });
    expect(placeOf(result, "op:operation:rw1")).toEqual({
      column: 1,
      lane: 2,
      slot: 0
    });
    expect(placeOf(result, "op:operation:rw2")).toEqual({
      column: 2,
      lane: 2,
      slot: 0
    });
    expect(result.nodes.find((n) => n.id === "lane:rework:run")).toMatchObject({
      label: { correction: "retorque" }
    });
    expect(edgesOf(result, "rework")).toEqual([
      {
        source: "op:operation:op20",
        target: "op:operation:rw1",
        label: { quantity: 2 }
      }
    ]);
    expect(placeOf(result, "end:done")?.column).toBe(2);
  });

  it("places a deleted operation as a ghost beside the operation before it", () => {
    const result = layout({
      operations: [op("op10", { number: 10 }), op("op30", { number: 30 })],
      deleted: [op("op20", { number: 20 })]
    });
    expect(
      result.nodes.find((n) => n.id === "ghost:operation:op20")
    ).toMatchObject({
      kind: "operation",
      ghost: true,
      column: 0,
      lane: 0,
      slot: 1
    });
    expect(
      result.edges.some(
        (e) => e.source.startsWith("ghost:") || e.target.startsWith("ghost:")
      )
    ).toBe(false);
  });

  // A kit issued at one operation carries its parts to the steps that use them.
  it("draws one use line from a kit's box to each later box that uses its parts, none to its own", () => {
    const kit: FlowPart = {
      key: "material:kit" as RowKey,
      itemId: "KIT",
      quantity: 1,
      methodType: "Make to Order",
      childMethodId: null,
      kitItemIds: ["BOLT", "NUT"],
      consumption: {
        source: { type: "make", issuesPartsHere: true },
        tracking: "Inventory",
        consumption: { type: "made" },
        at: { operationId: "operation:op10", byDefault: false }
      },
      usedAt: ["operation:op10", "operation:op30"] as RowKey[]
    };
    const result = layout({
      operations: [op("op10", { parts: [kit] }), op("op20"), op("op30")]
    });
    expect(edgesOf(result, "use")).toEqual([
      { source: "op:operation:op10", target: "op:operation:op30", label: null }
    ]);
  });

  // Op 4 measures the blade speed and listens for noise: either sends the fan
  // to the same correction.
  it("gives an operation whose steps both lead to a correction one decision point, one Other results arrow and one result arrow", () => {
    const speed = {
      key: "step:speed" as RowKey,
      id: "speed",
      name: "Measure blade speed at full power",
      type: "Measurement" as const,
      listValues: [],
      minValue: 1100,
      maxValue: 1300,
      unitOfMeasureCode: "rpm"
    };
    const noise = { ...listStep("noise"), listValues: ["Quiet", "Noisy"] };
    const result = layout({
      operations: [op("op30"), op("op40", { steps: [speed, noise] })],
      corrections: [
        correction("balance", {
          maxAttempts: 2,
          triggers: [
            {
              stepId: "speed",
              listValue: null,
              measurementCondition: "Above Maximum"
            },
            { stepId: "noise", listValue: "Noisy", measurementCondition: null }
          ]
        })
      ]
    });

    const decisions = result.nodes.filter((n) => n.kind === "decision");
    expect(decisions.map((n) => n.id)).toEqual(["decision:step:speed"]);
    expect(
      decisions.flatMap((n) =>
        n.kind === "decision" ? n.steps.map(({ step }) => step.name) : []
      )
    ).toEqual(["Measure blade speed at full power", "noise"]);
    expect(edgesOf(result, "other")).toEqual([
      {
        source: "decision:step:speed",
        target: "end:done",
        label: { other: true }
      }
    ]);
    expect(edgesOf(result, "result")).toEqual([
      {
        source: "decision:step:speed",
        target: "correction:balance",
        label: {
          results: [{ result: "list", value: "Noisy" }, { result: "above" }]
        }
      }
    ]);
    expect(edgesOf(result, "exit")).toHaveLength(1);
    // No two boxes, and so none of their labels, share a place.
    const places = result.nodes.map((n) => `${n.column}:${n.lane}:${n.slot}`);
    expect(new Set(places).size).toBe(places.length);
    // The correction's card still names each step that leads to it.
    const card = result.nodes.find((n) => n.id === "correction:balance");
    expect(card?.kind === "correction" && card.triggers).toEqual([
      {
        stepName: "Measure blade speed at full power",
        label: { result: "above" }
      },
      { stepName: "noise", label: { result: "list", value: "Noisy" } }
    ]);
  });

  it("draws an empty method as no nodes", () => {
    expect(layout({})).toEqual({ nodes: [], edges: [] });
  });
});
