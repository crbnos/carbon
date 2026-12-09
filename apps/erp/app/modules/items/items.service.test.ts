// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { MethodChange } from "./items.models";
import {
  buildMethodSnapshot,
  chooseSyncMethod,
  diffMethod,
  getItemDemand,
  getLockVerdict,
  getUnreleasedChangeOrderIssue,
  getUnreleasedChangeOrderItems,
  hashMethodSnapshot,
  LOCKED_REVISION_MESSAGE,
  mergeMethodUpgrade,
  type MethodDocument,
  type MethodRecorded,
  methodWriteRefusal,
  pickSyncDraft,
  planMethodChange
} from "./items.service";

// A minimal live methodMaterial row (only the fields diffMethod compares + id).
function baseMaterial(over: Record<string, unknown> = {}) {
  return {
    id: "mm_1",
    itemId: "P1",
    quantity: 2,
    order: 1,
    unitOfMeasureCode: "EA",
    methodType: "Buy",
    sourcingType: "Specified",
    ...over
  };
}

// A staged material pointing back at a live material via sourceMaterialId.
function stagedMaterial(over: Record<string, unknown> = {}) {
  return {
    id: "cosm_1",
    sourceMaterialId: "mm_1",
    itemId: "P1",
    quantity: 2,
    order: 1,
    unitOfMeasureCode: "EA",
    methodType: "Buy",
    sourcingType: "Specified",
    ...over
  };
}

function baseOperation(over: Record<string, unknown> = {}) {
  return {
    id: "mo_1",
    order: 1,
    operationOrder: "After Previous",
    description: "Cut",
    setupTime: 5,
    laborTime: 10,
    machineTime: 0,
    ...over
  };
}

function stagedOperation(over: Record<string, unknown> = {}) {
  return {
    id: "coso_1",
    sourceOperationId: "mo_1",
    order: 1,
    operationOrder: "After Previous",
    description: "Cut",
    setupTime: 5,
    laborTime: 10,
    machineTime: 0,
    ...over
  };
}

const EMPTY = {
  baseMaterials: [],
  targetMaterials: [],
  baseOperations: [],
  targetOperations: []
};

describe("diffMethod — materials", () => {
  it("classifies a staged line with no source pointer as added", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      targetMaterials: [stagedMaterial({ sourceMaterialId: null })]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("added");
    expect(materials[0].before).toBeNull();
    expect(materials[0].after).toEqual(
      stagedMaterial({ sourceMaterialId: null })
    );
  });

  it("classifies a base line nothing points at as removed", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial()]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("removed");
    expect(materials[0].before).toEqual(baseMaterial());
    expect(materials[0].after).toBeNull();
  });

  it("classifies a matched pair with a changed field as modified", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial()],
      targetMaterials: [stagedMaterial({ quantity: 5 })]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("modified");
    expect(materials[0].changedFields).toEqual({
      quantity: { before: 2, after: 5 }
    });
  });

  it("classifies an identical matched pair as unchanged", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial()],
      targetMaterials: [stagedMaterial()]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("unchanged");
    expect(materials[0].changedFields).toBeUndefined();
  });

  it("treats numeric-string vs number quantities as unchanged", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial({ quantity: "2" })],
      targetMaterials: [stagedMaterial({ quantity: 2 })]
    });
    expect(materials[0].status).toBe("unchanged");
  });

  // N→1 consolidation: an assembly's draft BOM drops 3 components and adds one
  // new part. The diff must read as 3 removed + 1 added (no supersession) — the
  // shape the consolidation feature surfaces on the assembly's Changes card.
  it("consolidation: 3 base materials removed, 1 new part added", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [
        baseMaterial({ id: "mm_1", itemId: "P1", order: 1 }),
        baseMaterial({ id: "mm_2", itemId: "P2", order: 2 }),
        baseMaterial({ id: "mm_3", itemId: "P3", order: 3 })
      ],
      targetMaterials: [
        stagedMaterial({
          id: "cosm_new",
          sourceMaterialId: null,
          itemId: "P_NEW",
          order: 1
        })
      ]
    });
    expect(materials.filter((m) => m.status === "removed")).toHaveLength(3);
    expect(materials.filter((m) => m.status === "added")).toHaveLength(1);
    expect(materials.filter((m) => m.status === "modified")).toHaveLength(0);
    expect(materials.find((m) => m.status === "added")?.after?.itemId).toBe(
      "P_NEW"
    );
  });
});

