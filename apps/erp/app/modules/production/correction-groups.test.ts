// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  correctionDependencyEdges,
  correctionInitialStatuses,
  correctionTarget,
  matchOperationsByOrder,
  matchStepsByName,
  reworkPath,
  stepsFrom
} from "./production.service";

describe("correctionDependencyEdges", () => {
  const groups = [["teardown"], ["clean", "inspect-parts"], ["retorque"]];

  it("makes each group wait for the whole group before it", () => {
    const edges = correctionDependencyEdges({
      groups,
      copyOperationIds: [],
      downstreamOperationIds: []
    });
    expect(edges).toEqual([
      { operationId: "clean", dependsOnId: "teardown" },
      { operationId: "inspect-parts", dependsOnId: "teardown" },
      { operationId: "retorque", dependsOnId: "clean" },
      { operationId: "retorque", dependsOnId: "inspect-parts" }
    ]);
  });

  it("re-inspects after the last group, and the routing waits for it", () => {
    const edges = correctionDependencyEdges({
      groups: [["sand"]],
      copyOperationIds: ["check-copy"],
      downstreamOperationIds: ["next-op"]
    });
    expect(edges).toEqual([
      { operationId: "check-copy", dependsOnId: "sand" },
      { operationId: "next-op", dependsOnId: "check-copy" }
    ]);
  });

  it("chains the copies of an earlier operation, and the routing waits for the last", () => {
    const edges = correctionDependencyEdges({
      groups: [["a"], ["b", "c"]],
      copyOperationIds: ["op2-copy", "op3-copy"],
      downstreamOperationIds: ["op4"]
    });
    expect(edges).toEqual([
      { operationId: "b", dependsOnId: "a" },
      { operationId: "c", dependsOnId: "a" },
      { operationId: "op2-copy", dependsOnId: "b" },
      { operationId: "op2-copy", dependsOnId: "c" },
      { operationId: "op3-copy", dependsOnId: "op2-copy" },
      { operationId: "op4", dependsOnId: "op3-copy" }
    ]);
  });

  it("with Continue, the routing waits for the whole last group", () => {
    const edges = correctionDependencyEdges({
      groups: [["a"], ["b", "c"]],
      copyOperationIds: [],
      downstreamOperationIds: ["next-op"]
    });
    expect(edges).toContainEqual({ operationId: "next-op", dependsOnId: "b" });
    expect(edges).toContainEqual({ operationId: "next-op", dependsOnId: "c" });
  });
});

describe("correctionInitialStatuses", () => {
  it("makes every operation of the first group Ready", () => {
    // A With Previous operation joins the first group, which waits on
    // nothing, so it must not start Waiting with no dependency to clear it.
    expect(
      correctionInitialStatuses([
        { operationOrder: "After Previous" },
        { operationOrder: "With Previous" },
        { operationOrder: "After Previous" }
      ])
    ).toEqual(["Ready", "Ready", "Waiting"]);
  });
});

describe("matchStepsByName", () => {
  const step = (
    id: string,
    operationOrder: number,
    name: string,
    type = "List",
    sortOrder = 1
  ) => ({ id, operationOrder, name, type, sortOrder });

  it("drops a step the copy renamed, retyped or moved", () => {
    expect(
      matchStepsByName(
        [step("m1", 3, "Check"), step("m2", 3, "Gap"), step("m3", 2, "Fit")],
        [
          step("j1", 3, "Check (rev)"),
          step("j2", 3, "Gap", "Value"),
          step("j3", 4, "Fit")
        ]
      )
    ).toEqual({});
  });

  it("pairs repeated names in sort order", () => {
    expect(
      matchStepsByName(
        [step("m1", 1, "Check", "List", 1), step("m2", 1, "Check", "List", 2)],
        [step("j2", 1, "Check", "List", 2), step("j1", 1, "Check", "List", 1)]
      )
    ).toEqual({ m1: "j1", m2: "j2" });
  });
});

