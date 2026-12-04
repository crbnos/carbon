// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { OnshapeBomNode } from "./bom";
import {
  assemblyAssetRows,
  assemblyCurrentFileRows,
  assemblyDrawingDocuments,
  assemblyDrawingTargets,
  assemblyTextChanges,
  bomLineItemType,
  buildAssemblyPlan,
  buildPartPlan,
  buildReleasePlan,
  changeNoticeDescriptionJson,
  currentItemFields,
  defaultUnitOfMeasureCode,
  duplicateRemovals,
  mergeChangeNoticeEdit,
  mergeEditsForCreates,
  mergeExistingItemEdits,
  mergeItemEdits,
  pairManualLines,
  pickAdoptTarget,
  pickBomChildRow,
  pickLatestRow,
  pickReuseRow,
  pickRevisionBase,
  planCreatedItem,
  planExistingItem,
  proposeItem,
  proposeMappedItem,
  reconcileMethodForReplenishment,
  rowDrawingKey,
  withAssemblyDrawings,
  withCurrentFiles,
  withRefusedMethods
} from "./plan";
import { DEFAULT_PUSH_DEFAULTS } from "./preferences";
import type { PlanItemField, PropertyMapEntry } from "./properties";
import type { PanelRelease } from "./releases";

const options = {
  unitsOfMeasure: [
    { code: "EA", name: "Each" },
    { code: "M", name: "Meter" }
  ],
  defaults: DEFAULT_PUSH_DEFAULTS
};

const node = (over: Partial<OnshapeBomNode> = {}): OnshapeBomNode => ({
  index: "1",
  level: 1,
  partNumber: "PAD-005",
  revision: null,
  name: "Foot pad",
  description: null,
  quantity: 1,
  itemSource: null,
  children: [],
  ...over
});

describe("proposeItem", () => {
  it("defaults an in-house part to Make / Make to Order / Inventory / EA", () => {
    expect(
      proposeItem({ partNumber: "PAD-005", name: "Foot pad" }, options)
    ).toEqual({
      readableId: "PAD-005",
      revision: "0",
      name: "Foot pad",
      description: null,
      replenishmentSystem: "Make",
      defaultMethodType: "Make to Order",
      itemTrackingType: "Inventory",
      unitOfMeasureCode: "EA"
    });
  });

  it("defaults a Standard content BOM row to Buy / Pull from Inventory", () => {
    const item = proposeItem(
      {
        partNumber: "HDW-010",
        name: null,
        standardContent: true,
        revision: "B"
      },
      options
    );
    expect(item.replenishmentSystem).toBe("Buy");
    expect(item.defaultMethodType).toBe("Pull from Inventory");
    expect(item.name).toBe("HDW-010");
    expect(item.revision).toBe("B");
  });

  it("never proposes a unit the company lacks", () => {
    expect(
      defaultUnitOfMeasureCode({
        unitsOfMeasure: [{ code: "PC", name: "x" }],
        defaults: DEFAULT_PUSH_DEFAULTS
      })
    ).toBe("PC");
    expect(
      defaultUnitOfMeasureCode({
        unitsOfMeasure: [],
        defaults: DEFAULT_PUSH_DEFAULTS
      })
    ).toBe("EA");
  });
});

describe("mergeItemEdits", () => {
  const proposed = proposeItem(
    { partNumber: "PAD-005", name: "Foot pad" },
    options
  );

  it("applies valid edits and trims text", () => {
    const merged = mergeItemEdits(
      proposed,
      {
        name: "  Rubber foot pad ",
        description: " Nitrile ",
        replenishmentSystem: "Buy",
        defaultMethodType: "Purchase to Order",
        itemTrackingType: "Batch",
        unitOfMeasureCode: "M"
      },
      options
    );
    expect(merged).toEqual({
      ok: true,
      item: {
        ...proposed,
        name: "Rubber foot pad",
        description: "Nitrile",
        replenishmentSystem: "Buy",
        defaultMethodType: "Purchase to Order",
        itemTrackingType: "Batch",
        unitOfMeasureCode: "M"
      }
    });
  });

  it("refuses an empty name, unknown enums and foreign units", () => {
    const merged = mergeItemEdits(
      proposed,
      {
        name: "  ",
        replenishmentSystem: "Steal" as never,
        defaultMethodType: "Wish" as never,
        itemTrackingType: "Lot" as never,
        unitOfMeasureCode: "KG"
      },
      options
    );
    expect(merged.ok).toBe(false);
    if (merged.ok) return;
    expect(merged.errors).toEqual([
      "Name is required",
      "Replenishment system is not valid",
      "Default method type is not valid",
      "Tracking type is not valid",
      "Unit of measure is not one of the company's units"
    ]);
  });

  it("holds the merged pair to the replenishment/method interlock", () => {
    const merged = mergeItemEdits(
      proposed,
      { defaultMethodType: "Purchase to Order" },
      options
    );
    expect(merged).toEqual({
      ok: false,
      errors: ["Purchase to Order is not a valid method for Make items"]
    });
    // Changing both sides together is fine.
    expect(
      mergeItemEdits(
        proposed,
        { replenishmentSystem: "Buy", defaultMethodType: "Purchase to Order" },
        options
      ).ok
    ).toBe(true);
  });

  it("ignores locked and unknown keys", () => {
    const merged = mergeItemEdits(
      proposed,
      { readableId: "HACK", revision: "Z", foo: 1 } as never,
      options
    );
    expect(merged).toEqual({ ok: true, item: proposed });
  });

  it("merges edits for many creates, reporting errors per key", () => {
    const { items, errors } = mergeEditsForCreates(
      [
        { key: "a", proposed },
        { key: "b", proposed }
      ],
      { a: { name: "A" }, b: { name: "" } },
      options
    );
    expect(items.get("a")?.name).toBe("A");
    expect(items.has("b")).toBe(false);
    expect(errors).toEqual([{ key: "b", errors: ["Name is required"] }]);
  });
});

describe("reconcileMethodForReplenishment", () => {
  it("keeps a legal method and swaps an illegal one for the first allowed", () => {
    expect(reconcileMethodForReplenishment("Make", "Make to Order")).toBe(
      "Make to Order"
    );
    expect(reconcileMethodForReplenishment("Buy", "Make to Order")).toBe(
      "Pull from Inventory"
    );
  });
});

describe("currentItemFields", () => {
  it("coerces an item's stored fields to the enums", () => {
    expect(
      currentItemFields({
        replenishmentSystem: "Make",
        defaultMethodType: "Make to Order",
        itemTrackingType: "Serial"
      })
    ).toEqual({
      replenishmentSystem: "Make",
      defaultMethodType: "Make to Order",
      itemTrackingType: "Serial"
    });
  });

  it("falls back for missing values and reconciles an illegal pair", () => {
    expect(
      currentItemFields({
        replenishmentSystem: "Buy",
        defaultMethodType: "Make to Order",
        itemTrackingType: null
      })
    ).toEqual({
      replenishmentSystem: "Buy",
      defaultMethodType: "Pull from Inventory",
      itemTrackingType: "Inventory"
    });
  });
});

describe("mergeExistingItemEdits", () => {
  const current = {
    replenishmentSystem: "Make",
    defaultMethodType: "Make to Order",
    itemTrackingType: "Inventory"
  } as const;

  it("returns no changes for an empty edit", () => {
    const result = mergeExistingItemEdits(current, undefined);
    expect(result).toEqual({ ok: true, values: current, changed: {} });
  });

  it("returns only the fields that differ from the current values", () => {
    const result = mergeExistingItemEdits(current, {
      replenishmentSystem: "Make",
      itemTrackingType: "Serial"
    });
    expect(result).toEqual({
      ok: true,
      values: { ...current, itemTrackingType: "Serial" },
      changed: { itemTrackingType: "Serial" }
    });
  });

  it("refuses a method the replenishment system does not allow", () => {
    const result = mergeExistingItemEdits(current, {
      replenishmentSystem: "Buy",
      defaultMethodType: "Make to Order"
    });
    expect(result.ok).toBe(false);
  });

  it("ignores name, description and unit on an existing edit", () => {
    const result = mergeExistingItemEdits(current, {
      name: "Ignored",
      description: "Ignored",
      unitOfMeasureCode: "M"
    });
    expect(result).toEqual({ ok: true, values: current, changed: {} });
  });
});

describe("mergeChangeNoticeEdit", () => {
  it("applies a name and clears an empty description", () => {
    expect(
      mergeChangeNoticeEdit(
        { name: "Onshape release A", description: "x" },
        { name: " ECO-12 ", description: "  " }
      )
    ).toEqual({
      ok: true,
      changeNotice: { name: "ECO-12", description: null }
    });
  });

  it("refuses an empty name", () => {
    expect(
      mergeChangeNoticeEdit({ name: "n", description: null }, { name: "" })
    ).toEqual({ ok: false, errors: ["Change notice name is required"] });
  });
});

describe("buildPartPlan", () => {
  const parts = [
    {
      partId: "p1",
      name: "Foot pad",
      partNumber: "PAD-005",
      revision: null,
      description: "Rubber",
      microversionId: "m2"
    },
    { partId: "p2", name: "Stud", partNumber: "STD-006", revision: "A" },
    { partId: "p3", name: "Nameless", partNumber: null, revision: null },
    { partId: "p4", name: "Top", partNumber: "TOP-001", revision: null }
  ];
  const items = [
    {
      id: "item-1",
      readableId: "PAD-005",
      revision: "0",
      name: "Foot pad (old)",
      description: null
    },
    { id: "item-2", readableId: "STD-006", revision: "0", name: "Stud" }
  ];
  /** PAD-005 linked to item-1 at microversion m1 (the part is now at m2). */
  const linked = (microversionId = "m1") => [
    {
      entityId: "item-1",
      externalId: "d:e:p1",
      lastSyncedAt: null,
      metadata: { microversionId }
    }
  ];
  const planParts = (over: Partial<Parameters<typeof buildPartPlan>[0]>) =>
    buildPartPlan({
      documentId: "d",
      elementId: "e",
      parts,
      requestedPartIds: ["p1"],
      mappings: linked(),
      items,
      options,
      ...over
    });

  it("classifies create / adopt / update / unchanged / skip in request order", () => {
    const rows = planParts({
      requestedPartIds: ["p4", "p1", "p2", "p3", "missing"]
    });
    expect(rows.map((r) => [r.partId, r.action])).toEqual([
      ["p4", "create"],
      ["p1", "update"],
      ["p2", "adopt"],
      ["p3", "skip-no-part-number"]
    ]);
    expect(rows[0]?.proposed?.readableId).toBe("TOP-001");
    expect(rows[1]?.itemId).toBe("item-1");
    // Descriptions default to Set at creation: kept, shown as a difference.
    expect(rows[1]?.changes).toEqual([]);
    expect(rows[1]?.keptDifferences).toEqual([
      {
        label: "Short Description",
        onshape: "Foot pad",
        carbon: "Foot pad (old)"
      },
      { label: "Long Description", onshape: "Rubber", carbon: null }
    ]);
    expect(rows[2]?.item?.readableId).toBe("STD-006");
    expect(rows[2]?.proposed).toBeNull();
  });

  it("overwrites the descriptions set to Update on every push", () => {
    const rows = planParts({
      mapping: {
        map: [],
        definitions: [],
        descriptionModes: { name: "everyPush", description: "create" },
        heldCustomFields: new Map()
      }
    });
    expect(rows[0]?.changes).toEqual([
      { field: "name", from: "Foot pad (old)", to: "Foot pad" }
    ]);
    expect(rows[0]?.keptDifferences).toEqual([
      { label: "Long Description", onshape: "Rubber", carbon: null }
    ]);
  });

  it("reports unchanged when the mapping's microversion matches", () => {
    const rows = planParts({
      mappings: linked("m2")
    });
    expect(rows[0]?.action).toBe("unchanged");
    expect(rows[0]?.changes).toEqual([]);
  });

  it("judges a workspace part unchanged by its workspace's source state, not Onshape's part microversion", () => {
    expect(
      planParts({ mappings: linked("ws-1"), sourceState: "ws-1" })[0]?.action
    ).toBe("unchanged");
    expect(
      planParts({ mappings: linked("m2"), sourceState: "ws-2" })[0]?.action
    ).toBe("update");
    // Unread: the part exports, even though its part microversion matches.
    expect(
      planParts({ mappings: linked("m2"), sourceState: null })[0]
    ).toMatchObject({ action: "update", microversionId: null });
  });

  it("judges a version part unchanged when an assembly push exported its model from that version", () => {
    // The assembly push records the version, not the part microversion (m1 here, m2 now).
    const exported = (modelVersionId: string) => [
      { ...linked()[0]!, metadata: { microversionId: null, modelVersionId } }
    ];
    expect(
      planParts({ mappings: exported("v3"), versionId: "v3" })[0]?.action
    ).toBe("unchanged");
    expect(
      planParts({ mappings: exported("v3"), versionId: "v4" })[0]?.action
    ).toBe("update");
    // On a workspace the recorded version says nothing.
    expect(
      planParts({ mappings: exported("v3"), sourceState: "ws-1" })[0]?.action
    ).toBe("update");
  });

  it("treats a mapping whose item is gone as no link", () => {
    const rows = planParts({
      mappings: [
        { entityId: "deleted", externalId: "d:e:p1", lastSyncedAt: null }
      ]
    });
    expect(rows[0]?.action).toBe("adopt");
  });
});