describe("diffMethod — operations", () => {
  it("classifies an added operation (null source)", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      targetOperations: [stagedOperation({ sourceOperationId: null })]
    });
    expect(operations[0].status).toBe("added");
  });

  it("classifies a removed operation", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()]
    });
    expect(operations[0].status).toBe("removed");
  });

  it("classifies a modified operation and records the changed field", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation({ setupTime: 20 })]
    });
    expect(operations[0].status).toBe("modified");
    expect(operations[0].changedFields).toEqual({
      setupTime: { before: 5, after: 20 }
    });
  });

  it("classifies an unchanged operation", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation()]
    });
    expect(operations[0].status).toBe("unchanged");
  });

  it("records process type, assembly instruction, and inspection plan changes", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [
        baseOperation({
          operationType: "Process",
          assemblyInstructionId: "ai_1",
          inspectionDocumentId: "doc_1"
        })
      ],
      targetOperations: [
        stagedOperation({
          operationType: "Assembly",
          assemblyInstructionId: "ai_2",
          inspectionDocumentId: "doc_2"
        })
      ]
    });
    expect(operations[0].status).toBe("modified");
    expect(operations[0].changedFields).toEqual({
      operationType: { before: "Process", after: "Assembly" },
      assemblyInstructionId: { before: "ai_1", after: "ai_2" },
      inspectionDocumentId: { before: "doc_1", after: "doc_2" }
    });
  });
});

describe("diffMethod — operation children", () => {
  it("carries no children when child maps are omitted (backward compatible)", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation()]
    });
    expect(operations[0].children).toBeUndefined();
  });

  it("diffs steps/parameters/tools by sourceId per matched operation", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation()],
      baseOperationChildren: {
        // keyed by the LIVE operation id (mo_1)
        mo_1: {
          steps: [{ id: "mos_1", name: "Inspect", sortOrder: 1 }],
          parameters: [{ id: "mop_1", key: "speed", value: "100" }],
          tools: [{ id: "mot_1", toolId: "T1", quantity: 1 }]
        }
      },
      targetOperationChildren: {
        // keyed by the STAGED operation id (coso_1)
        coso_1: {
          steps: [
            // modified: sortOrder changed
            { id: "coss_1", sourceId: "mos_1", name: "Inspect", sortOrder: 2 }
          ],
          parameters: [
            // added: no sourceId
            { id: "cosp_1", sourceId: null, key: "feed", value: "5" }
          ],
          // tools: mot_1 nothing points at ⇒ removed
          tools: []
        }
      }
    });

    const children = operations[0].children!;
    expect(children.steps).toHaveLength(1);
    expect(children.steps[0].status).toBe("modified");
    expect(children.steps[0].changedFields).toEqual({
      sortOrder: { before: 1, after: 2 }
    });

    // base mop_1 dropped (removed) + staged cosp_1 with no sourceId (added)
    expect(children.parameters).toHaveLength(2);
    expect(children.parameters.map((e) => e.status).sort()).toEqual([
      "added",
      "removed"
    ]);

    expect(children.tools).toHaveLength(1);
    expect(children.tools[0].status).toBe("removed");
  });
});

describe("diffMethod — paired by lineage", () => {
  it("pairs a renamed step as modified, not as removed and added", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      pairBy: "lineageId",
      baseOperations: [{ id: "op_a", lineageId: "L-op", order: 1 }],
      targetOperations: [{ id: "op_b", lineageId: "L-op", order: 1 }],
      baseOperationChildren: {
        op_a: {
          steps: [{ id: "s_a", lineageId: "L-s", name: "Inspect" }],
          parameters: [],
          tools: []
        }
      },
      targetOperationChildren: {
        op_b: {
          steps: [
            { id: "s_b", lineageId: "L-s", name: "Inspect the bore" },
            { id: "s_new", lineageId: "L-new", name: "Deburr" }
          ],
          parameters: [],
          tools: []
        }
      }
    });

    expect(operations.map((entry) => entry.status)).toEqual(["unchanged"]);
    expect(
      operations[0].children!.steps.map((entry) => ({
        status: entry.status,
        changedFields: entry.changedFields
      }))
    ).toEqual([
      {
        status: "modified",
        changedFields: {
          name: { before: "Inspect", after: "Inspect the bore" }
        }
      },
      { status: "added", changedFields: undefined }
    ]);
  });
});

// A supplierPart row as the diff reads it (every column, as `select("*")`).
function supplierPart(over: Record<string, unknown> = {}) {
  return {
    id: "sp-1",
    itemId: "item-a",
    supplierId: "sup-1",
    supplierPartId: "ACME-100",
    supplierUnitOfMeasureCode: "BOX",
    minimumOrderQuantity: 10,
    orderMultiple: 5,
    conversionFactor: 12,
    currencyCode: "USD",
    supplierUnitPrice: 4.5,
    active: true,
    customFields: null,
    tags: null,
    companyId: "c1",
    createdBy: "u1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedBy: null,
    updatedAt: null,
    ...over
  };
}