describe("reworkPath", () => {
  const dependencies = [
    { operationId: "op2", dependsOnId: "op1" },
    { operationId: "op3", dependsOnId: "op2" },
    { operationId: "op4", dependsOnId: "op3" }
  ];

  it("runs from the target through the trigger, in routing order", () => {
    expect(reworkPath(dependencies, "op2", "op3")).toEqual(["op2", "op3"]);
    expect(reworkPath(dependencies, "op1", "op3")).toEqual([
      "op1",
      "op2",
      "op3"
    ]);
  });

  it("is the trigger alone when the target is the trigger", () => {
    expect(reworkPath(dependencies, "op3", "op3")).toEqual(["op3"]);
  });

  it("is null when the target is downstream of the trigger", () => {
    expect(reworkPath(dependencies, "op4", "op2")).toBeNull();
  });

  it("is null when the target is not on the job", () => {
    expect(reworkPath(dependencies, "elsewhere", "op3")).toBeNull();
  });
});

describe("correctionTarget", () => {
  const operationMap = { "mop-2": "jop-2" };
  const stepMap = { "mst-4": "jst-4" };

  it("moves an Earlier Operation target onto its copy", () => {
    expect(
      correctionTarget({
        returnTo: "Earlier Operation",
        targetId: "mop-2",
        stepId: "mst-4",
        operationMap,
        stepMap,
        unmatchedTargetReinspects: false
      })
    ).toEqual({
      returnTo: "Earlier Operation",
      targetId: "jop-2",
      stepId: "jst-4"
    });
  });

  it("leaves a target with no copy empty", () => {
    expect(
      correctionTarget({
        returnTo: "Earlier Operation",
        targetId: "mop-gone",
        stepId: "mst-4",
        operationMap,
        stepMap,
        unmatchedTargetReinspects: false
      })
    ).toEqual({ returnTo: "Earlier Operation", targetId: null, stepId: null });
  });

  it("re-inspects instead when asked to and the target has no copy", () => {
    expect(
      correctionTarget({
        returnTo: "Earlier Operation",
        targetId: "mop-gone",
        stepId: "mst-4",
        operationMap,
        stepMap,
        unmatchedTargetReinspects: true
      })
    ).toEqual({ returnTo: "Re-inspect", targetId: null, stepId: null });
  });

  it("gives other returns no target", () => {
    expect(
      correctionTarget({
        returnTo: "Continue",
        targetId: "mop-2",
        stepId: "mst-4",
        operationMap,
        stepMap,
        unmatchedTargetReinspects: true
      })
    ).toEqual({ returnTo: "Continue", targetId: null, stepId: null });
  });

  it("keeps the step a Re-inspect starts at, and none that has no copy", () => {
    const target = (stepId: string) =>
      correctionTarget({
        returnTo: "Re-inspect",
        targetId: null,
        stepId,
        operationMap,
        stepMap,
        unmatchedTargetReinspects: false
      }).stepId;
    expect(target("mst-4")).toBe("jst-4");
    expect(target("mst-gone")).toBeNull();
  });
});

describe("stepsFrom", () => {
  const steps = [
    { id: "s3", sortOrder: 3 },
    { id: "s1", sortOrder: 1 },
    { id: "s2", sortOrder: 2 }
  ];
  const from = (id: string | null) => stepsFrom(steps, id).map((s) => s.id);

  it("is the step and every one after it, in order", () => {
    expect(from("s2")).toEqual(["s2", "s3"]);
  });

  it("is every step when none is named, or one of another operation", () => {
    expect(from(null)).toEqual(["s1", "s2", "s3"]);
    expect(from("elsewhere")).toEqual(["s1", "s2", "s3"]);
  });
});

describe("matchOperationsByOrder", () => {
  it("pairs operations with the same order and leaves the rest out", () => {
    expect(
      matchOperationsByOrder(
        [
          { id: "m1", order: 1 },
          { id: "m2", order: "2" },
          { id: "m9", order: 9 }
        ],
        [
          { id: "j2", order: 2 },
          { id: "j1", order: "1" }
        ]
      )
    ).toEqual({ m1: "j1", m2: "j2" });
  });
});