type AssemblyInput = Parameters<typeof buildAssemblyPlan>[0];

const top = node({ index: "1", partNumber: "TOP-001", name: "Top" });

/** A workspace push of WB-100 whose BOM is one TOP-001 line, nothing in Carbon. */
const planAssembly = (over: Partial<AssemblyInput> = {}) =>
  buildAssemblyPlan({
    documentId: "d",
    wv: "w",
    wvId: "w1",
    elementId: "e",
    root: {
      partNumber: "WB-100",
      name: "Workbench",
      description: null,
      revision: null
    },
    nodes: [top],
    items: [],
    methodByItemId: new Map(),
    mappedLinesByMethodId: new Map(),
    manualLinesByMethodId: new Map(),
    options,
    ...over
  });

/** WB-100 exists in Carbon with an Active make method. */
const releasedRoot = {
  items: [{ id: "root", readableId: "WB-100", revision: "0", name: "W" }],
  methodByItemId: new Map([
    ["root", { id: "active", status: "Active" as const }]
  ])
};

describe("buildAssemblyPlan", () => {
  const nodes: OnshapeBomNode[] = [
    node({
      index: "1",
      partNumber: "ASM-008",
      name: "Foot assembly",
      quantity: 4,
      children: [
        node({ index: "1.1", level: 2, partNumber: "LEG-003", name: "Leg" }),
        node({
          index: "1.2",
          level: 2,
          partNumber: "HDW-010",
          name: "Bolt",
          standardContent: true,
          quantity: 2
        }),
        node({ index: "1.3", level: 2, partNumber: null, name: "Unnamed" })
      ]
    }),
    node({ index: "2", partNumber: "TOP-001", name: "Top" })
  ];

  describe("released methods", () => {
    const build = (
      reusableDraftByItemId?: Map<
        string,
        { id: string; version: number | null }
      >
    ) =>
      planAssembly({
        ...releasedRoot,
        mappedLinesByMethodId: new Map([
          ["active", [{ readableId: "OLD-1", quantity: 1 }]],
          ["draft", [{ readableId: "DRAFT-1", quantity: 2 }]]
        ]),
        reusableDraftByItemId
      });

    it("counts the Active method's lines when the push will copy a new Draft", () => {
      const [method] = build().methods;
      expect(method?.status).toBe("active");
      expect(method?.reusedDraftVersion).toBeUndefined();
      expect(method?.replaces).toEqual([{ readableId: "OLD-1", quantity: 1 }]);
    });

    it("takes a refused method out and lists it with its reason", () => {
      const plan = withRefusedMethods(
        build(),
        new Map([["root", "its make method is a Draft on change notice CN-1."]])
      );
      expect(plan.methods).toEqual([]);
      expect(plan.skipped).toContain(
        "WB-100: its make method is a Draft on change notice CN-1."
      );
    });

    it("does not refuse an Active method the push leaves unchanged", () => {
      const built = planAssembly({
        ...releasedRoot,
        mappedLinesByMethodId: new Map([
          ["active", [{ readableId: "TOP-001", quantity: 1 }]]
        ])
      });
      expect(built.methods[0]?.unchanged).toBe(true);
      expect(withRefusedMethods(built, new Map([["root", "released"]]))).toBe(
        built
      );
    });

    it("counts the reused Draft's lines and names its version", () => {
      const [method] = build(
        new Map([["root", { id: "draft", version: 3 }]])
      ).methods;
      expect(method?.reusedDraftVersion).toBe(3);
      expect(method?.replaces).toEqual([
        { readableId: "DRAFT-1", quantity: 2 }
      ]);
    });

    describe("unchanged", () => {
      const unchanged = (
        lines: Array<{ readableId: string; quantity: number }>,
        reusableDraftByItemId?: Map<
          string,
          { id: string; version: number | null }
        >
      ) =>
        planAssembly({
          ...releasedRoot,
          nodes: [
            node({ index: "1", partNumber: "TOP-001", name: "Top" }),
            node({
              index: "2",
              partNumber: "LEG-003",
              name: "Leg",
              quantity: 4
            })
          ],
          mappedLinesByMethodId: new Map([["active", lines]]),
          reusableDraftByItemId
        }).methods[0]?.unchanged;
      const matching = [
        { readableId: "TOP-001", quantity: 1 },
        { readableId: "LEG-003", quantity: 4 }
      ];

      it("needs no Draft when the released method already has Onshape's lines", () => {
        expect(unchanged(matching)).toBe(true);
      });

      it.each([
        ["a quantity", [matching[0]!, { readableId: "LEG-003", quantity: 2 }]],
        ["a line", [matching[0]!]],
        ["the order", [matching[1]!, matching[0]!]]
      ])("needs a Draft when %s differs", (_what, lines) => {
        expect(unchanged(lines)).toBeUndefined();
      });

      it("writes into a reused Draft even when the lines match", () => {
        expect(
          unchanged(matching, new Map([["root", { id: "draft", version: 2 }]]))
        ).toBeUndefined();
      });
    });
  });

  describe("depth", () => {
    const build = (depth: "all" | "top") => planAssembly({ nodes, depth });

    it("defaults to the whole tree, and says so", () => {
      const plan = build("all");
      expect(plan.depth).toBe("all");
      expect(plan.deeper).toBeUndefined();
      expect(plan.methods.map((m) => m.parentPartNumber)).toEqual([
        "WB-100",
        "ASM-008"
      ]);
      expect(plan.items.map((i) => i.partNumber).sort()).toEqual([
        "ASM-008",
        "HDW-010",
        "LEG-003",
        "TOP-001"
      ]);
    });

    it("writes one method and only the top level's items at top depth", () => {
      const plan = build("top");
      expect(plan.methods).toHaveLength(1);
      const [rootMethod] = plan.methods;
      expect(rootMethod?.parentPartNumber).toBe("WB-100");
      // The sub-assembly is still a line of the root.
      expect(rootMethod?.writes.map((w) => w.partNumber)).toEqual([
        "ASM-008",
        "TOP-001"
      ]);
      expect(plan.items.map((i) => i.partNumber).sort()).toEqual([
        "ASM-008",
        "TOP-001"
      ]);
    });

    it("still classifies an unexploded sub-assembly as an assembly", () => {
      const item = build("top").items.find((i) => i.partNumber === "ASM-008");
      expect(item?.isAssembly).toBe(true);
      expect(item?.proposed?.replenishmentSystem).toBe("Make");
    });

    it("reports what a top-level push leaves out", () => {
      const plan = build("top");
      expect(plan.deeper?.subAssemblies).toEqual(["ASM-008"]);
      // LEG-003 and HDW-010; the unnamed row has no part number.
      expect(plan.deeper?.partCount).toBe(2);
    });
  });

  it("plans creates, reuses, methods and the line diff", () => {
    const plan = planAssembly({
      nodes,
      items: [
        { id: "wb", readableId: "WB-100", revision: "0", name: "Workbench" },
        { id: "hdw", readableId: "HDW-010", revision: "0", name: "Bolt" }
      ],
      methodByItemId: new Map([["wb", { id: "m-wb", status: "Draft" }]]),
      mappedLinesByMethodId: new Map([
        ["m-wb", [{ readableId: "ASM-008", quantity: 4 }]]
      ]),
      manualLinesByMethodId: new Map([
        ["m-wb", [{ readableId: "PAD-005", quantity: 99 }]]
      ])
    });

    expect(plan.root.action).toBe("reuse");
    expect(plan.root.itemId).toBe("wb");
    expect(
      plan.items.map((i) => [i.partNumber, i.action, i.isAssembly])
    ).toEqual([
      ["ASM-008", "create", true],
      ["LEG-003", "create", false],
      ["HDW-010", "reuse", false],
      ["TOP-001", "create", false]
    ]);
    expect(plan.items[0]?.proposed?.replenishmentSystem).toBe("Make");
    expect(plan.skipped).toEqual(["Unnamed: no part number in Onshape"]);

    expect(plan.methods.map((m) => [m.parentPartNumber, m.status])).toEqual([
      ["WB-100", "draft"],
      ["ASM-008", "new"]
    ]);
    const root = plan.methods[0];
    expect(root?.writes.map((w) => w.partNumber)).toEqual([
      "ASM-008",
      "TOP-001"
    ]);
    expect(root?.replaces).toEqual([{ readableId: "ASM-008", quantity: 4 }]);
    expect(root?.keeps).toEqual([{ readableId: "PAD-005", quantity: 99 }]);
    const sub = plan.methods[1];
    expect(sub?.writes.map((w) => w.partNumber)).toEqual([
      "LEG-003",
      "HDW-010"
    ]);
    expect(sub?.replaces).toEqual([]);
  });

  const tool = {
    id: "tool",
    readableId: "TOP-001",
    revision: "0",
    name: "Top",
    type: "Tool"
  };

  it("skips a child whose Carbon item can never be a BOM line", () => {
    const plan = planAssembly({ items: [tool] });
    expect(plan.items).toEqual([]);
    expect(plan.methods[0]?.writes).toEqual([]);
    expect(plan.skipped).toEqual([
      "TOP-001: Carbon has it as a Tool item, which cannot be a BOM line"
    ]);
  });

  it("reuses the Part when a Tool shares its number", () => {
    const plan = planAssembly({
      items: [tool, { ...tool, id: "part", type: "Part" }]
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.items.map((item) => item.itemId)).toEqual(["part"]);
    expect(plan.methods[0]?.writes.map((w) => w.partNumber)).toEqual([
      "TOP-001"
    ]);
  });

  it("flags released and missing methods on reused parents", () => {
    const plan = planAssembly({
      nodes,
      items: [
        { id: "wb", readableId: "WB-100", revision: "0", name: "Workbench" },
        { id: "asm", readableId: "ASM-008", revision: "0", name: "Foot" }
      ],
      methodByItemId: new Map([["wb", { id: "m-wb", status: "Active" }]])
    });
    expect(plan.methods.map((m) => [m.parentPartNumber, m.status])).toEqual([
      ["WB-100", "active"],
      ["ASM-008", "missing"]
    ]);
    expect(plan.root.proposed).toBeNull();
  });

  describe("conflicts", () => {
    const conflictNodes = [
      node({
        index: "1",
        partNumber: "LEG-003",
        name: "Leg",
        itemSource: { documentId: "d2", elementId: "ps", partId: "JHD" }
      }),
      node({
        index: "2",
        partNumber: "HDW-010",
        name: "Bolt",
        itemSource: { documentId: "d2", elementId: "ps", partId: "JKD" }
      }),
      node({ index: "3", partNumber: "PAD-005", name: "Pad" }),
      node({ index: "4", partNumber: "TOP-001", name: "Top" })
    ];
    const otherItems = [
      { id: "hdw", readableId: "HDW-010", revision: "0", name: "Bolt" },
      { id: "pad", readableId: "PAD-005", revision: "0", name: "Pad" }
    ];
    const build = (links: Array<[string, string]>) =>
      planAssembly({
        nodes: conflictNodes,
        items: [
          { id: "wb", readableId: "WB-100", revision: "0", name: "Workbench" },
          { id: "leg", readableId: "LEG-003", revision: "0", name: "Leg" },
          ...otherItems
        ],
        linkedItemIdByExternalId: new Map(links)
      });
    const conflicts = (plan: ReturnType<typeof build>) =>
      Object.fromEntries(plan.items.map((i) => [i.partNumber, i.conflict]));

    it("marks a reuse found by part number alone, never a linked one or a create", () => {
      const plan = build([
        ["d:e:assembly", "wb"],
        ["d2:ps:JHD", "leg"],
        // Linked, but to a different item than the number resolves to.
        ["d2:ps:JKD", "someone-else"]
      ]);
      expect(plan.root.conflict).toBeUndefined();
      expect(conflicts(plan)).toEqual({
        "LEG-003": undefined,
        "HDW-010": true,
        // No itemSource: a BOM-only row, which no push can link.
        "PAD-005": undefined,
        "TOP-001": undefined
      });
      expect(
        plan.items.filter((item) => item.bomOnly).map((item) => item.partNumber)
      ).toEqual(["PAD-005"]);
    });

    it("reads a row with a partial itemSource as BOM only", () => {
      const plan = planAssembly({
        nodes: [
          node({
            index: "1",
            partNumber: "PAD-005",
            itemSource: { documentId: "d2" }
          })
        ],
        items: otherItems
      });
      expect(plan.items[0]).toMatchObject({
        partNumber: "PAD-005",
        action: "reuse",
        bomOnly: true
      });
      expect(plan.items[0]?.conflict).toBeUndefined();
    });

    it("treats an unlinked reused root as a conflict", () => {
      expect(build([]).root.conflict).toBe(true);
    });

    it("keeps a part linked when a release added a higher revision the mapping does not point at", () => {
      // A release made Rev B the default and left the mappings on the Rev A
      // items; a link to Rev A is still a link to the part.
      const plan = planAssembly({
        nodes: conflictNodes,
        items: [
          { id: "wb-a", readableId: "WB-100", revision: "A", name: "W" },
          { id: "wb-b", readableId: "WB-100", revision: "B", name: "W" },
          { id: "leg-a", readableId: "LEG-003", revision: "A", name: "Leg" },
          { id: "leg-b", readableId: "LEG-003", revision: "B", name: "Leg" },
          ...otherItems
        ],
        linkedItemIdByExternalId: new Map([
          ["d:e:assembly", "wb-a"],
          ["d2:ps:JHD", "leg-a"]
        ])
      });
      expect(plan.root.conflict).toBeUndefined();
      expect(conflicts(plan)).toEqual({
        "LEG-003": undefined,
        "HDW-010": true,
        "PAD-005": undefined,
        "TOP-001": undefined
      });
    });
  });
});

type ReleaseItem = PanelRelease["items"][number];

const releaseItem = (over: Partial<ReleaseItem>): ReleaseItem => ({
  partNumber: "WB-100",
  revision: "A",
  elementType: 0,
  documentId: "d",
  versionId: "v1",
  elementId: "e-ps",
  partId: null,
  configuration: null,
  obsolete: false,
  state: "missing",
  itemId: null,
  ...over
});

describe("buildReleasePlan", () => {
  // Assembly WB-100 with its drawing, two parts, and a drawing of nothing.
  const release: PanelRelease = {
    releaseId: "rel-1",
    releaseName: "Release WB-100 A",
    createdAt: "2026-08-26T00:00:00Z",
    state: "not-pushed",
    items: [
      releaseItem({ elementType: 1, elementId: "e-wb" }),
      releaseItem({ partNumber: "PAD-005" }),
      releaseItem({ partNumber: "NEW-999" }),
      releaseItem({ elementType: 2, elementId: "e-drw" }),
      releaseItem({
        partNumber: "LONE-DRW",
        elementType: 2,
        elementId: "e-drw2"
      })
    ]
  };
  const planRelease = (
    over: Partial<Parameters<typeof buildReleasePlan>[0]> = {}
  ) =>
    buildReleasePlan({
      documentId: "d",
      release,
      items: [],
      bomLinesByElementId: {},
      methodByItemId: new Map(),
      options,
      ...over
    });

  it("marks a revision Onshape made obsolete and still plans it as usual", () => {
    const plan = planRelease({
      release: {
        ...release,
        items: [releaseItem({ partNumber: "PAD-005", obsolete: true })]
      }
    });
    expect(plan.items[0]).toMatchObject({
      partNumber: "PAD-005",
      action: "create",
      obsolete: true
    });
    expect(planRelease().items.some((item) => item.obsolete)).toBe(false);
  });

  it("classifies reuse / revision / create, children and drawings", () => {
    const plan = planRelease({
      items: [
        { id: "pad-0", readableId: "PAD-005", revision: "0", name: "Foot pad" },
        { id: "wb-a", readableId: "WB-100", revision: "A", name: "Workbench" },
        { id: "hdw", readableId: "HDW-010", revision: "0", name: "Bolt" }
      ],
      bomLinesByElementId: {
        "e-wb": [
          node({ partNumber: "PAD-005", name: "Foot pad" }),
          node({ index: "2", partNumber: "NEW-999", name: "Bracket" }),
          node({
            index: "3",
            partNumber: "HDW-010",
            name: "Bolt",
            standardContent: true
          }),
          node({
            index: "4",
            partNumber: "HDW-011",
            name: "Nut",
            standardContent: true
          })
        ]
      },
      methodByItemId: new Map([["wb-a", { id: "m-wb-a", status: "Active" }]])
    });

    expect(plan.items.map((i) => [i.partNumber, i.action])).toEqual([
      ["WB-100", "reuse"],
      ["PAD-005", "revision"],
      ["NEW-999", "create"],
      ["WB-100", "drawing"],
      ["LONE-DRW", "drawing-unmatched"]
    ]);
    expect(plan.items[0]?.methodStatus).toBe("active");
    expect(plan.items[1]?.baseItemId).toBe("pad-0");
    expect(plan.items[1]?.baseRevision).toBe("0");
    // The release list carries only part numbers: the name comes from the BOM.
    expect(plan.items[2]?.proposed?.name).toBe("Bracket");
    expect(plan.items[2]?.proposed?.revision).toBe("A");

    expect(plan.children.map((c) => [c.partNumber, c.action])).toEqual([
      ["HDW-010", "reuse"],
      ["HDW-011", "create"]
    ]);
    expect(plan.children[1]?.proposed?.replenishmentSystem).toBe("Buy");

    expect(plan.changeNotice).toEqual({
      name: "Release WB-100 A",
      description: null
    });
    expect(plan.makeDefault).toBe(true);
    expect(plan.alreadyPushed).toBe(false);
  });

  it("ties a drawing numbered apart from its model through the release package", () => {
    const drawingOnly: PanelRelease = {
      ...release,
      items: [
        {
          ...release.items[4]!,
          partNumber: "WB-100-DWG",
          revision: "C",
          elementId: "e-drw"
        },
        {
          ...release.items[4]!,
          partNumber: "PAD-005-DWG",
          revision: "C",
          elementId: "e-drw3"
        }
      ]
    };
    const plan = planRelease({
      release: drawingOnly,
      items: [
        { id: "wb-b", readableId: "WB-100", revision: "B", name: "Workbench" },
        { id: "wb-c", readableId: "WB-100", revision: "C", name: "Workbench" }
      ],
      drawingModelByElementId: new Map([
        ["e-drw", { partNumber: "WB-100", revision: "C" }],
        // Carbon has no PAD-005 Rev C: nothing to attach to.
        ["e-drw3", { partNumber: "PAD-005", revision: "C" }]
      ])
    });
    expect(
      plan.items.map((i) => [i.partNumber, i.action, i.drawingOf])
    ).toEqual([
      [
        "WB-100-DWG",
        "drawing",
        { partNumber: "WB-100", revision: "C", itemId: "wb-c" }
      ],
      [
        "PAD-005-DWG",
        "drawing-unmatched",
        { partNumber: "PAD-005", revision: "C" }
      ]
    ]);
    expect(plan.changeNotice).toBeNull();
  });

  it("prefers the model with the drawing's own number in the release", () => {
    const plan = planRelease({
      drawingModelByElementId: new Map([
        ["e-drw", { partNumber: "OTHER-1", revision: "A" }]
      ])
    });
    const drawing = plan.items.find((i) => i.elementId === "e-drw");
    expect(drawing?.action).toBe("drawing");
    expect(drawing?.drawingOf).toEqual({ partNumber: "WB-100", revision: "A" });
  });

  it("proposes no change notice when everything is already at its letter", () => {
    const plan = planRelease({
      release: { ...release, items: release.items.slice(0, 2) },
      items: [
        { id: "wb-a", readableId: "WB-100", revision: "A", name: "Workbench" },
        { id: "pad-a", readableId: "PAD-005", revision: "A", name: "Foot pad" }
      ]
    });
    expect(plan.alreadyPushed).toBe(true);
    expect(plan.changeNotice).toBeNull();
    expect(plan.items[0]?.methodStatus).toBe("missing");
  });

  it("is not already pushed when only a BOM child is missing, and proposes no notice for it", () => {
    const plan = planRelease({
      release: { ...release, items: release.items.slice(0, 1) },
      items: [
        { id: "wb-a", readableId: "WB-100", revision: "A", name: "Workbench" }
      ],
      bomLinesByElementId: {
        "e-wb": [
          node({
            partNumber: "HDW-011",
            name: "Nut",
            standardContent: true
          })
        ]
      },
      methodByItemId: new Map([["wb-a", { id: "m-wb-a", status: "Draft" }]])
    });
    expect(plan.children.map((c) => [c.partNumber, c.action])).toEqual([
      ["HDW-011", "create"]
    ]);
    expect(plan.alreadyPushed).toBe(false);
    // The apply records only created release items on the notice.
    expect(plan.changeNotice).toBeNull();
  });

  it("copies a new revision from the newest one, even while it waits in its notice", () => {
    const plan = planRelease({
      release: {
        ...release,
        items: [{ ...release.items[1]!, revision: "B" }]
      },
      items: [
        {
          id: "pad-0",
          readableId: "PAD-005",
          revision: "0",
          active: true,
          name: "Foot pad"
        },
        {
          id: "pad-a",
          readableId: "PAD-005",
          revision: "A",
          active: false,
          name: "Foot pad"
        }
      ]
    });
    expect(plan.items[0]).toMatchObject({
      action: "revision",
      baseItemId: "pad-a",
      baseRevision: "A"
    });
  });

  it("points a BOM child at the revision the BOM names, and says when Carbon lacks it", () => {
    const plan = planRelease({
      release: { ...release, items: release.items.slice(0, 1) },
      items: [
        { id: "wb-0", readableId: "WB-100", revision: "0", name: "Workbench" },
        {
          id: "leg-0",
          readableId: "ASM-008",
          revision: "0",
          active: true,
          name: "Leg assembly"
        },
        {
          id: "leg-a",
          readableId: "ASM-008",
          revision: "A",
          active: false,
          name: "Leg assembly"
        },
        {
          id: "top-0",
          readableId: "ASM-007",
          revision: "0",
          active: true,
          name: "Top assembly"
        }
      ],
      bomLinesByElementId: {
        "e-wb": [
          node({ partNumber: "ASM-008", name: "Leg assembly", revision: "A" }),
          node({
            index: "2",
            partNumber: "ASM-007",
            name: "Top assembly",
            revision: "B"
          })
        ]
      }
    });
    expect(
      plan.children.map((child) => [
        child.partNumber,
        child.itemId,
        child.itemRevision,
        child.missingRevision
      ])
    ).toEqual([
      ["ASM-008", "leg-a", "A", undefined],
      ["ASM-007", "top-0", "0", "B"]
    ]);
  });

  it("carries each released part's partId and configuration to the export", () => {
    const released = release.items[1]!;
    const plan = planRelease({
      release: {
        ...release,
        items: [{ ...released, partId: "JHD", configuration: "size%3DLarge" }]
      }
    });
    expect(plan.items[0]).toMatchObject({
      partNumber: "PAD-005",
      partId: "JHD",
      configuration: "size%3DLarge"
    });
  });
});

describe("pickAdoptTarget", () => {
  const rows = [
    {
      id: "mat",
      readableId: "X-1",
      revision: "0",
      name: "m",
      type: "Material"
    },
    { id: "p0", readableId: "X-1", revision: "0", name: "p", type: "Part" },
    { id: "pA", readableId: "X-1", revision: "A", name: "p", type: "Part" }
  ];
  it("prefers the Part at the Onshape revision, then the latest Part, never another type", () => {
    expect(pickAdoptTarget(rows, "A")?.id).toBe("pA");
    expect(pickAdoptTarget(rows, null)?.id).toBe("p0");
    expect(pickAdoptTarget(rows, "Z")?.id).toBe("pA");
    expect(
      pickAdoptTarget([rows[0] as (typeof rows)[number]], "0")
    ).toBeUndefined();
  });
});

describe("assemblyTextChanges", () => {
  it("writes only the descriptions Onshape gives that differ", () => {
    expect(
      assemblyTextChanges(
        { name: "Foot assembly (Carbon BOM)", description: "ours" },
        { name: "Foot assembly", description: null }
      )
    ).toEqual([
      { field: "name", from: "Foot assembly (Carbon BOM)", to: "Foot assembly" }
    ]);
    expect(
      assemblyTextChanges(
        { name: "Pad", description: null },
        { name: "Pad", description: "Rubber pad" }
      )
    ).toEqual([{ field: "description", from: null, to: "Rubber pad" }]);
  });
});

describe("released parts in workspace pushes", () => {
  const released = new Map([["TOP-001", { itemId: "top-c", revision: "C" }]]);

  it("leaves a released part alone in a part push, even when it is linked", () => {
    const rows = buildPartPlan({
      documentId: "d",
      elementId: "e",
      parts: [
        { partId: "p1", name: "Top", partNumber: "TOP-001", revision: "C" }
      ],
      requestedPartIds: ["p1"],
      mappings: [
        {
          entityId: "top-0",
          externalId: "d:e:p1",
          lastSyncedAt: null,
          metadata: { microversionId: "m1" }
        }
      ],
      items: [
        { id: "top-0", readableId: "TOP-001", revision: "0", name: "Top" },
        { id: "top-c", readableId: "TOP-001", revision: "C", name: "Top" }
      ],
      options,
      released
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "released",
      itemId: "top-c",
      item: { revision: "C" }
    });
    expect(rows[0]?.current).toBeUndefined();
  });

  it("writes no fields to a released root or child in an assembly push", () => {
    const plan = planAssembly({
      root: {
        partNumber: "WB-100",
        name: "Workbench",
        description: "New text",
        revision: "B"
      },
      items: [
        { id: "wb-b", readableId: "WB-100", revision: "B", name: "Old text" },
        { id: "top-c", readableId: "TOP-001", revision: "C", name: "Old" }
      ],
      mapping: {
        map: [],
        definitions: [],
        descriptionModes: { name: "everyPush", description: "everyPush" },
        heldCustomFields: new Map()
      },
      released: new Map([
        ["WB-100", { itemId: "wb-b", revision: "B" }],
        ["TOP-001", { itemId: "top-c", revision: "C" }]
      ])
    });
    expect(plan.root).toMatchObject({
      action: "reuse",
      itemId: "wb-b",
      released: { revision: "B" }
    });
    expect(plan.root.changes).toBeUndefined();
    expect(plan.root.current).toBeUndefined();
    expect(plan.items[0]).toMatchObject({
      action: "reuse",
      itemId: "top-c",
      released: { revision: "C" }
    });
    expect(plan.items[0]?.conflict).toBeUndefined();
    expect(plan.items[0]?.current).toBeUndefined();
  });
});

describe("buildAssemblyPlan sub-assemblies listed without components", () => {
  // A leaf row looks like a part; only its element's type says otherwise.
  const assemblies = new Set(["asm-element"]);
  const leaf = node({
    partNumber: "ASM-009",
    name: "Foot",
    itemSource: { elementId: "asm-element" }
  });
  const pad = node({ index: "2.1", level: 2, partNumber: "PAD-005" });

  it("says no BOM is written for it and still plans the row", () => {
    const plan = planAssembly({
      nodes: [leaf],
      assemblyElementIds: assemblies
    });
    expect(plan.skipped).toEqual([expect.stringMatching(/^ASM-009:/)]);
    expect(plan.items.map((item) => item.partNumber)).toEqual(["ASM-009"]);
    expect(plan.methods.map((method) => method.parentPartNumber)).toEqual([
      "WB-100"
    ]);
  });

  it("names a repeated part number once", () => {
    const plan = planAssembly({
      nodes: [leaf, { ...leaf, index: "2" }],
      assemblyElementIds: assemblies
    });
    expect(plan.skipped).toEqual([expect.stringMatching(/^ASM-009:/)]);
  });

  it.each<[string, Partial<OnshapeBomNode>]>([
    ["a Part Studio part", { itemSource: { elementId: "studio-element" } }],
    ["a row set to Show assembly only", { shownAsUnit: true }],
    ["a row Onshape expanded", { children: [pad] }]
  ])("stays silent on %s", (_, over) => {
    const plan = planAssembly({
      nodes: [{ ...leaf, ...over }],
      assemblyElementIds: assemblies
    });
    expect(plan.skipped).toEqual([]);
  });

  it("stays silent on a part number another row expands", () => {
    const plan = planAssembly({
      nodes: [leaf, { ...leaf, index: "2", children: [pad] }],
      assemblyElementIds: assemblies
    });
    expect(plan.skipped).toEqual([]);
  });

  it("claims nothing when the element types could not be read", () => {
    expect(planAssembly({ nodes: [leaf] }).skipped).toEqual([]);
  });

  it("stays silent on a sub-assembly released in Carbon", () => {
    const plan = planAssembly({
      nodes: [leaf],
      items: [{ id: "asm-c", readableId: "ASM-009", revision: "C", name: "F" }],
      released: new Map([["ASM-009", { itemId: "asm-c", revision: "C" }]]),
      assemblyElementIds: assemblies
    });
    expect(plan.skipped).toEqual([]);
  });

  it("names only the level a top-level push writes", () => {
    const parent = node({
      partNumber: "ASM-007",
      itemSource: { elementId: "asm-element" },
      children: [{ ...leaf, index: "1.1", level: 2 }]
    });
    const plan = planAssembly({
      nodes: [parent, { ...leaf, index: "2", partNumber: "ASM-008" }],
      depth: "top",
      assemblyElementIds: assemblies
    });
    expect(plan.skipped).toEqual([expect.stringMatching(/^ASM-008:/)]);
  });
});

describe("buildAssemblyPlan descriptions", () => {
  const source = (partId: string) => ({
    documentId: "d2",
    elementId: "ps",
    partId
  });
  const everyPush = {
    map: [],
    definitions: [],
    descriptionModes: { name: "everyPush", description: "everyPush" } as const,
    heldCustomFields: new Map()
  };
  const item = (id: string, readableId: string, name: string) => ({
    id,
    readableId,
    revision: "0",
    name
  });
  const build = (
    linkedItemIds?: Set<string>,
    links = new Map<string, string>(),
    mapping: typeof everyPush | null = everyPush
  ) =>
    planAssembly({
      nodes: [
        node({
          index: "1",
          partNumber: "LEG-003",
          name: "Leg tube",
          itemSource: source("JND")
        }),
        node({
          index: "2",
          partNumber: "PLT-004",
          name: "Mounting plate",
          itemSource: source("JQD")
        }),
        node({
          index: "3",
          partNumber: "HDW-010",
          name: "Hex nut",
          itemSource: source("JHD")
        })
      ],
      items: [
        item("wb", "WB-100", "Workbench (Carbon)"),
        item("leg", "LEG-003", "Leg (Carbon)"),
        item("plt", "PLT-004", "Plate (Carbon)"),
        item("hdw", "HDW-010", "Nut (Carbon)")
      ],
      linkedItemIdByExternalId: links,
      linkedItemIds,
      mapping: mapping ?? undefined
    });

  it("writes the root's and every child's this push links, not one linked elsewhere", () => {
    // LEG-003 is already linked to its row; PLT-004 is linked to another
    // Onshape part, so it keeps that link; HDW-010 is linked nowhere.
    const plan = build(
      new Set(["leg", "plt"]),
      new Map([["d2:ps:JND", "leg"]])
    );
    expect(plan.root.changes).toEqual([
      { field: "name", from: "Workbench (Carbon)", to: "Workbench" }
    ]);
    const byNumber = new Map(plan.items.map((item) => [item.partNumber, item]));
    expect(byNumber.get("LEG-003")?.changes).toEqual([
      { field: "name", from: "Leg (Carbon)", to: "Leg tube" }
    ]);
    expect(byNumber.get("PLT-004")?.changes).toBeUndefined();
    expect(byNumber.get("HDW-010")?.changes).toEqual([
      { field: "name", from: "Nut (Carbon)", to: "Hex nut" }
    ]);
  });

  it("only writes children already linked to their row when it can't tell what else is linked", () => {
    const plan = build(undefined, new Map([["d2:ps:JND", "leg"]]));
    const byNumber = new Map(plan.items.map((item) => [item.partNumber, item]));
    expect(byNumber.get("LEG-003")?.changes).toHaveLength(1);
    expect(byNumber.get("HDW-010")?.changes).toBeUndefined();
  });

  it("keeps Carbon's text when the descriptions are Set at creation", () => {
    const plan = build(new Set(["leg"]), new Map([["d2:ps:JND", "leg"]]), null);
    expect(plan.root.changes).toBeUndefined();
    expect(plan.root.keptDifferences).toEqual([
      {
        label: "Short Description",
        onshape: "Workbench",
        carbon: "Workbench (Carbon)"
      }
    ]);
    const leg = plan.items.find((item) => item.partNumber === "LEG-003");
    expect(leg?.changes).toBeUndefined();
    expect(leg?.keptDifferences).toHaveLength(1);
  });
});

describe("pairManualLines", () => {
  it("keeps a manual line for another item type that shares the number", () => {
    const { takesOver, keeps } = pairManualLines(
      [{ partNumber: "X-1", quantity: 2, itemType: "Part" }],
      [],
      [
        { readableId: "X-1", quantity: 5, itemType: "Material" },
        { readableId: "X-1", quantity: 1, itemType: "Part" }
      ]
    );
    expect(takesOver).toEqual([
      { readableId: "X-1", quantity: 1, itemType: "Part", onshapeQuantity: 2 }
    ]);
    expect(keeps).toEqual([
      { readableId: "X-1", quantity: 5, itemType: "Material" }
    ]);
  });

  it("takes over a manual line Onshape also lists, after the lines a push owns", () => {
    const { takesOver, duplicates, keeps } = pairManualLines(
      [
        { partNumber: "PAD-005", quantity: 1 },
        { partNumber: "HDW-010", quantity: 1 },
        { partNumber: "HDW-011", quantity: 1 },
        { partNumber: "STD-006", quantity: 1 }
      ],
      [{ readableId: "STD-006", quantity: 1 }],
      [
        { readableId: "PAD-005", quantity: 2 },
        { readableId: "HDW-010", quantity: 1 },
        { readableId: "GLUE-01", quantity: 1 },
        { readableId: "STD-006", quantity: 3 }
      ]
    );
    expect(takesOver).toEqual([
      { readableId: "PAD-005", quantity: 2, onshapeQuantity: 1 },
      { readableId: "HDW-010", quantity: 1, onshapeQuantity: 1 }
    ]);
    // STD-006 pairs with the line a push already owns, so its manual line
    // repeats the part on top of Onshape's quantity.
    expect(duplicates).toEqual([
      {
        readableId: "STD-006",
        quantity: 3,
        inThisMethod: true,
        inSubAssemblies: []
      }
    ]);
    expect(keeps).toEqual([{ readableId: "GLUE-01", quantity: 1 }]);
  });

  it("takes over one hand line of a part split over two and calls the other a duplicate", () => {
    // Hand lines P-1 x4 and P-1 x1, Onshape P-1 x5: keeping both would make 6.
    const result = pairManualLines(
      [{ partNumber: "P-1", quantity: 5, itemType: "Part" }],
      [],
      [
        { readableId: "P-1", quantity: 4, itemType: "Part", lineId: "l1" },
        { readableId: "P-1", quantity: 1, itemType: "Part", lineId: "l2" }
      ]
    );
    expect(result).toEqual({
      takesOver: [
        {
          readableId: "P-1",
          quantity: 4,
          itemType: "Part",
          lineId: "l1",
          onshapeQuantity: 5
        }
      ],
      duplicates: [
        {
          readableId: "P-1",
          quantity: 1,
          itemType: "Part",
          lineId: "l2",
          inThisMethod: true,
          inSubAssemblies: []
        }
      ],
      keeps: []
    });
  });

  it("calls a hand line for a part a sub-assembly below writes a duplicate, and keeps a true extra", () => {
    // A flat hand BOM on A-100; Onshape puts P-2 inside sub-assembly S-1.
    const result = pairManualLines(
      [
        { partNumber: "P-1", quantity: 5, itemType: "Part" },
        { partNumber: "S-1", quantity: 1, itemType: "Part" }
      ],
      [],
      [
        { readableId: "P-1", quantity: 5, itemType: "Part", lineId: "l1" },
        { readableId: "P-2", quantity: 1, itemType: "Part", lineId: "l2" },
        { readableId: "P-3", quantity: 1, itemType: "Part", lineId: "l3" },
        { readableId: "M-1", quantity: 1, itemType: "Material", lineId: "l4" }
      ],
      [
        { parentPartNumber: "S-1", partNumber: "P-2", itemType: "Part" },
        { parentPartNumber: "S-1", partNumber: "M-1", itemType: "Part" }
      ]
    );
    expect(result.takesOver.map((line) => line.lineId)).toEqual(["l1"]);
    expect(result.duplicates).toEqual([
      {
        readableId: "P-2",
        quantity: 1,
        itemType: "Part",
        lineId: "l2",
        inThisMethod: false,
        inSubAssemblies: ["S-1"]
      }
    ]);
    // P-3 is in no method of the push; M-1 below is a Part, not this Material.
    expect(result.keeps.map((line) => line.lineId)).toEqual(["l3", "l4"]);
  });
});

describe("buildAssemblyPlan repeated hand lines", () => {
  // A-100's Draft holds a flat hand BOM; Onshape has P-1 x5 at the top and P-2
  // inside sub-assembly S-1, and leaves P-3 out.
  const handLines = [
    { readableId: "P-1", quantity: 4, itemType: "Part", lineId: "l1" },
    { readableId: "P-1", quantity: 1, itemType: "Part", lineId: "l2" },
    { readableId: "P-2", quantity: 1, itemType: "Part", lineId: "l3" },
    { readableId: "P-3", quantity: 1, itemType: "Part", lineId: "l4" }
  ];
  const build = (over: Partial<AssemblyInput> = {}) =>
    planAssembly({
      root: {
        partNumber: "A-100",
        name: "Assembly",
        description: null,
        revision: null
      },
      nodes: [
        node({ index: "1", partNumber: "P-1", quantity: 5 }),
        node({
          index: "2",
          partNumber: "S-1",
          children: [node({ index: "2.1", level: 2, partNumber: "P-2" })]
        })
      ],
      items: [
        { id: "a", readableId: "A-100", revision: "0", name: "A" },
        { id: "s", readableId: "S-1", revision: "0", name: "S" }
      ],
      methodByItemId: new Map([
        ["a", { id: "m-a", status: "Draft" }],
        ["s", { id: "m-s", status: "Draft" }]
      ]),
      manualLinesByMethodId: new Map([["m-a", handLines]]),
      ...over
    });

  it("lists same-level and cross-level repeats as duplicates and keeps only the extra", () => {
    const [rootMethod] = build().methods;
    expect(rootMethod?.takesOver.map((line) => line.lineId)).toEqual(["l1"]);
    expect(
      rootMethod?.duplicates?.map((line) => [
        line.lineId,
        line.inThisMethod,
        line.inSubAssemblies
      ])
    ).toEqual([
      ["l2", true, []],
      ["l3", false, ["S-1"]]
    ]);
    expect(rootMethod?.keeps.map((line) => line.lineId)).toEqual(["l4"]);
  });

  it("finds no cross-level repeat when the push writes only the top level", () => {
    const [rootMethod] = build({ depth: "top" }).methods;
    expect(rootMethod?.duplicates?.map((line) => line.lineId)).toEqual(["l2"]);
    expect(rootMethod?.keeps.map((line) => line.lineId)).toEqual(["l3", "l4"]);
  });

  it("keeps a line whose only repeat is in a refused method", () => {
    const plan = withRefusedMethods(
      build(),
      new Map([["s", "its make method is a Draft on change notice CN-1."]])
    );
    const [rootMethod] = plan.methods;
    expect(rootMethod?.duplicates?.map((line) => line.lineId)).toEqual(["l2"]);
    expect(rootMethod?.keeps.map((line) => line.lineId)).toEqual(["l4", "l3"]);
  });

  it("needs a Draft for a released method whose only change is a repeated hand line", () => {
    const plan = planAssembly({
      ...releasedRoot,
      mappedLinesByMethodId: new Map([
        ["active", [{ readableId: "TOP-001", quantity: 1 }]]
      ]),
      manualLinesByMethodId: new Map([
        [
          "active",
          [
            {
              readableId: "TOP-001",
              quantity: 1,
              itemType: "Part",
              lineId: "l9"
            }
          ]
        ]
      ])
    });
    expect(plan.methods[0]?.unchanged).toBeUndefined();
    expect(plan.methods[0]?.duplicates?.map((line) => line.lineId)).toEqual([
      "l9"
    ]);
  });
});

describe("duplicateRemovals", () => {
  const plan = () =>
    buildAssemblyPlan({
      documentId: "d",
      wv: "w",
      wvId: "w1",
      elementId: "e",
      root: {
        partNumber: "A-100",
        name: "Assembly",
        description: null,
        revision: null
      },
      nodes: [
        node({ index: "1", partNumber: "P-1", quantity: 5 }),
        node({
          index: "2",
          partNumber: "S-1",
          children: [node({ index: "2.1", level: 2, partNumber: "P-2" })]
        })
      ],
      items: [{ id: "a", readableId: "A-100", revision: "0", name: "A" }],
      methodByItemId: new Map([["a", { id: "m-a", status: "Draft" }]]),
      mappedLinesByMethodId: new Map(),
      manualLinesByMethodId: new Map([
        [
          "m-a",
          [
            { readableId: "P-1", quantity: 4, itemType: "Part", lineId: "l1" },
            { readableId: "P-1", quantity: 1, itemType: "Part", lineId: "l2" },
            { readableId: "P-2", quantity: 1, itemType: "Part", lineId: "l3" },
            { readableId: "P-3", quantity: 1, itemType: "Part", lineId: "l4" }
          ]
        ]
      ]),
      options
    }).methods;
  const everyLine = new Set(["l1", "l2", "l3", "l4"]);
  const allWritten = () => true;
  const removed = (
    picked: ReadonlySet<string>,
    excluded: ReadonlySet<string> = new Set(),
    written: (parent: string, partNumber: string) => boolean = allWritten
  ) =>
    [...duplicateRemovals(plan(), picked, excluded, written).entries()].map(
      ([parent, lines]) => [parent, lines.map((line) => line.lineId)]
    );

  it("removes ticked duplicates, never the taken-over line or a true extra", () => {
    expect(removed(everyLine)).toEqual([["A-100", ["l2", "l3"]]]);
  });

  it("leaves an unticked duplicate", () => {
    expect(removed(new Set(["l3"]))).toEqual([["A-100", ["l3"]]]);
  });

  it("leaves a duplicate whose part or method the reviewer excluded", () => {
    expect(removed(everyLine, new Set(["P-1"]))).toEqual([["A-100", ["l3"]]]);
    expect(removed(everyLine, new Set(["A-100"]))).toEqual([]);
  });

  it("leaves a duplicate until Onshape's line for its part is written where it repeats", () => {
    // S-1's write of P-2 failed; A-100's own P-1 line is in place.
    expect(
      removed(everyLine, new Set(), (parent) => parent === "A-100")
    ).toEqual([["A-100", ["l2"]]]);
  });
});

describe("pickReuseRow", () => {
  it("prefers the latest Part, then any row that can be a BOM line", () => {
    const tool = { id: "t", revision: "B", type: "Tool" };
    const material = { id: "m", revision: "A", type: "Material" };
    const part = { id: "p", revision: "0", type: "Part" };
    expect(pickReuseRow([tool, material, part])?.id).toBe("p");
    expect(pickReuseRow([tool, material])?.id).toBe("m");
    expect(pickReuseRow([tool])?.id).toBe("t");
  });
});

describe("pickLatestRow", () => {
  it("orders revisions by sequence, not as text", () => {
    expect(
      pickLatestRow([{ revision: "9" }, { revision: "10" }])?.revision
    ).toBe("10");
    expect(
      pickLatestRow([{ revision: "Y" }, { revision: "AA" }])?.revision
    ).toBe("AA");
  });

  it("prefers an active revision over a newer inactive one", () => {
    expect(
      pickLatestRow([
        { revision: "B", active: true },
        { revision: "C", active: false }
      ])?.revision
    ).toBe("B");
    expect(pickLatestRow([{ revision: "C", active: false }])?.revision).toBe(
      "C"
    );
  });
});

describe("pickRevisionBase", () => {
  it("copies from the newest revision below the released one, released or not", () => {
    const rows = [
      { id: "0", revision: "0", active: true },
      { id: "A", revision: "A", active: false },
      { id: "C", revision: "C", active: false }
    ];
    expect(pickRevisionBase(rows, "B")?.id).toBe("A");
    expect(pickRevisionBase(rows, "A")?.id).toBe("0");
    expect(pickRevisionBase(rows, "D")?.id).toBe("C");
  });

  it("falls back to the latest row when none is below the released revision", () => {
    expect(
      pickRevisionBase(
        [
          { id: "C", revision: "C", active: true },
          { id: "D", revision: "D", active: false }
        ],
        "B"
      )?.id
    ).toBe("C");
    expect(pickRevisionBase([], "A")).toBeUndefined();
  });
});

describe("pickBomChildRow", () => {
  const rows = [
    { id: "0", revision: "0", active: true, type: "Part" },
    { id: "A", revision: "A", active: false, type: "Part" }
  ];

  it("takes the revision the BOM names, even one still waiting in its notice", () => {
    expect(pickBomChildRow(rows, "A")).toEqual({
      row: rows[1],
      missingRevision: null
    });
    expect(pickBomChildRow(rows, " a ").row?.id).toBe("A");
  });

  it("falls back to the latest row and names the revision Carbon lacks", () => {
    expect(pickBomChildRow(rows, "B")).toEqual({
      row: rows[0],
      missingRevision: "B"
    });
  });

  it("takes the latest row when the BOM names no revision", () => {
    expect(pickBomChildRow(rows, null)).toEqual({
      row: rows[0],
      missingRevision: null
    });
    expect(pickBomChildRow([], "B")).toEqual({
      row: undefined,
      missingRevision: null
    });
  });

  it("prefers the Part when another item type shares the number and revision", () => {
    expect(
      pickBomChildRow(
        [
          { id: "tool", revision: "A", type: "Tool" },
          { id: "part", revision: "A", type: "Part" }
        ],
        "A"
      ).row?.id
    ).toBe("part");
  });
});

describe("bomLineItemType", () => {
  it("maps reusable item types onto methodMaterial.itemType", () => {
    expect(bomLineItemType({ type: "Part" })).toBe("Part");
    expect(bomLineItemType({ type: "Material" })).toBe("Material");
    expect(bomLineItemType({ type: null })).toBe("Part");
    expect(bomLineItemType({ type: "Tool" })).toBeNull();
  });
});

describe("changeNoticeDescriptionJson", () => {
  it("wraps text as a tiptap document and keeps empty as null", () => {
    expect(changeNoticeDescriptionJson(null)).toBeNull();
    expect(changeNoticeDescriptionJson("Pushed from Onshape")).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Pushed from Onshape" }]
        }
      ]
    });
  });
});