describe("diffMethod — supplier parts", () => {
  it("reads a revision's copied supplier parts as unchanged", () => {
    const { supplierParts } = diffMethod({
      ...EMPTY,
      baseSupplierParts: [
        supplierPart(),
        supplierPart({ id: "sp-2", supplierId: "sup-2" })
      ],
      // The copy is a different row on a different item, created later.
      targetSupplierParts: [
        supplierPart({
          id: "sp-9",
          itemId: "item-b",
          createdBy: "u2",
          createdAt: "2026-02-01T00:00:00Z"
        }),
        supplierPart({ id: "sp-10", itemId: "item-b", supplierId: "sup-2" })
      ]
    });
    expect(supplierParts.map((e) => e.status)).toEqual([
      "unchanged",
      "unchanged"
    ]);
  });

  it("reports an edited, a dropped and a new supplier on the draft", () => {
    const { supplierParts } = diffMethod({
      ...EMPTY,
      baseSupplierParts: [
        supplierPart(),
        supplierPart({ id: "sp-2", supplierId: "sup-2" })
      ],
      targetSupplierParts: [
        supplierPart({ id: "sp-9", itemId: "item-b", supplierUnitPrice: 5 }),
        supplierPart({ id: "sp-11", itemId: "item-b", supplierId: "sup-3" })
      ]
    });
    expect(
      supplierParts.map((e) => [e.status, (e.after ?? e.before)?.supplierId])
    ).toEqual([
      ["modified", "sup-1"],
      ["added", "sup-3"],
      ["removed", "sup-2"]
    ]);
    expect(supplierParts[0].changedFields).toEqual({
      supplierUnitPrice: { before: 4.5, after: 5 }
    });
  });

  it("reads every supplier part as added when the draft has no source", () => {
    const { supplierParts } = diffMethod({
      ...EMPTY,
      targetSupplierParts: [supplierPart({ id: "sp-9", itemId: "item-b" })]
    });
    expect(supplierParts.map((e) => e.status)).toEqual(["added"]);
  });
});

describe("diffMethod — attributes", () => {
  it("reports one entry per changed attribute column", () => {
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: { name: "Widget", description: "old" },
      targetAttributes: { name: "Widget", description: "new" }
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("modified");
    expect(attributes[0].changedFields).toEqual({
      description: { before: "old", after: "new" }
    });
  });

  it("returns a single unchanged entry when no attribute differs", () => {
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: { name: "Widget", description: "same" },
      targetAttributes: { name: "Widget", description: "same" }
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("unchanged");
  });

  it("ignores audit/linkage columns in the attribute diff", () => {
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: { name: "Widget", id: "a", updatedAt: "t1" },
      targetAttributes: { name: "Widget", id: "b", updatedAt: "t2" }
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("unchanged");
  });

  it("surfaces the whole attribute set as added for a net-new item (New Part)", () => {
    const target = { name: "Widget", description: "brand new" };
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: null,
      targetAttributes: target
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("added");
    expect(attributes[0].before).toBeNull();
    expect(attributes[0].after).toEqual(target);
  });
});

// A read that did not answer says nothing about the item.
describe("reads that fail", () => {
  const failing = (table: string, rows: Record<string, unknown[]> = {}) =>
    createClient<Database>("http://items.test", "key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input) => {
          const read = new URL(String(input)).pathname.split("/").at(-1)!;
          return read === table
            ? Response.json({ message: "Down", code: "XX000" }, { status: 400 })
            : Response.json(rows[read] ?? []);
        }
      }
    });
  const owned = {
    item: [{ id: "item_1", readableIdWithRevision: "P1", changeOrderId: "co" }]
  };
  const args = { itemId: "item_1", companyId: "company_1" };

  it.each([
    "demandActual",
    "demandForecast",
    "demandProjection",
    "itemPlanning"
  ])(
    "answers a failed read of %s as an error, not as no demand",
    async (table) => {
      const demand = await getItemDemand(failing(table), {
        ...args,
        locationId: "loc_1",
        periods: ["p1"]
      });
      expect(demand.error?.message).toBe("Down");
    }
  );

  it.each([
    ["Maximum Quantity", 0],
    ["Fixed Reorder Quantity", 0],
    ["Demand-Based Reorder", 1]
  ])("charts the projections a %s item plans: %i", async (policy, count) => {
    const demand = await getItemDemand(
      failing("none", {
        demandProjection: [{ itemId: "item_1", periodId: "p1" }],
        itemPlanning: [{ reorderingPolicy: policy }]
      }),
      { ...args, locationId: "loc_1", periods: ["p1"] }
    );
    expect(demand.error).toBeNull();
    expect(demand.projections).toHaveLength(count);
  });

  it.each([
    ["items", "item", {}],
    ["their change orders", "changeOrder", owned]
  ])("blocks the write when the read of %s fails", async (_, table, rows) => {
    const client = failing(table, rows);
    const checked = await getUnreleasedChangeOrderItems(client, {
      itemIds: ["item_1"],
      companyId: "company_1"
    });
    expect(checked).toEqual({ data: [], error: expect.any(String) });
    expect(await getUnreleasedChangeOrderIssue(client, args)).toBe(
      checked.error
    );
  });
});

