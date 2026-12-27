// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  bumpVersionLabel,
  changedOperationLineages,
  changeSizeBetween,
  changeSizeOf,
  type MethodSnapshot,
  methodVersionLabel,
  type RevisionChange,
  snapshotChanges
} from "./items.utils";

const update = (
  entity: RevisionChange["entity"],
  ...fields: string[]
): RevisionChange => ({
  entity,
  lineageId: `lin_${entity}`,
  op: "update",
  fields: Object.fromEntries(fields.map((f) => [f, { before: 1, after: 2 }]))
});
const op = (
  entity: RevisionChange["entity"],
  kind: RevisionChange["op"]
): RevisionChange => ({ entity, lineageId: `lin_${entity}`, op: kind });

describe("changeSizeOf", () => {
  it("is null for an empty change", () => {
    expect(changeSizeOf([])).toBeNull();
  });

  it("is a Patch when only the words an operator reads change", () => {
    expect(changeSizeOf([update("operation", "workInstruction")])).toBe(
      "Patch"
    );
    expect(changeSizeOf([update("step", "name", "description")])).toBe("Patch");
    expect(changeSizeOf([op("slide", "create")])).toBe("Patch");
    expect(changeSizeOf([update("workInstruction", "content")])).toBe("Patch");
  });

  it("is Minor when a value or setting changes, even beside text", () => {
    expect(changeSizeOf([update("operation", "laborTime")])).toBe("Minor");
    expect(
      changeSizeOf([update("step", "description"), update("step", "maxValue")])
    ).toBe("Minor");
  });

  it("is Minor when a part or tool is added or removed", () => {
    expect(changeSizeOf([op("material", "create")])).toBe("Minor");
    expect(changeSizeOf([op("tool", "delete")])).toBe("Minor");
  });

  it("is Major when an operation or step is added, removed, moved or reordered", () => {
    expect(changeSizeOf([op("operation", "create")])).toBe("Major");
    expect(changeSizeOf([op("step", "delete")])).toBe("Major");
    expect(changeSizeOf([op("step", "move")])).toBe("Major");
    expect(changeSizeOf([update("operation", "order")])).toBe("Major");
    expect(changeSizeOf([update("step", "sortOrder")])).toBe("Major");
  });

  // A correction is the exception path, not the routing every unit runs.
  it("is Minor at most when a correction, its triggers or its own operations change", () => {
    expect(changeSizeOf([op("correction", "create")])).toBe("Minor");
    expect(changeSizeOf([op("correctionTrigger", "delete")])).toBe("Minor");
    expect(
      changeSizeOf([{ ...op("operation", "create"), correctionId: "mcor_1" }])
    ).toBe("Minor");
    expect(
      changeSizeOf([{ ...update("step", "sortOrder"), correctionId: "mcor_1" }])
    ).toBe("Minor");
  });

  it("is a Patch when only a correction's name or description changes", () => {
    expect(changeSizeOf([update("correction", "name", "description")])).toBe(
      "Patch"
    );
    expect(changeSizeOf([update("correction", "maxAttempts")])).toBe("Minor");
  });

  it("is Major when an operation or step is turned off or on", () => {
    expect(changeSizeOf([update("step", "active")])).toBe("Major");
    expect(
      changeSizeOf([
        update("operation", "workInstruction"),
        update("operation", "active")
      ])
    ).toBe("Major");
  });
});

const snapshot = (
  rows: Partial<MethodSnapshot["rows"]>,
  links: Partial<Omit<MethodSnapshot, "rows">> = {}
): MethodSnapshot => ({
  rows: {
    operation: [],
    step: [],
    slide: [],
    parameter: [],
    tool: [],
    material: [],
    ...rows
  },
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  ...links
});