describe("buildAssemblyPlan Show Assembly only", () => {
  const unitPlan = (mapping?: AssemblyInput["mapping"]) =>
    planAssembly({
      nodes: [
        node({
          index: "1",
          partNumber: "ASM-009",
          name: "Foot assembly",
          shownAsUnit: true,
          properties: [
            {
              propertyId: "p-make",
              name: "Make or buy",
              valueType: "ENUM",
              value: "Buy"
            }
          ]
        })
      ],
      mapping
    });

  it("reads Show Assembly only as structure: no BOM, and Make by default", () => {
    const plan = unitPlan();
    expect(plan.items[0]).toMatchObject({
      partNumber: "ASM-009",
      shownAsUnit: true,
      isAssembly: false,
      proposed: {
        replenishmentSystem: "Make",
        defaultMethodType: "Make to Order"
      }
    });
    expect(plan.methods.map((m) => m.parentPartNumber)).toEqual(["WB-100"]);
  });

  it("takes Buy for a one-unit sub-assembly only from a mapped property", () => {
    const plan = unitPlan({
      map: [
        {
          onshapePropertyId: "p-make",
          onshapeName: "Make or buy",
          valueType: "ENUM",
          target: { kind: "item", field: "replenishmentSystem" },
          mode: "create",
          translations: [
            { onshape: "Buy", carbon: "Buy" },
            { onshape: "Make", carbon: "Make" }
          ]
        }
      ],
      definitions: [],
      descriptionModes: { name: "create", description: "create" },
      heldCustomFields: new Map()
    });
    expect(plan.items[0]?.proposed).toMatchObject({
      replenishmentSystem: "Buy",
      defaultMethodType: "Pull from Inventory"
    });
    expect(plan.items[0]?.itemFields).toEqual([
      {
        field: "replenishmentSystem",
        label: "Replenishment",
        value: "Buy",
        mode: "create",
        onshapeName: "Make or buy"
      }
    ]);
  });
});