describe("getLockVerdict", () => {
  it.each(["off", "warn", "enforce"] as const)(
    "allows edits on an unlocked revision under release control %s",
    (releaseControl) => {
      expect(getLockVerdict({ isLocked: false, releaseControl })).toEqual({
        ok: true,
        warn: false
      });
    }
  );

  it.each([
    ["off", { ok: true, warn: false }],
    ["warn", { ok: true, warn: true, message: LOCKED_REVISION_MESSAGE }],
    ["enforce", { ok: false, warn: false, message: LOCKED_REVISION_MESSAGE }]
  ] as const)(
    "gives a locked revision under release control %s the matching verdict",
    (releaseControl, verdict) => {
      expect(getLockVerdict({ isLocked: true, releaseControl })).toEqual(
        verdict
      );
    }
  );
});

// Shared by the panel's push and the BOM sync (`loadMethodWriteRefusals`).
describe("methodWriteRefusal", () => {
  it.each(["off", "warn", "enforce"] as const)(
    "refuses a change notice's Draft under release control %s",
    (releaseControl) => {
      expect(
        methodWriteRefusal(
          { changeOrderId: "co_1", revisionStatus: "Design" },
          { noticeNumber: "ECO-000001", releaseControl }
        )
      ).toBe(
        "its make method is a Draft on change notice ECO-000001. Change the BOM there."
      );
    }
  );

  it("refuses a change notice's Draft whose number could not be read", () => {
    expect(
      methodWriteRefusal(
        { changeOrderId: "co_1", revisionStatus: null },
        { noticeNumber: undefined, releaseControl: "off" }
      )
    ).toBe(
      "its make method is a Draft on a change notice. Change the BOM there."
    );
  });

  it.each([
    ["enforce", LOCKED_REVISION_MESSAGE],
    ["warn", null],
    ["off", null]
  ] as const)(
    "gives a released revision under release control %s the BOM editor's verdict",
    (releaseControl, refusal) => {
      expect(
        methodWriteRefusal(
          { changeOrderId: null, revisionStatus: "Production" },
          { releaseControl }
        )
      ).toBe(refusal);
    }
  );

  it("writes a method no notice holds on a revision that is not released", () => {
    expect(
      methodWriteRefusal(
        { changeOrderId: null, revisionStatus: "Design" },
        { releaseControl: "enforce" }
      )
    ).toBeNull();
  });
});

describe("chooseSyncMethod", () => {
  it("skips a refused method, Draft or Active, and keeps its id", () => {
    expect(
      chooseSyncMethod({ id: "mm_draft", status: "Draft" }, "held")
    ).toEqual({ action: "skip", makeMethodId: "mm_draft", reason: "held" });
    expect(
      chooseSyncMethod({ id: "mm_active", status: "Active" }, "released")
    ).toEqual({
      action: "skip",
      makeMethodId: "mm_active",
      reason: "released"
    });
  });

  it("rewrites a Draft no notice holds", () => {
    expect(
      chooseSyncMethod({ id: "mm_draft", status: "Draft" }, undefined)
    ).toEqual({ action: "write", makeMethodId: "mm_draft" });
  });

  it("never edits an Active method: it goes through a Draft", () => {
    expect(
      chooseSyncMethod({ id: "mm_active", status: "Active" }, null)
    ).toEqual({ action: "draftFromActive", activeMakeMethodId: "mm_active" });
  });

  it("refuses an Archived method and keeps its id", () => {
    expect(
      chooseSyncMethod({ id: "mm_archived", status: "Archived" }, null)
    ).toMatchObject({ action: "skip", makeMethodId: "mm_archived" });
  });
});