describe("changeSizeBetween", () => {
  const op1 = {
    lineage: "o1",
    order: 1,
    description: "Press",
    laborTime: 2,
    active: true
  };
  const step1 = {
    lineage: "s1",
    operation: "o1",
    name: "Seat",
    sortOrder: 1,
    active: true
  };
  const base = snapshot({ operation: [op1], step: [step1] });

  it("is null when nothing changed", () => {
    expect(changeSizeBetween(base, base)).toBeNull();
  });

  it("follows the rules of a single change", () => {
    expect(
      changeSizeBetween(
        base,
        snapshot({ operation: [op1], step: [{ ...step1, name: "Seat fully" }] })
      )
    ).toBe("Patch");
    expect(
      changeSizeBetween(
        base,
        snapshot({ operation: [{ ...op1, laborTime: 3 }], step: [step1] })
      )
    ).toBe("Minor");
    expect(
      changeSizeBetween(
        base,
        snapshot({ operation: [op1], step: [{ ...step1, active: false }] })
      )
    ).toBe("Major");
    expect(changeSizeBetween(base, snapshot({ operation: [op1] }))).toBe(
      "Major"
    );
  });

  it("counts a row of a snapshot taken before rows could be made invisible as visible", () => {
    const { active: _op, ...oldOp } = op1;
    const { active: _step, ...oldStep } = step1;
    const old = snapshot({ operation: [oldOp], step: [oldStep] });
    expect(changeSizeBetween(old, base)).toBeNull();
    expect(
      changeSizeBetween(
        old,
        snapshot({ operation: [op1], step: [{ ...step1, active: false }] })
      )
    ).toBe("Major");
  });

  it("is Major when a step moves to another operation", () => {
    const op2 = { ...op1, lineage: "o2", order: 2 };
    const before = snapshot({ operation: [op1, op2], step: [step1] });
    const after = snapshot({
      operation: [op1, op2],
      step: [{ ...step1, operation: "o2" }]
    });
    expect(changeSizeBetween(before, after)).toBe("Major");
  });

  it("is Minor when a part is linked to another step", () => {
    expect(
      changeSizeBetween(
        base,
        snapshot(
          { operation: [op1], step: [step1] },
          { materialSteps: [{ material: "m1", step: "s1", quantity: 1 }] }
        )
      )
    ).toBe("Minor");
  });
});

describe("changeSizeBetween, a correction's own rows", () => {
  const rework = {
    lineage: "c-o1",
    order: 1,
    description: "Regrind",
    laborTime: 5,
    active: true
  };
  const check = {
    lineage: "c-s1",
    operation: "c-o1",
    name: "Measure",
    sortOrder: 1,
    active: true
  };
  const routing = { lineage: "o1", order: 1, description: "Press" };
  const withCorrection = (
    own: Partial<MethodSnapshot["rows"]>,
    links: Partial<Omit<MethodSnapshot, "rows">> = {}
  ): MethodSnapshot => ({
    ...snapshot({ operation: [routing] }),
    correctionRows: { Regrind: snapshot(own, links) }
  });
  const base = withCorrection({ operation: [rework], step: [check] });

  it("is null when a correction's own rows did not change", () => {
    expect(changeSizeBetween(base, structuredClone(base))).toBeNull();
  });

  it("is Minor at most when a correction's own operation or step is added, removed or moved", () => {
    expect(
      changeSizeBetween(
        base,
        withCorrection({
          operation: [rework, { ...rework, lineage: "c-o2", order: 2 }],
          step: [check]
        })
      )
    ).toBe("Minor");
    expect(
      changeSizeBetween(base, withCorrection({ operation: [rework] }))
    ).toBe("Minor");
    expect(
      changeSizeBetween(
        base,
        withCorrection({
          operation: [rework],
          step: [{ ...check, sortOrder: 2, active: false }]
        })
      )
    ).toBe("Minor");
    expect(
      changeSizeBetween(
        snapshot({ operation: [routing] }),
        withCorrection({ operation: [rework] })
      )
    ).toBe("Minor");
  });

  it("is Minor when a correction's own part, tool or parameter changes", () => {
    expect(
      changeSizeBetween(
        base,
        withCorrection({
          operation: [rework],
          step: [check],
          material: [{ lineage: "c-m1", operation: "c-o1", itemId: "i1" }]
        })
      )
    ).toBe("Minor");
    expect(
      changeSizeBetween(
        base,
        withCorrection(
          { operation: [rework], step: [check] },
          { toolSteps: [{ tool: "c-t1", step: "c-s1" }] }
        )
      )
    ).toBe("Minor");
    expect(
      changeSizeBetween(
        base,
        withCorrection({
          operation: [{ ...rework, laborTime: 6 }],
          step: [check]
        })
      )
    ).toBe("Minor");
  });

  it("is a Patch when only the words of a correction's own rows change", () => {
    expect(
      changeSizeBetween(
        base,
        withCorrection({
          operation: [{ ...rework, description: "Regrind the face" }],
          step: [{ ...check, name: "Measure the face" }]
        })
      )
    ).toBe("Patch");
  });

  it("never pairs a correction's own row with a routing row of the same lineage", () => {
    const shadow = { ...routing, lineage: "c-o1" };
    const before: MethodSnapshot = {
      ...snapshot({ operation: [routing, shadow] }),
      correctionRows: { Regrind: snapshot({ operation: [rework] }) }
    };
    // The routing loses an operation: Major, though the correction holds one of its lineage.
    expect(changeSizeBetween(before, base)).toBe("Major");
  });
});

