// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodChange } from "./items.models";
import {
  type MethodDocument,
  requestConflicts,
  resolveRequestConflicts,
  selectRequestRows
} from "./items.utils";

// A request on an item's method may change its corrections and their own
// rows. A row there is keyed under its correction ("step:{correction}/{lineage}"),
// since a correction's row may share its lineage with a routing row.

const LABELS = {
  items: {},
  processes: {},
  workCenters: {},
  procedures: {},
  supplierProcesses: {},
  storageUnits: {}
};

const document = (
  operation: Record<string, unknown>[],
  step: Record<string, unknown>[],
  over: Partial<MethodDocument> = {}
): MethodDocument => ({
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 1,
    status: "Draft",
    itemId: "ASSY",
    readableId: "ASSY",
    itemName: null,
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: operation as never,
    step: step as never,
    slide: [],
    parameter: [],
    tool: [],
    material: []
  },
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: {},
  labels: LABELS,
  ...over
});

/** Op "Cut" with step "Saw", and the correction "Rework" the step leads to. */
const routing = (name = "Rework") =>
  document(
    [{ id: "op1", lineageId: "o1", order: 1, description: "Cut" }],
    [
      {
        id: "s1",
        lineageId: "same",
        operationId: "op1",
        sortOrder: 1,
        name: "Saw"
      }
    ],
    {
      correctionRows: {
        correction: [
          {
            id: "cor",
            name,
            description: null,
            returnTo: "Re-inspect",
            targetMethodOperationId: null,
            targetMethodOperationStepId: null,
            maxAttempts: 2,
            order: 1
          }
        ],
        correctionTrigger: [
          {
            id: "trig",
            methodCorrectionId: "cor",
            methodOperationStepId: "s1",
            listValue: "Burr",
            measurementCondition: null
          }
        ]
      }
    }
  );

/** The correction's own rows: its step has the routing step's lineage. */
const levels = (name = "Grind") =>
  new Map([
    [
      "cor",
      document(
        [{ id: "op9", lineageId: "o9", order: 1, description: "Fix" }],
        [
          {
            id: "s9",
            lineageId: "same",
            operationId: "op9",
            sortOrder: 1,
            name
          }
        ]
      )
    ]
  ]);

const renameCorrectionStep: MethodChange = {
  op: "update",
  entity: "step",
  level: { lineageId: "cor" },
  lineageId: "same",
  fields: { name: "Grind slowly" }
};

const newCorrection: MethodChange[] = [
  {
    op: "create",
    entity: "correction",
    ref: "new",
    fields: { name: "Polish", returnTo: "Continue" }
  },
  {
    op: "create",
    entity: "operation",
    level: { ref: "new" },
    ref: "o10",
    lineageId: "o10",
    position: { after: null },
    fields: { description: "Polish" }
  },
  {
    op: "create",
    entity: "step",
    level: { ref: "new" },
    ref: "s10",
    lineageId: "s10",
    parent: { lineageId: "o10" },
    fields: { name: "Buff" }
  },
  {
    op: "create",
    entity: "correctionTrigger",
    ref: "same|Crack",
    parent: { lineageId: "same" },
    fields: { correction: { ref: "new" }, listValue: "Crack" }
  }
];