describe("pickSyncDraft", () => {
  it("takes the newest Draft no change notice holds", () => {
    expect(
      pickSyncDraft([
        { id: "v2", version: 2, changeOrderId: null },
        { id: "v4", version: 4, changeOrderId: null },
        { id: "v3", version: 3, changeOrderId: null }
      ])?.id
    ).toBe("v4");
  });

  // A notice's Draft is max(version) + 1, so a newest-first pick lands on it.
  it("passes over a newer Draft a change notice holds", () => {
    expect(
      pickSyncDraft([
        { id: "v2", version: 2, changeOrderId: null },
        { id: "v3", version: 3, changeOrderId: "co_1" }
      ])?.id
    ).toBe("v2");
  });

  it("finds none when every Draft is a change notice's", () => {
    expect(
      pickSyncDraft([{ id: "v2", version: 2, changeOrderId: "co_1" }])
    ).toBeNull();
    expect(pickSyncDraft([])).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// planMethodChange
// -----------------------------------------------------------------------------

/**
 * An item method: op 10 (steps s1, s2; tool t1 linked to s1; part p1 linked
 * to s1) and op 20 (step s3). A row's lineage id is `L-` and its id.
 */
function methodDoc(over: Partial<MethodDocument> = {}): MethodDocument {
  const row = (id: string, values: Record<string, unknown>) => ({
    id,
    lineageId: `L-${id}`,
    ...values
  });
  return {
    root: {
      type: "make",
      id: "mm",
      revisionRootId: "mm",
      revision: 3,
      status: "Draft",
      itemId: "ASSY",
      scope: {}
    },
    rows: {
      operation: [
        row("op10", { order: 1, description: "Cut", makeMethodId: "mm" }),
        row("op20", { order: 2, description: "Join", makeMethodId: "mm" })
      ],
      step: [
        row("s1", { operationId: "op10", sortOrder: 1, name: "Saw" }),
        row("s2", { operationId: "op10", sortOrder: 2, name: "Deburr" }),
        row("s3", { operationId: "op20", sortOrder: 1, name: "Weld" })
      ],
      slide: [],
      parameter: [],
      tool: [row("t1", { operationId: "op10", toolId: "SAW", quantity: 1 })],
      material: [
        row("p1", {
          makeMethodId: "mm",
          methodOperationId: "op10",
          itemId: "BOLT",
          quantity: 4,
          order: 1
        })
      ]
    },
    toolSteps: [{ toolId: "t1", stepId: "s1" }],
    materialSteps: [{ materialId: "p1", stepId: "s1", quantity: 4 }],
    materialUses: [],
    kitContents: new Map(),
    ...over
  };
}

function plan(changes: MethodChange[], doc = methodDoc()) {
  let n = 0;
  return planMethodChange(doc, changes, {
    newId: (prefix) => `${prefix}_${++n}`
  });
}

describe("planMethodChange", () => {
  // An upgrade creates a released row under its own lineage; a second row of it would split one step in two.
  it("refuses a created row whose lineage the method already has", () => {
    const result = plan([
      {
        op: "create",
        entity: "step",
        ref: "s-new",
        lineageId: "L-s1",
        parent: { lineageId: "L-op10" },
        fields: { name: "Saw again" }
      }
    ]);
    expect(result.refusals.map((r) => r.code)).toEqual(["duplicate_ref"]);
  });

  it("records only the fields an update changes", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-s1",
        fields: { name: "Cut to length", required: undefined }
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "step",
        lineageId: "L-s1",
        op: "update",
        fields: { name: { before: "Saw", after: "Cut to length" } }
      }
    ]);
    expect(result.rows.step.updates).toEqual([
      { id: "s1", data: { name: "Cut to length" } }
    ]);
  });

  it("records a reorder as one move of one row", () => {
    const result = plan([
      {
        op: "move",
        entity: "step",
        lineageId: "L-s2",
        to: {},
        position: { after: null }
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "step",
        lineageId: "L-s2",
        op: "move",
        fields: { sortOrder: { before: 2, after: 0 } }
      }
    ]);
    expect(result.rows.step.updates).toEqual([
      { id: "s2", data: { sortOrder: 0 } }
    ]);
  });

  // API callers send the order they want; a reorder still reads as one move.
  it("records an explicit new order on an update as a move", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-s2",
        fields: { sortOrder: 0, name: "Deburr edges" }
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "step",
        lineageId: "L-s2",
        op: "move",
        fields: { sortOrder: { before: 2, after: 0 } }
      },
      {
        entity: "step",
        lineageId: "L-s2",
        op: "update",
        fields: { name: { before: "Deburr", after: "Deburr edges" } }
      }
    ]);
  });

  it("creates a row at the explicit order it is sent", () => {
    const result = plan([
      {
        op: "create",
        entity: "step",
        ref: "new-step",
        parent: { lineageId: "L-op10" },
        fields: { name: "Mark", sortOrder: 1.5 }
      }
    ]);
    expect(result.rows.step.inserts).toEqual([
      expect.objectContaining({ name: "Mark", sortOrder: 1.5 })
    ]);
  });

  it("adds a step to an operation created earlier in the same changeset", () => {
    const result = plan([
      {
        op: "create",
        entity: "operation",
        ref: "new-op",
        fields: { description: "Paint" }
      },
      {
        op: "create",
        entity: "step",
        ref: "new-step",
        parent: { ref: "new-op" },
        fields: { name: "Mask" }
      }
    ]);
    expect(result.refusals).toEqual([]);
    expect(result.rows.operation.inserts).toEqual([
      {
        id: "mop_1",
        lineageId: "lin_2",
        description: "Paint",
        makeMethodId: "mm",
        order: 3
      }
    ]);
    expect(result.rows.step.inserts).toEqual([
      {
        id: "mos_3",
        lineageId: "lin_4",
        name: "Mask",
        operationId: "mop_1",
        sortOrder: 1
      }
    ]);
  });

  it("deletes an operation's steps with it and unassigns its parts on an item method", () => {
    const result = plan([
      { op: "delete", entity: "operation", lineageId: "L-op10" }
    ]);
    expect(result.rows.operation.deletes).toEqual(["op10"]);
    expect(result.rows.step.deletes).toEqual(["s1", "s2"]);
    expect(result.rows.tool.deletes).toEqual(["t1"]);
    expect(result.rows.material.updates).toEqual([
      { id: "p1", data: { methodOperationId: null } }
    ]);
    expect(result.materialSteps.deletes).toEqual([
      { materialId: "p1", stepId: "s1", quantity: 4 }
    ]);
  });

  it("refuses a field the engine owns", () => {
    expect(
      plan([
        {
          op: "update",
          entity: "material",
          lineageId: "L-p1",
          fields: { quantityIssued: 3 }
        }
      ]).refusals
    ).toEqual([
      {
        code: "unknown_field",
        entity: "material",
        key: "L-p1",
        message: "quantityIssued is not a field a change can write"
      }
    ]);
  });

  it("links a moved step to the target operation's tool of the same item", () => {
    const doc = methodDoc();
    doc.rows.tool.push({
      id: "t2",
      lineageId: "L-t2",
      operationId: "op20",
      toolId: "SAW",
      quantity: 1
    });
    const result = plan(
      [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s2",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      { ...doc, toolSteps: [{ toolId: "t1", stepId: "s2" }], materialSteps: [] }
    );
    expect(result.toolSteps).toEqual({
      inserts: [{ toolId: "t2", stepId: "s2" }],
      deletes: [{ toolId: "t1", stepId: "s2" }]
    });
    // t1 lost its only link, so it leaves the source operation.
    expect(result.rows.tool.deletes).toEqual(["t1"]);
    expect(result.rows.tool.inserts).toEqual([]);
  });

  it("adds the tool to the target operation when it has none, and moves the part whose every step moved", () => {
    const result = plan([
      {
        op: "move",
        entity: "step",
        lineageId: "L-s1",
        to: { operation: { lineageId: "L-op20" } }
      }
    ]);
    expect(result.refusals).toEqual([]);
    expect(result.rows.tool.inserts).toEqual([
      {
        id: "mot_1",
        lineageId: "lin_2",
        operationId: "op20",
        toolId: "SAW",
        quantity: 1
      }
    ]);
    expect(result.rows.tool.deletes).toEqual(["t1"]);
    expect(result.rows.material.updates).toEqual([
      { id: "p1", data: { methodOperationId: "op20" } }
    ]);
    expect(result.changes.filter((c) => !c.auto).map((c) => c.op)).toEqual([
      "move"
    ]);
  });

  it("refuses to move a step whose part also feeds a step that stays", () => {
    const result = plan(
      [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s1",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      methodDoc({
        materialSteps: [
          { materialId: "p1", stepId: "s1", quantity: 2 },
          { materialId: "p1", stepId: "s2", quantity: 2 }
        ]
      })
    );
    expect(result.refusals.map((r) => [r.code, r.key])).toEqual([
      ["shared_part_split", "L-p1"]
    ]);
  });

  it("moves a part when every step it feeds moves together", () => {
    const result = plan(
      [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s1",
          to: { operation: { lineageId: "L-op20" } }
        },
        {
          op: "move",
          entity: "step",
          lineageId: "L-s2",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      methodDoc({
        materialSteps: [
          { materialId: "p1", stepId: "s1", quantity: 2 },
          { materialId: "p1", stepId: "s2", quantity: 2 }
        ]
      })
    );
    expect(result.refusals).toEqual([]);
    expect(result.rows.material.updates).toEqual([
      { id: "p1", data: { methodOperationId: "op20" } }
    ]);
  });

  it("refuses a part linked to a step on another operation", () => {
    const result = plan([
      {
        op: "create",
        entity: "materialStep",
        ref: "x",
        parent: { lineageId: "L-s3" },
        fields: { material: { lineageId: "L-p1" } }
      }
    ]);
    expect(result.refusals.map((r) => [r.code, r.key])).toEqual([
      ["part_off_operation", "L-p1"]
    ]);
  });

  describe("on a job", () => {
    const jobDoc = (recorded: Partial<MethodRecorded>) => {
      const doc = methodDoc();
      return methodDoc({
        rows: {
          ...doc.rows,
          material: doc.rows.material.map(({ methodOperationId, ...m }) => ({
            ...m,
            jobOperationId: methodOperationId
          }))
        },
        root: {
          type: "job",
          id: "jmm",
          revisionRootId: "jmm",
          revision: 0,
          status: "In Progress",
          itemId: "ASSY",
          scope: { jobId: "J1" }
        },
        recorded: {
          operationIdsWithEvents: new Set(),
          stepIdsWithRecords: new Set(),
          materialIssued: new Map(),
          ...recorded
        }
      });
    };

    it.each([
      [
        "operation_has_production",
        { operationIdsWithEvents: new Set(["op20"]) },
        { op: "delete", entity: "operation", lineageId: "L-op20" }
      ],
      [
        "step_has_records",
        { stepIdsWithRecords: new Set(["s3"]) },
        { op: "delete", entity: "step", lineageId: "L-s3" }
      ],
      [
        "material_issued",
        { materialIssued: new Map([["p1", 1]]) },
        { op: "delete", entity: "material", lineageId: "L-p1" }
      ],
      [
        "material_issued",
        { materialIssued: new Map([["p1", 3]]) },
        {
          op: "update",
          entity: "material",
          lineageId: "L-p1",
          fields: { estimatedQuantity: 2 }
        }
      ],
      [
        "recorded_step_moved",
        { stepIdsWithRecords: new Set(["s3"]) },
        {
          op: "move",
          entity: "step",
          lineageId: "L-s3",
          to: { operation: { lineageId: "L-op10" } }
        }
      ]
    ] as const)("refuses %s", (code, recorded, change) => {
      expect(
        plan([change as MethodChange], jobDoc(recorded)).refusals.map(
          (r) => r.code
        )
      ).toContain(code);
    });

    it("keeps a recorded step's text editable", () => {
      const result = plan(
        [
          {
            op: "update",
            entity: "step",
            lineageId: "L-s3",
            fields: { description: "Weld both sides" }
          }
        ],
        jobDoc({ stepIdsWithRecords: new Set(["s3"]) })
      );
      expect(result.refusals).toEqual([]);
    });
  });

  describe("points of use of a kit part", () => {
    // Kit line p1 on op 10 holds 3 SCREW per kit.
    const kitDoc = () =>
      methodDoc({ kitContents: new Map([["p1", new Map([["SCREW", 3]])]]) });
    const use = (
      step: string,
      quantity: number,
      itemId = "SCREW"
    ): MethodChange => ({
      op: "create",
      entity: "materialUse",
      ref: `${step}-${itemId}`,
      parent: { lineageId: `L-${step}` },
      fields: { kitMaterial: { lineageId: "L-p1" }, itemId, quantity }
    });

    it("accepts uses downstream of the kit that add up to the quantity per kit", () => {
      const result = plan([use("s2", 1), use("s3", 2)], kitDoc());
      expect(result.refusals).toEqual([]);
      expect(result.materialUses.inserts).toHaveLength(2);
    });

    it.each([
      ["use_over_quantity", [use("s2", 2), use("s3", 2)]],
      ["use_not_in_kit", [use("s3", 1, "NUT")]]
    ] as const)("refuses %s", (code, changes) => {
      expect(plan([...changes], kitDoc()).refusals.map((r) => r.code)).toEqual([
        code
      ]);
    });

    it("refuses a use upstream of the operation that supplies the kit", () => {
      const doc = kitDoc();
      doc.rows.material[0]!.methodOperationId = "op20";
      doc.materialSteps = [];
      expect(plan([use("s1", 1)], doc).refusals.map((r) => r.code)).toEqual([
        "use_upstream"
      ]);
    });
  });
});