describe("bumpVersionLabel", () => {
  it("bumps the part the size names and resets the parts after it", () => {
    expect(bumpVersionLabel("1.2.3", "Patch")).toBe("1.2.4");
    expect(bumpVersionLabel("1.2.3", "Minor")).toBe("1.3.0");
    expect(bumpVersionLabel("1.2.3", "Major")).toBe("2.0.0");
  });

  it("starts at 1.0.0 without a label", () => {
    expect(bumpVersionLabel(null, "Minor")).toBe("1.0.0");
  });
});

describe("methodVersionLabel", () => {
  it("names a released version by its label, and none before release", () => {
    expect(methodVersionLabel({ versionLabel: "2.1.0" })).toBe("v2.1.0");
    expect(methodVersionLabel({ versionLabel: null })).toBeNull();
  });
});

// Postgres stores a snapshot as jsonb and hands its keys back in another order.
describe("a snapshot read back from the database", () => {
  const built = snapshot(
    {
      operation: [{ lineage: "o1", order: 1, description: "Press" }],
      step: [{ lineage: "s1", operation: "o1", name: "Seat", active: true }],
      tool: [{ lineage: "t1", operation: "o1", itemId: "arbor" }]
    },
    {
      toolSteps: [{ tool: "t1", step: "s1" }],
      materialUses: [
        { kitMaterial: "m1", itemId: "bolt", step: "s1", quantity: 2 }
      ]
    }
  );
  const stored: MethodSnapshot = {
    ...built,
    rows: {
      ...built.rows,
      step: [{ name: "Seat", active: true, lineage: "s1", operation: "o1" }]
    },
    toolSteps: [{ step: "s1", tool: "t1" }],
    materialUses: [
      { step: "s1", itemId: "bolt", quantity: 2, kitMaterial: "m1" }
    ]
  };

  it("is no change from the snapshot it was built as", () => {
    expect(changeSizeBetween(stored, built)).toBeNull();
    expect(snapshotChanges(stored, built)).toEqual([]);
    expect(changedOperationLineages(stored, built)).toEqual([]);
  });
});

describe("snapshotChanges", () => {
  const op1 = { lineage: "o1", order: 1, description: "Press" };
  const step1 = { lineage: "s1", operation: "o1", name: "Seat", active: true };
  const part = { lineage: "m1", operation: "o1", itemId: "i1", quantity: 1 };
  const base = snapshot({ operation: [op1], step: [step1], material: [part] });

  it("is empty when nothing changed", () => {
    expect(snapshotChanges(base, base)).toEqual([]);
  });

  it("names each changed field with its value before and after", () => {
    expect(
      snapshotChanges(
        base,
        snapshot({
          operation: [{ ...op1, description: "Press fit" }],
          step: [step1],
          material: [part]
        })
      )
    ).toEqual([
      {
        entity: "operation",
        lineageId: "o1",
        op: "update",
        fields: { description: { before: "Press", after: "Press fit" } }
      }
    ]);
  });

  it("names a reference to another row under the column a commit names", () => {
    const next = snapshot({
      operation: [op1, { lineage: "o2", order: 2, description: "Weld" }],
      step: [{ ...step1, operation: "o2" }],
      material: [{ ...part, operation: "o2" }]
    });

    expect(snapshotChanges(base, next)).toEqual([
      {
        entity: "operation",
        lineageId: "o2",
        op: "create",
        fields: {
          order: { before: null, after: 2 },
          description: { before: null, after: "Weld" }
        }
      },
      {
        entity: "step",
        lineageId: "s1",
        op: "update",
        fields: { operationId: { before: "o1", after: "o2" } }
      },
      {
        entity: "material",
        lineageId: "m1",
        op: "update",
        fields: { methodOperationId: { before: "o1", after: "o2" } }
      }
    ]);
  });

  it("lists a removed row and a changed link", () => {
    const next = snapshot(
      { operation: [op1], material: [part] },
      { materialSteps: [{ material: "m1", step: "s1", quantity: 1 }] }
    );

    expect(snapshotChanges(base, next)).toEqual([
      { entity: "step", lineageId: "s1", op: "delete" },
      {
        entity: "materialStep",
        lineageId: "m1:s1",
        op: "create",
        fields: { quantity: { before: null, after: 1 } }
      }
    ]);
  });
});