const itemField = (
  field: PlanItemField["field"],
  value: string | null,
  mode: PlanItemField["mode"] = "everyPush",
  onshapeName = "Make or buy"
): PlanItemField => ({
  field,
  label:
    {
      mpn: "Manufacturer Part Number",
      replenishmentSystem: "Replenishment",
      defaultMethodType: "Default Method Type",
      sourcingType: "Sourcing",
      itemTrackingType: "Tracking Type",
      unitOfMeasureCode: "Unit of Measure"
    }[field] ?? field,
  value,
  mode,
  onshapeName
});

describe("proposeMappedItem — precedence for a new item", () => {
  it("puts a mapped value above children, Standard content and the defaults", () => {
    const made = proposeMappedItem(
      {
        partNumber: "ASM-1",
        name: null,
        hasChildren: true,
        mapped: { replenishmentSystem: "Buy" }
      },
      options
    );
    expect(made.proposed.replenishmentSystem).toBe("Buy");
    // A mapped Buy with no mapped method takes the push default for Buy.
    expect(made.proposed.defaultMethodType).toBe("Pull from Inventory");
    expect(made.problems).toEqual([]);
  });

  it("makes a row with children Make, and a Standard content row Buy", () => {
    const buyDefaults = {
      ...options,
      defaults: {
        ...DEFAULT_PUSH_DEFAULTS,
        replenishmentSystem: "Buy" as const,
        methodTypeForMake: "Pull from Inventory" as const
      }
    };
    expect(
      proposeItem(
        { partNumber: "A", name: null, hasChildren: true },
        buyDefaults
      )
    ).toMatchObject({
      replenishmentSystem: "Make",
      defaultMethodType: "Pull from Inventory"
    });
    expect(
      proposeItem(
        { partNumber: "B", name: null, standardContent: true },
        options
      )
    ).toMatchObject({
      replenishmentSystem: "Buy",
      defaultMethodType: "Pull from Inventory"
    });
    expect(
      proposeItem({ partNumber: "C", name: null }, buyDefaults)
    ).toMatchObject({
      replenishmentSystem: "Buy",
      defaultMethodType: "Pull from Inventory"
    });
  });

  it("refuses a mapped method the replenishment does not allow", () => {
    const { proposed, problems } = proposeMappedItem(
      {
        partNumber: "P",
        name: null,
        mapped: {
          replenishmentSystem: "Buy",
          defaultMethodType: "Make to Order"
        }
      },
      options
    );
    expect(proposed.defaultMethodType).toBe("Pull from Inventory");
    expect(problems).toEqual([
      "Default Method Type: Make to Order is not a method for Buy items. Not written."
    ]);
  });

  it("writes Sourcing only on a Buy and Make item, with the method it sets", () => {
    const dropShip = proposeMappedItem(
      {
        partNumber: "P",
        name: null,
        mapped: {
          replenishmentSystem: "Buy and Make",
          sourcingType: "Drop Ship"
        }
      },
      options
    );
    expect(dropShip.proposed).toMatchObject({
      replenishmentSystem: "Buy and Make",
      sourcingType: "Drop Ship",
      defaultMethodType: "Purchase to Order"
    });
    const onMake = proposeMappedItem(
      { partNumber: "P", name: null, mapped: { sourcingType: "Drop Ship" } },
      options
    );
    expect(onMake.proposed.sourcingType).toBeUndefined();
    expect(onMake.problems).toEqual([
      "Sourcing applies only to Buy and Make items. Not written."
    ]);
  });

  it("carries a mapped MPN, tracking type and unit", () => {
    expect(
      proposeItem(
        {
          partNumber: "P",
          name: null,
          mapped: {
            mpn: "SKF-6203",
            itemTrackingType: "Serial",
            unitOfMeasureCode: "M"
          }
        },
        options
      )
    ).toMatchObject({
      mpn: "SKF-6203",
      itemTrackingType: "Serial",
      unitOfMeasureCode: "M"
    });
  });
});