describe("method snapshot", () => {
  const hashOf = (doc: MethodDocument) =>
    hashMethodSnapshot(buildMethodSnapshot(doc));

  it("hashes the same rows read in another order the same", () => {
    const doc = methodDoc();
    const reversed = methodDoc({
      rows: Object.fromEntries(
        Object.entries(doc.rows).map(([entity, rows]) => [
          entity,
          rows
            .toReversed()
            .map((row) => Object.fromEntries(Object.entries(row).toReversed()))
        ])
      ) as MethodDocument["rows"],
      toolSteps: doc.toolSteps.toReversed(),
      materialSteps: doc.materialSteps.toReversed()
    });
    expect(hashOf(reversed)).toBe(hashOf(doc));
  });

  it("hashes a renamed step differently", () => {
    const doc = methodDoc();
    const renamed = methodDoc({
      rows: {
        ...doc.rows,
        step: doc.rows.step.map((row) =>
          row.id === "s2" ? { ...row, name: "Grind" } : row
        )
      }
    });
    expect(hashOf(renamed)).not.toBe(hashOf(doc));
  });

  it("gives a copy with new row ids and the same lineage the same snapshot", () => {
    const doc = methodDoc();
    const copyId = (id: unknown) =>
      typeof id === "string" ? `copy-${id}` : id;
    const copy = methodDoc({
      root: { ...doc.root, id: "mm2", revisionRootId: "mm2" },
      rows: Object.fromEntries(
        Object.entries(doc.rows).map(([entity, rows]) => [
          entity,
          rows.map((row) => ({
            ...row,
            id: copyId(row.id) as string,
            ...("operationId" in row
              ? { operationId: copyId(row.operationId) }
              : {}),
            ...("methodOperationId" in row
              ? { methodOperationId: copyId(row.methodOperationId) }
              : {}),
            ...("makeMethodId" in row ? { makeMethodId: "mm2" } : {})
          }))
        ])
      ) as MethodDocument["rows"],
      toolSteps: [{ toolId: "copy-t1", stepId: "copy-s1" }],
      materialSteps: [{ materialId: "copy-p1", stepId: "copy-s1", quantity: 4 }]
    });
    expect(buildMethodSnapshot(copy)).toEqual(buildMethodSnapshot(doc));
    expect(buildMethodSnapshot(doc).rows.step).toEqual([
      { lineage: "L-s1", operation: "L-op10", sortOrder: 1, name: "Saw" },
      { lineage: "L-s2", operation: "L-op10", sortOrder: 2, name: "Deburr" },
      { lineage: "L-s3", operation: "L-op20", sortOrder: 1, name: "Weld" }
    ]);
  });
});

