// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  chooseSyncMethod,
  diffMethod,
  getItemDemand,
  getLockVerdict,
  getUnreleasedChangeOrderIssue,
  getUnreleasedChangeOrderItems,
  hashMethodSnapshot,
  LOCKED_REVISION_MESSAGE,
  methodWriteRefusal,
  pickSyncDraft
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

describe("hashMethodSnapshot", () => {
  // A snapshot read back from jsonb comes with its keys in another order.
  it("hashes one snapshot the same whatever the order of its keys", () => {
    const step = { lineage: "L-s1", name: "Saw", sortOrder: 1 };
    const snapshot = (row: Record<string, unknown>) => ({
      rows: {
        operation: [],
        step: [row],
        slide: [],
        parameter: [],
        tool: [],
        material: []
      },
      toolSteps: [],
      materialSteps: [],
      materialUses: []
    });
    const reordered = Object.fromEntries(Object.entries(step).toReversed());
    expect(hashMethodSnapshot(snapshot(reordered))).toBe(
      hashMethodSnapshot(snapshot(step))
    );
    expect(hashMethodSnapshot(snapshot({ ...step, name: "Grind" }))).not.toBe(
      hashMethodSnapshot(snapshot(step))
    );
  });
});