describe("planExistingItem — modes", () => {
  const current = currentItemFields({
    replenishmentSystem: "Make",
    defaultMethodType: "Make to Order",
    itemTrackingType: "Inventory",
    sourcingType: "Specified",
    unitOfMeasureCode: "EA",
    mpn: null
  });
  const plan = (itemFields: PlanItemField[]) =>
    planExistingItem({
      current,
      item: { name: "Bracket", description: null },
      onshape: { name: "Bracket", description: null },
      resolved: { fields: [], itemFields, problems: [] },
      heldCustomFields: {},
      descriptionModes: { name: "create", description: "create" },
      units: options.unitsOfMeasure
    });

  it("writes an every-push Buy with the method the item page sets", () => {
    const planned = plan([itemField("replenishmentSystem", "Buy")]);
    expect(planned.target).toMatchObject({
      replenishmentSystem: "Buy",
      defaultMethodType: "Purchase to Order"
    });
    expect(planned.itemFieldChanges).toEqual([
      {
        field: "replenishmentSystem",
        label: "Replenishment",
        from: "Make",
        to: "Buy",
        onshapeName: "Make or buy"
      },
      {
        field: "defaultMethodType",
        label: "Default Method Type",
        from: "Make to Order",
        to: "Purchase to Order",
        onshapeName: null
      }
    ]);
    expect(planned.keptDifferences).toBeUndefined();
  });

  it("keeps Carbon's value for a Set at creation mapping and says so", () => {
    const planned = plan([itemField("replenishmentSystem", "Buy", "create")]);
    expect(planned.target).toBeUndefined();
    expect(planned.itemFieldChanges).toBeUndefined();
    expect(planned.keptDifferences).toEqual([
      { label: "Replenishment", onshape: "Buy", carbon: "Make" }
    ]);
  });

  it("writes nothing for an empty or matching value", () => {
    const planned = plan([
      itemField("replenishmentSystem", null),
      itemField("itemTrackingType", "Inventory", "everyPush", "Tracking")
    ]);
    expect(planned.target).toBeUndefined();
    expect(planned.keptDifferences).toBeUndefined();
  });

  it("orders the interlock: replenishment, then method, then sourcing", () => {
    const planned = plan([
      itemField("replenishmentSystem", "Buy and Make"),
      itemField(
        "defaultMethodType",
        "Pull from Inventory",
        "everyPush",
        "Method"
      ),
      itemField("sourcingType", "Drop Ship", "everyPush", "Sourcing")
    ]);
    expect(planned.target).toMatchObject({
      replenishmentSystem: "Buy and Make",
      sourcingType: "Drop Ship",
      defaultMethodType: "Purchase to Order"
    });
    expect(planned.mappedFieldProblems).toBeUndefined();
  });

  it("moves Make to Order off an every-push Buy and Make, so apply accepts the pair", () => {
    // Make / Make to Order item; Onshape maps Replenishment to Buy and Make.
    const planned = plan([itemField("replenishmentSystem", "Buy and Make")]);
    expect(planned.target).toMatchObject({
      replenishmentSystem: "Buy and Make",
      defaultMethodType: "Pull from Inventory"
    });
    expect(planned.mappedFieldProblems).toBeUndefined();
    const applied = mergeExistingItemEdits(current, null, planned.target);
    expect(applied.ok).toBe(true);
  });

  it("lists only the mapped values a new item takes", () => {
    const created = planCreatedItem(
      { partNumber: "P", name: null },
      {
        fields: [],
        itemFields: [
          itemField("sourcingType", "Drop Ship", "create", "Sourcing"),
          itemField("mpn", "MPN-1", "create", "MPN")
        ],
        problems: []
      },
      options
    );
    expect(created.proposed.sourcingType).toBeUndefined();
    expect(created.itemFields?.map((field) => field.field)).toEqual(["mpn"]);
    expect(created.mappedFieldProblems).toEqual([
      "Sourcing applies only to Buy and Make items. Not written."
    ]);
  });

  it("skips Sourcing on a Make item, and a method Make does not allow", () => {
    const planned = plan([
      itemField("sourcingType", "Drop Ship", "everyPush", "Sourcing"),
      itemField("defaultMethodType", "Purchase to Order", "everyPush", "Method")
    ]);
    expect(planned.target).toBeUndefined();
    expect(planned.mappedFieldProblems).toEqual([
      "Default Method Type: Purchase to Order is not a method for Make items. Not written.",
      "Sourcing applies only to Buy and Make items. Not written."
    ]);
  });

  it("lists a method that goes with another change after it, and credits a mapping only for its own value", () => {
    const planned = plan([
      itemField("replenishmentSystem", "Buy and Make"),
      itemField(
        "defaultMethodType",
        "Pull from Inventory",
        "everyPush",
        "Method"
      ),
      itemField("sourcingType", "Drop Ship", "everyPush", "Sourcing")
    ]);
    expect(
      planned.itemFieldChanges?.map((change) => [
        change.field,
        change.onshapeName
      ])
    ).toEqual([
      ["replenishmentSystem", "Make or buy"],
      ["sourcingType", "Sourcing"],
      ["defaultMethodType", null]
    ]);
  });

  it("names the method Carbon holds, not the one the editor starts from", () => {
    // Carbon stores Make to Order on a Buy and Make item; the snapshot
    // reconciles it to a method the pair allows.
    const row = {
      name: "Bracket",
      description: null,
      replenishmentSystem: "Buy and Make",
      defaultMethodType: "Make to Order",
      itemTrackingType: "Inventory",
      sourcingType: "Specified"
    };
    const planned = planExistingItem({
      current: currentItemFields(row),
      item: row,
      onshape: { name: "Bracket", description: null },
      resolved: {
        fields: [],
        itemFields: [
          itemField("sourcingType", "Drop Ship", "everyPush", "Sourcing")
        ],
        problems: []
      },
      heldCustomFields: {},
      descriptionModes: { name: "create", description: "create" },
      units: options.unitsOfMeasure
    });
    expect(
      planned.itemFieldChanges?.find(
        (change) => change.field === "defaultMethodType"
      )
    ).toMatchObject({ from: "Make to Order", to: "Purchase to Order" });
  });

  it("writes every-push custom fields and keeps Set at creation ones out", () => {
    const field = (
      fieldId: string,
      mode: "create" | "everyPush",
      value: string
    ) => ({
      fieldId,
      name: fieldId,
      mode,
      dataTypeId: 5,
      listOptions: null,
      value,
      onshapeName: fieldId
    });
    const planned = planExistingItem({
      current,
      item: { name: "Bracket" },
      onshape: { name: "Bracket", description: null },
      resolved: {
        fields: [
          field("Finish", "everyPush", "Anodized"),
          field("Coating", "create", "Zinc")
        ],
        itemFields: [],
        problems: []
      },
      heldCustomFields: { Finish: "Raw", Coating: "None" },
      descriptionModes: { name: "create", description: "create" },
      units: options.unitsOfMeasure
    });
    expect(planned.customFields?.map((f) => f.fieldId)).toEqual(["Finish"]);
    expect(planned.keptDifferences).toEqual([
      { label: "Coating", onshape: "Zinc", carbon: "None" }
    ]);
  });
});