describe("mergeMethodUpgrade", () => {
  type Rows = MethodDocument["rows"];
  // A method with one entity's rows changed.
  const withRows = (
    entity: keyof Rows,
    change: (rows: Rows[keyof Rows]) => Rows[keyof Rows],
    over: Partial<MethodDocument> = {}
  ) => {
    const doc = methodDoc(over);
    return {
      ...doc,
      rows: { ...doc.rows, [entity]: change(doc.rows[entity]) }
    };
  };
  const rename = (id: string, name: string) => (rows: Rows["step"]) =>
    rows.map((row) => (row.id === id ? { ...row, name } : row));
  const base = buildMethodSnapshot(methodDoc());
  const merge = (theirs: MethodDocument, ours: MethodDocument = methodDoc()) =>
    mergeMethodUpgrade(base, buildMethodSnapshot(theirs), ours);

  it("takes a field the release changed and the method did not", () => {
    expect(merge(withRows("step", rename("s2", "Grind")))).toEqual({
      changes: [
        {
          op: "update",
          entity: "step",
          lineageId: "L-s2",
          fields: { name: "Grind" }
        }
      ],
      conflicts: []
    });
  });

  it("keeps a field both changed differently, as a conflict", () => {
    expect(
      merge(
        withRows("step", rename("s2", "Grind")),
        withRows("step", rename("s2", "Polish"))
      )
    ).toEqual({
      changes: [],
      conflicts: [
        {
          entity: "step",
          lineageId: "L-s2",
          field: "name",
          reason: "both_changed",
          base: "Deburr",
          theirs: "Grind",
          ours: "Polish",
          message: "Both the release and this method changed name"
        }
      ]
    });
  });

  it("adds a row the release added, keeping its lineage", () => {
    const theirs = withRows("step", (rows) => [
      ...rows,
      {
        id: "s4",
        lineageId: "L-s4",
        operationId: "op20",
        sortOrder: 2,
        name: "Grind"
      }
    ]);
    expect(merge(theirs)).toEqual({
      changes: [
        {
          op: "create",
          entity: "step",
          ref: "step:L-s4",
          lineageId: "L-s4",
          parent: { lineageId: "L-op20" },
          fields: { sortOrder: 2, name: "Grind" }
        }
      ],
      conflicts: []
    });
  });

  it("deletes a row the release removed and the method kept as it was", () => {
    const theirs = withRows("step", (rows) =>
      rows.filter((row) => row.id !== "s3")
    );
    expect(merge(theirs)).toEqual({
      changes: [{ op: "delete", entity: "step", lineageId: "L-s3" }],
      conflicts: []
    });
  });

  it("refuses to delete a step the floor recorded results on", () => {
    // A job with no parts: its rows otherwise match the item's.
    const strip = (doc: MethodDocument): MethodDocument => ({
      ...doc,
      materialSteps: [],
      rows: { ...doc.rows, material: [] }
    });
    const job = strip(
      methodDoc({
        root: { ...methodDoc().root, type: "job" },
        recorded: {
          operationIdsWithEvents: new Set(),
          stepIdsWithRecords: new Set(["s3"]),
          materialIssued: new Map()
        }
      })
    );
    const result = mergeMethodUpgrade(
      buildMethodSnapshot(strip(methodDoc())),
      buildMethodSnapshot(
        strip(withRows("step", (rows) => rows.filter((row) => row.id !== "s3")))
      ),
      job
    );
    expect(result.changes).toEqual([]);
    expect(result.conflicts.map((c) => [c.lineageId, c.reason])).toEqual([
      ["L-s3", "step_has_records"]
    ]);
  });

  it("moves a step the release moved to another operation", () => {
    const theirs = withRows("step", (rows) =>
      rows.map((row) =>
        row.id === "s2" ? { ...row, operationId: "op20" } : row
      )
    );
    expect(merge(theirs)).toEqual({
      changes: [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s2",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      conflicts: []
    });
  });
});
