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
  LOCKED_REVISION_MESSAGE,
  methodWriteRefusal,
  pickSyncDraft
} from "./items.service";

// A minimal live methodMaterial row (only the fields diffMethod compares + id).

// A staged material pointing back at a live material via sourceMaterialId.

const EMPTY = {
  baseMaterials: [],
  targetMaterials: [],
  baseOperations: [],
  targetOperations: []
};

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
  it("finds none when every Draft is a change notice's", () => {
    expect(
      pickSyncDraft([{ id: "v2", version: 2, changeOrderId: "co_1" }])
    ).toBeNull();
    expect(pickSyncDraft([])).toBeNull();
  });
});