describe("buildPartPlan — mapped fields", () => {
  const map: PropertyMapEntry[] = [
    {
      onshapePropertyId: "p-make",
      onshapeName: "Make or buy",
      valueType: "ENUM",
      target: { kind: "item", field: "replenishmentSystem" },
      mode: "everyPush",
      translations: [
        { onshape: "Buy", carbon: "Buy" },
        { onshape: "Make", carbon: "Make" }
      ]
    }
  ];
  const mapping = {
    map,
    definitions: [],
    descriptionModes: { name: "create", description: "create" } as const,
    heldCustomFields: new Map()
  };
  const props = (value: string) =>
    new Map([
      [
        "p1",
        [
          {
            propertyId: "p-make",
            name: "Make or buy",
            valueType: "ENUM",
            value
          }
        ]
      ]
    ]);
  const build = (value: string, microversionId: string) =>
    buildPartPlan({
      documentId: "d",
      elementId: "e",
      parts: [
        {
          partId: "p1",
          name: "Bracket",
          partNumber: "BR-1",
          revision: null,
          microversionId: "m1"
        }
      ],
      requestedPartIds: ["p1"],
      mappings: [
        {
          entityId: "item-1",
          externalId: "d:e:p1",
          lastSyncedAt: null,
          metadata: { microversionId }
        }
      ],
      items: [
        {
          id: "item-1",
          readableId: "BR-1",
          revision: "0",
          name: "Bracket",
          replenishmentSystem: "Make",
          defaultMethodType: "Make to Order",
          itemTrackingType: "Inventory"
        }
      ],
      options,
      mapping,
      propertiesByPartId: props(value)
    });

  it("turns an unchanged part into an update when an every-push value differs", () => {
    const [row] = build("Buy", "m1");
    expect(row?.action).toBe("update");
    expect(row?.cadUnchanged).toBe(true);
    expect(row?.target?.replenishmentSystem).toBe("Buy");
  });

  it("leaves an unchanged part unchanged when Carbon already agrees", () => {
    const [row] = build("Make", "m1");
    expect(row?.action).toBe("unchanged");
    expect(row?.cadUnchanged).toBeUndefined();
  });

  it("gives a created part the mapped value", () => {
    const [row] = buildPartPlan({
      documentId: "d",
      elementId: "e",
      parts: [
        { partId: "p1", name: "Bracket", partNumber: "BR-2", revision: null }
      ],
      requestedPartIds: ["p1"],
      mappings: [],
      items: [],
      options,
      mapping,
      propertiesByPartId: props("Buy")
    });
    expect(row?.action).toBe("create");
    expect(row?.proposed?.replenishmentSystem).toBe("Buy");
    expect(row?.itemFields?.[0]?.onshapeName).toBe("Make or buy");
  });
});