describe("snapshotChanges, a correction's own rows", () => {
  const rework = { lineage: "c-o1", order: 1, description: "Regrind" };
  const routing = { lineage: "o1", order: 1, description: "Press" };

  it("names a correction's own row with the correction's name", () => {
    const base: MethodSnapshot = {
      ...snapshot({ operation: [routing] }),
      correctionRows: { Regrind: snapshot({ operation: [rework] }) }
    };
    const next: MethodSnapshot = {
      ...snapshot({ operation: [routing] }),
      correctionRows: {
        Regrind: snapshot({
          operation: [{ ...rework, description: "Regrind the face" }]
        })
      }
    };
    expect(snapshotChanges(base, next)).toEqual([
      {
        entity: "operation",
        lineageId: "c-o1",
        op: "update",
        fields: {
          description: { before: "Regrind", after: "Regrind the face" }
        },
        correctionId: "Regrind"
      }
    ]);
    expect(snapshotChanges(base, snapshot({ operation: [routing] }))).toEqual([
      {
        entity: "operation",
        lineageId: "c-o1",
        op: "delete",
        correctionId: "Regrind"
      }
    ]);
  });
});

// A release raises the version of each operation it changed, and of no other.
describe("changedOperationLineages", () => {
  const cut = { lineage: "o1", order: 1, description: "Cut", active: true };
  const join = { lineage: "o2", order: 2, description: "Join", active: true };
  const seat = { lineage: "s1", operation: "o2", name: "Seat", sortOrder: 1 };
  const kit = { lineage: "m1", operation: "o1", itemId: "kit", quantity: 1 };
  const base = snapshot(
    { operation: [cut, join], step: [seat], material: [kit] },
    {
      materialUses: [
        { kitMaterial: "m1", itemId: "bolt", step: "s1", quantity: 2 }
      ]
    }
  );
  const from = (
    rows: Partial<MethodSnapshot["rows"]>,
    links: Partial<Omit<MethodSnapshot, "rows">> = {}
  ) =>
    snapshot(
      { ...base.rows, ...rows },
      { materialUses: base.materialUses, ...links }
    );

  it("names no operation when nothing changed", () => {
    expect(changedOperationLineages(base, base)).toEqual([]);
  });

  it("names the operation whose own field changed", () => {
    expect(
      changedOperationLineages(
        base,
        from({ operation: [{ ...cut, description: "Saw" }, join] })
      )
    ).toEqual(["o1"]);
  });

  it("names only the operation whose step changed", () => {
    expect(
      changedOperationLineages(
        base,
        from({ step: [{ ...seat, name: "Seat fully" }] })
      )
    ).toEqual(["o2"]);
  });

  it("names both operations when a step moves from one to the other", () => {
    expect(
      changedOperationLineages(
        base,
        from({ step: [{ ...seat, operation: "o1" }] })
      )
    ).toEqual(["o1", "o2"]);
  });

  // The kit line is on Cut; the bolt is used at a step of Join.
  it("names the operation of the step a kit part is used at, not the kit's own", () => {
    expect(
      changedOperationLineages(
        base,
        from(
          {},
          {
            materialUses: [
              { kitMaterial: "m1", itemId: "bolt", step: "s1", quantity: 3 }
            ]
          }
        )
      )
    ).toEqual(["o2"]);
  });

  it("names the operation a part was added to", () => {
    expect(
      changedOperationLineages(
        base,
        from({
          material: [
            kit,
            { lineage: "m2", operation: "o2", itemId: "glue", quantity: 1 }
          ]
        })
      )
    ).toEqual(["o2"]);
  });

  it("does not name an operation that is new, moved, or switched off", () => {
    expect(
      changedOperationLineages(
        base,
        from({
          operation: [
            { ...cut, order: 2 },
            { ...join, order: 1, active: false },
            { lineage: "o3", order: 3, description: "Paint", active: true }
          ]
        })
      )
    ).toEqual([]);
  });

  it("names a correction's own operation when its step changes", () => {
    const regrind = (name: string) =>
      snapshot({
        operation: [{ lineage: "c1", order: 1, description: "Regrind" }],
        step: [{ lineage: "cs1", operation: "c1", name }]
      });
    expect(
      changedOperationLineages(
        { ...base, correctionRows: { Regrind: regrind("Grind") } },
        { ...base, correctionRows: { Regrind: regrind("Grind to size") } }
      )
    ).toEqual(["c1"]);
  });
});