describe("requestConflicts on corrections", () => {
  it("a correction's row no one else changed has no conflict", () => {
    expect(
      requestConflicts(
        routing(),
        [renameCorrectionStep],
        { "step:cor/same:name": "Grind" },
        levels()
      )
    ).toEqual([]);
  });

  it("a correction's row someone else changed conflicts under its correction", () => {
    expect(
      requestConflicts(
        routing(),
        [renameCorrectionStep],
        { "step:cor/same:name": "Grind" },
        levels("Grind fast")
      )
    ).toEqual([
      {
        entity: "step",
        lineageId: "same",
        correctionId: "cor",
        field: "name",
        base: "Grind",
        theirs: "Grind fast",
        yours: "Grind slowly"
      }
    ]);
  });

  it("a change to a deleted correction's rows conflicts on the correction", () => {
    const gone = routing();
    gone.correctionRows = { correction: [], correctionTrigger: [] };

    expect(
      requestConflicts(
        gone,
        [renameCorrectionStep],
        { "step:cor/same:name": "Grind" },
        new Map()
      )
    ).toEqual([{ entity: "correction", lineageId: "cor" }]);
  });

  it("a correction and a result that leads to it compare by their own values", () => {
    const changes: MethodChange[] = [
      {
        op: "update",
        entity: "correction",
        lineageId: "cor",
        fields: { name: "Repair" }
      },
      {
        op: "update",
        entity: "correctionTrigger",
        lineageId: "trig",
        fields: { correction: { lineageId: "other" } }
      }
    ];
    const baseValues = {
      "correction:cor:name": "Rework",
      "correctionTrigger:trig:correction": { lineageId: "cor" }
    };

    expect(requestConflicts(routing(), changes, baseValues)).toEqual([]);
    expect(requestConflicts(routing("Redo"), changes, baseValues)).toEqual([
      {
        entity: "correction",
        lineageId: "cor",
        field: "name",
        base: "Rework",
        theirs: "Redo",
        yours: "Repair"
      }
    ]);
  });

  it("a new correction with its own rows and its result has no conflict", () => {
    expect(requestConflicts(routing(), newCorrection, {}, levels())).toEqual(
      []
    );
  });
});

// The editor names every row by lineage, a row the same request makes too.
describe("rows a request makes, named by lineage", () => {
  const newOperation: MethodChange[] = [
    {
      op: "create",
      entity: "operation",
      ref: "o2",
      lineageId: "o2",
      position: { after: { lineageId: "o1" } },
      fields: { description: "Paint" }
    },
    {
      op: "create",
      entity: "step",
      ref: "s2",
      lineageId: "s2",
      parent: { lineageId: "o2" },
      fields: { name: "Mask" }
    }
  ];

  it("a new step on a new operation has no conflict", () => {
    expect(requestConflicts(routing(), newOperation, {})).toEqual([]);
  });

  it("a ticked new step brings its new operation", () => {
    expect(
      selectRequestRows(routing(), newOperation, new Set(["step:s2"]))
    ).toEqual({ approved: newOperation, remaining: [] });
  });

  it("dropping a new operation drops its new step", () => {
    const changes: MethodChange[] = [
      { ...newOperation[0]!, parent: { lineageId: "gone" } } as MethodChange,
      newOperation[1]!,
      {
        op: "update",
        entity: "step",
        lineageId: "same",
        fields: { name: "Saw slowly" }
      }
    ];
    const baseValues = { "step:same:name": "Saw" };
    const conflicts = requestConflicts(routing(), changes, baseValues);

    expect(conflicts).toEqual([{ entity: "operation", lineageId: "gone" }]);
    expect(
      resolveRequestConflicts(routing(), changes, baseValues, {
        "operation:gone:": "current"
      })
    ).toEqual({ changes: [changes[2]] });
  });
});

describe("selectRequestRows on corrections", () => {
  it("a ticked row of a new correction brings the correction and its operation", () => {
    expect(
      selectRequestRows(
        routing(),
        newCorrection,
        new Set(["step:new/s10"]),
        levels()
      )
    ).toEqual({
      approved: newCorrection.slice(0, 3),
      remaining: newCorrection.slice(3)
    });
  });

  it("a ticked routing row leaves a correction's row of the same lineage", () => {
    const renameRoutingStep: MethodChange = {
      op: "update",
      entity: "step",
      lineageId: "same",
      fields: { name: "Saw slowly" }
    };

    expect(
      selectRequestRows(
        routing(),
        [renameRoutingStep, renameCorrectionStep],
        new Set(["step:same"]),
        levels()
      )
    ).toEqual({
      approved: [renameRoutingStep],
      remaining: [renameCorrectionStep]
    });
  });
});