describe("mergeExistingItemEdits on top of mapped values", () => {
  it("lays the reviewer's edit over the mapped target and reports changes against Carbon", () => {
    const current = currentItemFields({
      replenishmentSystem: "Make",
      defaultMethodType: "Make to Order",
      itemTrackingType: "Inventory"
    });
    const target = {
      ...current,
      replenishmentSystem: "Buy" as const,
      defaultMethodType: "Purchase to Order" as const
    };
    const kept = mergeExistingItemEdits(current, {}, target);
    expect(kept.ok && kept.changed).toEqual({
      replenishmentSystem: "Buy",
      defaultMethodType: "Purchase to Order"
    });
    const overridden = mergeExistingItemEdits(
      current,
      { replenishmentSystem: "Make", defaultMethodType: "Make to Order" },
      target
    );
    expect(overridden.ok && overridden.changed).toEqual({});
  });
});

describe("assembly row assets", () => {
  const source = (
    over: Partial<NonNullable<OnshapeBomNode["itemSource"]>>
  ) => ({
    documentId: "d",
    elementId: "ps",
    wvmType: "w",
    wvmId: "w1",
    ...over
  });
  const nodes: OnshapeBomNode[] = [
    node({
      index: "1",
      partNumber: "SUB-110",
      name: "Frame",
      itemSource: source({ elementId: "sub" }),
      children: [
        node({
          index: "1.1",
          level: 2,
          partNumber: "BRK-010",
          itemSource: source({ partId: "JHD" })
        })
      ]
    }),
    node({
      index: "2",
      partNumber: "PLT-020",
      itemSource: source({ partId: "JKD" })
    }),
    node({
      index: "3",
      partNumber: "NUT-M6",
      standardContent: true,
      itemSource: source({ documentId: "std", elementId: "nut", partId: "N" })
    })
  ];
  const plan = (over: Partial<AssemblyInput> = {}) =>
    planAssembly({ nodes, linkedItemIds: new Set(), ...over });
  const assetsOf = (built: ReturnType<typeof planAssembly>) =>
    Object.fromEntries(
      built.items.map((item) => [
        item.partNumber,
        item.assets ? (item.assets.model?.kind ?? "none") : "no files"
      ])
    );

  it("offers a STEP model on new parts and sub-assemblies, none on standard content", () => {
    expect(assetsOf(plan())).toEqual({
      "SUB-110": "assembly",
      "BRK-010": "partstudio",
      "PLT-020": "partstudio",
      "NUT-M6": "no files"
    });
    expect(plan().root.assets).toEqual({ model: null, drawings: [] });
  });

  it("offers files on an item already linked to its row, and on an unlinked item", () => {
    const built = plan({
      items: [
        { id: "brk", readableId: "BRK-010", revision: "0", name: "B" },
        { id: "plt", readableId: "PLT-020", revision: "0", name: "P" }
      ],
      linkedItemIdByExternalId: new Map([["d:ps:JHD", "brk"]]),
      linkedItemIds: new Set(["brk"])
    });
    expect(assetsOf(built)).toMatchObject({
      "BRK-010": "partstudio",
      "PLT-020": "partstudio"
    });
  });

  it("offers nothing on an item linked to another source, or a source linked to another item", () => {
    const built = plan({
      items: [
        { id: "brk", readableId: "BRK-010", revision: "0", name: "B" },
        { id: "plt", readableId: "PLT-020", revision: "0", name: "P" },
        { id: "other", readableId: "OTHER-1", revision: "0", name: "O" }
      ],
      linkedItemIdByExternalId: new Map([["d:ps:JKD", "other"]]),
      linkedItemIds: new Set(["brk", "other"])
    });
    expect(assetsOf(built)).toMatchObject({
      "BRK-010": "no files",
      "PLT-020": "no files"
    });
  });

  it("offers nothing on a part released in Carbon, or on a released root", () => {
    const built = plan({
      ...releasedRoot,
      items: [
        ...releasedRoot.items,
        { id: "brk", readableId: "BRK-010", revision: "A", name: "B" }
      ],
      released: new Map([
        ["BRK-010", { itemId: "brk", revision: "A" }],
        ["WB-100", { itemId: "root", revision: "A" }]
      ])
    });
    expect(assetsOf(built)["BRK-010"]).toBe("no files");
    expect(built.root.assets).toBeUndefined();
  });

  it("offers nothing when two part numbers come from one source", () => {
    const built = plan({
      nodes: [
        node({
          index: "1",
          partNumber: "PLT-020",
          itemSource: source({ partId: "JKD" })
        }),
        node({
          index: "2",
          partNumber: "PLT-021",
          itemSource: source({ partId: "JKD" })
        })
      ]
    });
    expect(assetsOf(built)).toEqual({
      "PLT-020": "no files",
      "PLT-021": "no files"
    });
  });

  it("lists the root's document and each source document once", () => {
    expect(
      assemblyDrawingDocuments(
        plan({
          nodes: [
            ...nodes,
            node({
              index: "4",
              partNumber: "PIN-030",
              itemSource: source({
                documentId: "lib",
                wvmType: "v",
                wvmId: "v7",
                partId: "P"
              })
            })
          ]
        })
      )
    ).toEqual([
      { documentId: "d", wvm: "w", wvmId: "w1" },
      { documentId: "lib", wvm: "v", wvmId: "v7" }
    ]);
  });

  it("names every row of the tree as a drawing target, rows without files included", () => {
    expect(
      assemblyDrawingTargets(plan(), nodes).map((target) => [
        target.id,
        target.kind
      ])
    ).toEqual([
      ["WB-100", "assembly"],
      ["SUB-110", "assembly"],
      ["BRK-010", "partstudio"],
      ["PLT-020", "partstudio"],
      ["NUT-M6", "partstudio"]
    ]);
  });

  it("puts a tied drawing on its row and drops one tied to a row without files", () => {
    const drawing = (elementId: string) => ({
      documentId: "d",
      wvm: "w" as const,
      wvmId: "w1",
      elementId,
      name: `Drawing ${elementId}`,
      microversionId: "mv",
      references: []
    });
    const placed = withAssemblyDrawings(
      plan(),
      {
        ties: [
          { targetIds: ["WB-100"], drawing: drawing("a") },
          { targetIds: ["PLT-020"], drawing: drawing("b") },
          { targetIds: ["PLT-020"], drawing: drawing("c") },
          { targetIds: ["NUT-M6"], drawing: drawing("d") }
        ],
        skipped: [{ elementId: "e", name: "Drawing e" }]
      },
      ["one document unread"]
    );
    expect(placed.plan.root.assets?.drawings).toEqual([
      { elementId: "a", name: "Drawing a" }
    ]);
    expect(
      placed.plan.items.find((item) => item.partNumber === "PLT-020")?.assets
        ?.drawings
    ).toEqual([
      { elementId: "b", name: "Drawing b" },
      { elementId: "c", name: "Drawing c" }
    ]);
    expect(placed.ties.map((tie) => tie.drawing.elementId)).toEqual([
      "a",
      "b",
      "c"
    ]);
    expect(placed.plan.skippedDrawings).toHaveLength(1);
    expect(placed.plan.fileWarnings).toEqual(["one document unread"]);
  });

  it("keeps a drawing on every row it shows, and only those rows' ties", () => {
    const shared = {
      documentId: "d",
      wvm: "w" as const,
      wvmId: "w1",
      elementId: "s",
      name: "Shared",
      microversionId: "mv",
      references: []
    };
    const placed = withAssemblyDrawings(plan(), {
      // NUT-M6 is Standard content: it takes no files.
      ties: [{ targetIds: ["PLT-020", "BRK-010", "NUT-M6"], drawing: shared }],
      skipped: []
    });
    expect(placed.ties).toEqual([
      { drawing: shared, targetIds: ["BRK-010", "PLT-020"] }
    ]);
  });

  it("builds the picked rows' exports on their items, counting unlinked and current files", () => {
    const drawing = (elementId: string) => ({
      documentId: "d",
      wvm: "w" as const,
      wvmId: "w1",
      elementId,
      name: `Drawing ${elementId}`,
      microversionId: "mv",
      references: []
    });
    const placed = withAssemblyDrawings(plan(), {
      ties: [
        { targetIds: ["WB-100"], drawing: drawing("a") },
        { targetIds: ["PLT-020"], drawing: drawing("b") }
      ],
      skipped: []
    });
    const marked = withCurrentFiles(placed.plan, {
      models: new Set(["PLT-020"]),
      drawings: new Set([rowDrawingKey("PLT-020", "b")])
    });
    const rows = assemblyAssetRows({
      plan: marked,
      modelRows: new Set(["PLT-020", "BRK-010"]),
      drawingRows: new Set(["WB-100", "PLT-020"]),
      root: {
        itemId: "item-WB-100",
        partNumber: "WB-100",
        kind: "assembly",
        documentId: "d",
        wvm: "w",
        wvmId: "w1",
        elementId: "root",
        configuration: null
      },
      // BRK-010's item ended up linked elsewhere.
      linkFor: (partNumber) =>
        partNumber === "BRK-010"
          ? null
          : { itemId: `item-${partNumber}`, externalId: `link-${partNumber}` }
    });
    expect(rows.models).toEqual([
      {
        itemId: "item-PLT-020",
        externalId: "link-PLT-020",
        partNumber: "PLT-020",
        kind: "partstudio",
        documentId: "d",
        wvm: "w",
        wvmId: "w1",
        elementId: "ps",
        partId: "JKD",
        configuration: null
      }
    ]);
    expect(rows.drawingTargets.map((row) => [row.itemId, row.kind])).toEqual([
      ["item-WB-100", "assembly"],
      ["item-PLT-020", "partstudio"]
    ]);
    expect(rows.drawings).toBe(2);
    expect(rows.unlinked).toBe(1);
    expect(rows.current).toEqual({ models: 1, drawings: 1 });
  });

  it("counts the root's picked drawings as unlinked when the push did not link it", () => {
    const placed = withAssemblyDrawings(plan(), {
      ties: [
        {
          targetIds: ["WB-100"],
          drawing: {
            documentId: "d",
            wvm: "w",
            wvmId: "w1",
            elementId: "a",
            name: "Drawing a",
            microversionId: "mv",
            references: []
          }
        }
      ],
      skipped: []
    });
    const rows = assemblyAssetRows({
      plan: placed.plan,
      modelRows: new Set(),
      drawingRows: new Set(["WB-100"]),
      root: null,
      linkFor: () => null
    });
    expect(rows.drawingTargets).toEqual([]);
    expect(rows.unlinked).toBe(1);
  });

  it("checks current files only for rows that have an item, each drawing on its rows", () => {
    const shared = {
      documentId: "d",
      wvm: "w" as const,
      wvmId: "w1",
      elementId: "s",
      name: "Shared",
      microversionId: "mv",
      references: []
    };
    const placed = withAssemblyDrawings(plan(), {
      ties: [{ targetIds: ["PLT-020", "BRK-010"], drawing: shared }],
      skipped: []
    });
    const rows = assemblyCurrentFileRows({
      plan: placed.plan,
      ties: placed.ties,
      itemIdFor: (partNumber) =>
        partNumber === "PLT-020" ? "item-plate" : null
    });
    expect(rows.models.map((row) => [row.partNumber, row.itemId])).toEqual([
      ["PLT-020", "item-plate"]
    ]);
    expect(
      rows.drawings.map((row) => [
        row.drawingElementId,
        row.targets.map((target) => target.itemId)
      ])
    ).toEqual([["s", ["item-plate"]]]);
  });

  it("marks files Carbon holds from an earlier state, and the root's own model", () => {
    const placed = withAssemblyDrawings(plan(), {
      ties: [
        {
          targetIds: ["PLT-020"],
          drawing: {
            documentId: "d",
            wvm: "w",
            wvmId: "w1",
            elementId: "b",
            name: "Drawing b",
            microversionId: "mv",
            references: []
          }
        }
      ],
      skipped: []
    });
    const marked = withCurrentFiles(placed.plan, {
      models: new Set(),
      drawings: new Set(),
      outOfDate: {
        models: new Set(["PLT-020"]),
        drawings: new Set([rowDrawingKey("PLT-020", "b")])
      },
      rootModel: true
    });
    const plate = marked.items.find((item) => item.partNumber === "PLT-020");
    expect(plate?.assets?.modelOutOfDate).toBe(true);
    expect(plate?.assets?.modelCurrent).toBeUndefined();
    expect(plate?.assets?.drawings).toEqual([
      { elementId: "b", name: "Drawing b", outOfDate: true }
    ]);
    expect(marked.root.modelCurrent).toBe(true);

    const unread = withCurrentFiles(placed.plan, {
      models: new Set(),
      drawings: new Set(),
      unchecked: {
        models: new Set(["PLT-020"]),
        drawings: new Set([rowDrawingKey("PLT-020", "b")])
      }
    });
    const unreadPlate = unread.items.find(
      (item) => item.partNumber === "PLT-020"
    );
    expect(unreadPlate?.assets).toMatchObject({ modelUnchecked: true });
    expect(unreadPlate?.assets?.modelOutOfDate).toBeUndefined();
    expect(unreadPlate?.assets?.drawings).toEqual([
      { elementId: "b", name: "Drawing b", unchecked: true }
    ]);
  });

  const exportsOf = (rows: ReturnType<typeof assemblyAssetRows>) => ({
    models: rows.models.map((row) => [row.partNumber, row.itemId]),
    unlinked: rows.unlinked
  });
  const onItems = (partNumber: string) => ({
    itemId: `item-${partNumber}`,
    externalId: `link-${partNumber}`
  });

  it("exports every row that offers a model when the request sends no picks, leaving out excluded rows", () => {
    expect(
      exportsOf(
        assemblyAssetRows({
          plan: plan(),
          excluded: new Set(["SUB-110"]),
          linkFor: onItems
        })
      )
    ).toEqual({
      models: [
        ["BRK-010", "item-BRK-010"],
        ["PLT-020", "item-PLT-020"]
      ],
      unlinked: 0
    });
  });

  it("exports only the rows the request picks, and none for an empty pick", () => {
    const rows = (modelRows: string[]) =>
      exportsOf(
        assemblyAssetRows({
          plan: plan(),
          modelRows: new Set(modelRows),
          linkFor: onItems
        })
      );
    expect(rows(["PLT-020", "NUT-M6"])).toEqual({
      models: [["PLT-020", "item-PLT-020"]],
      unlinked: 0
    });
    expect(rows([])).toEqual({ models: [], unlinked: 0 });
  });

  it("builds a row's export on its item and counts a row whose item ended up unlinked", () => {
    const rows = assemblyAssetRows({
      plan: plan(),
      modelRows: new Set(["PLT-020", "BRK-010"]),
      // BRK-010's item ended up linked elsewhere.
      linkFor: (partNumber) =>
        partNumber === "BRK-010" ? null : onItems(partNumber)
    });
    expect(rows.models).toEqual([
      {
        itemId: "item-PLT-020",
        externalId: "link-PLT-020",
        partNumber: "PLT-020",
        kind: "partstudio",
        documentId: "d",
        wvm: "w",
        wvmId: "w1",
        elementId: "ps",
        partId: "JKD",
        configuration: null
      }
    ]);
    expect(rows.unlinked).toBe(1);
  });
});
