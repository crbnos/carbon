// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type {
  AssemblyPlan,
  AssemblyPlanMethod,
  PartPlan,
  PartPlanRow,
  ProposedItem,
  ReleasePlan
} from "./plan";
import { DEFAULT_PUSH_DEFAULTS } from "./preferences";
import type { PlanCustomField } from "./properties";
import { BOOLEAN_TRUE, customFieldDisplayValue } from "./properties";
import type { AssemblyReview, PartReview, ReleaseReview } from "./review";
import {
  applyCount,
  applyRequestBody,
  assetCounts,
  assetOffers,
  canRepushRelease,
  changedPartNumbers,
  clearFieldErrors,
  createReview,
  defaultSelectedPartIds,
  describeMethod,
  drawingsSummary,
  editedItem,
  indexFieldErrors,
  methodBomChanges,
  normalizeWarnings,
  offeredDuplicates,
  patchPartStatuses,
  removedDuplicates,
  replenishmentMismatches,
  setAssetRows,
  setDuplicateKept
} from "./review";
import type { PanelPartStatus } from "./status";

const options = {
  unitsOfMeasure: [
    { code: "EA", name: "Each" },
    { code: "M", name: "Meter" }
  ],
  defaults: DEFAULT_PUSH_DEFAULTS
};

const proposed = (over: Partial<ProposedItem> = {}): ProposedItem => ({
  readableId: "PAD-005",
  revision: "0",
  name: "Foot pad",
  description: null,
  replenishmentSystem: "Make",
  defaultMethodType: "Make to Order",
  itemTrackingType: "Inventory",
  unitOfMeasureCode: "EA",
  ...over
});

const partRow = (over: Partial<PartPlanRow> = {}): PartPlanRow => ({
  partId: "p1",
  partNumber: "PAD-005",
  name: "Foot pad",
  description: null,
  revision: null,
  microversionId: "m1",
  action: "create",
  itemId: null,
  item: null,
  proposed: proposed(),
  changes: [],
  ...over
});

const partPlan = (rows: PartPlanRow[]): PartPlan => ({
  kind: "part",
  documentId: "d",
  wv: "w",
  wvId: "w1",
  elementId: "e",
  rows,
  options
});

const partReview = (rows: PartPlanRow[]): PartReview =>
  createReview({
    planId: "plan-1",
    expiresAt: "2026-08-30T12:00:00Z",
    scope: "d:w:w1:e",
    plan: partPlan(rows)
  }) as PartReview;

const customField = (over: Partial<PlanCustomField> = {}): PlanCustomField => ({
  fieldId: "cf-finish",
  name: "Finish",
  mode: "create",
  dataTypeId: 5,
  listOptions: null,
  value: "Anodized",
  onshapeName: "Surface finish",
  ...over
});

const method = (
  over: Partial<AssemblyPlanMethod> = {}
): AssemblyPlanMethod => ({
  parentPartNumber: "ASM-001",
  parentItemId: null,
  status: "new",
  writes: [
    {
      index: "1",
      partNumber: "PAD-005",
      name: "Foot pad",
      quantity: 4
    },
    {
      index: "2",
      partNumber: "HDW-010",
      name: "Screw",
      quantity: 8
    }
  ],
  replaces: [],
  takesOver: [],
  keeps: [],
  ...over
});

const assemblyPlan = (over: Partial<AssemblyPlan> = {}): AssemblyPlan => ({
  kind: "assembly",
  depth: "all",
  documentId: "d",
  wv: "w",
  wvId: "w1",
  elementId: "e",
  root: {
    partNumber: "ASM-001",
    name: "Base",
    description: null,
    revision: null,
    action: "create",
    itemId: null,
    proposed: proposed({ readableId: "ASM-001", name: "Base" })
  },
  items: [
    {
      partNumber: "PAD-005",
      name: "Foot pad",
      revision: null,
      action: "create",
      itemId: null,
      proposed: proposed(),
      isAssembly: false
    },
    {
      partNumber: "HDW-010",
      name: "Screw",
      revision: null,
      action: "reuse",
      itemId: "item-hdw",
      proposed: null,
      isAssembly: false
    }
  ],
  methods: [method()],
  skipped: ["Loose bracket: no part number in Onshape"],
  options,
  ...over
});

const assemblyReview = (plan = assemblyPlan()): AssemblyReview =>
  createReview({
    planId: "plan-2",
    expiresAt: "2026-08-30T12:00:00Z",
    scope: "d:w:w1:e",
    plan
  }) as AssemblyReview;

const releasePlan = (over: Partial<ReleasePlan> = {}): ReleasePlan => ({
  kind: "release",
  documentId: "d",
  releaseId: "rel-1",
  releaseName: "R1",
  createdAt: null,
  items: [
    {
      partNumber: "ASM-001",
      revision: "A",
      elementType: 1,
      elementId: "e1",
      versionId: "v1",
      action: "revision",
      baseItemId: "item-asm",
      baseRevision: "0",
      existingItemId: null,
      proposed: null,
      methodStatus: "new"
    },
    {
      partNumber: "NEW-001",
      revision: "A",
      elementType: 0,
      elementId: "e2",
      versionId: "v1",
      action: "create",
      baseItemId: null,
      baseRevision: null,
      existingItemId: null,
      proposed: proposed({ readableId: "NEW-001", revision: "A", name: "New" }),
      methodStatus: null
    },
    {
      partNumber: "ASM-001",
      revision: "A",
      elementType: 2,
      elementId: "e3",
      versionId: "v1",
      action: "drawing",
      baseItemId: null,
      baseRevision: null,
      existingItemId: null,
      proposed: null,
      methodStatus: null
    }
  ],
  children: [
    {
      partNumber: "HDW-010",
      name: "Screw",
      revision: null,
      action: "reuse",
      itemId: "item-hdw",
      proposed: null
    },
    {
      partNumber: "PAD-005",
      name: "Foot pad",
      revision: null,
      action: "create",
      itemId: null,
      proposed: proposed()
    }
  ],
  changeNotice: { name: "Onshape release R1", description: null },
  makeDefault: true,
  alreadyPushed: false,
  options,
  ...over
});

const releaseReview = (
  plan = releasePlan(),
  warnings?: string[]
): ReleaseReview =>
  createReview({
    planId: "plan-3",
    expiresAt: "2026-08-30T12:00:00Z",
    scope: "d",
    plan,
    warnings
  }) as ReleaseReview;

const settledMethod = (
  over: Partial<AssemblyPlanMethod> = {}
): AssemblyPlanMethod =>
  method({
    status: "draft",
    parentItemId: "item-asm",
    writes: [{ index: "1", partNumber: "HDW-010", name: "Screw", quantity: 8 }],
    replaces: [{ readableId: "HDW-010", quantity: 8 }],
    ...over
  });

/** An assembly already in Carbon: linked, files current, BOM as in Onshape. */
const settledReview = ({ modelCurrent = true } = {}): AssemblyReview =>
  assemblyReview(
    assemblyPlan({
      root: {
        partNumber: "ASM-001",
        name: "Base",
        description: null,
        revision: null,
        action: "reuse",
        itemId: "item-asm",
        proposed: null,
        modelCurrent: true,
        assets: { model: null, drawings: [] }
      },
      items: [
        {
          partNumber: "HDW-010",
          name: "Screw",
          revision: null,
          action: "reuse",
          itemId: "item-hdw",
          proposed: null,
          current: {
            replenishmentSystem: "Buy",
            defaultMethodType: "Pull from Inventory",
            itemTrackingType: "Inventory"
          },
          isAssembly: false,
          assets: {
            model: { partId: "part-1" } as never,
            ...(modelCurrent ? { modelCurrent: true as const } : {}),
            drawings: []
          }
        }
      ],
      methods: [settledMethod()]
    })
  );

const reusedRelease = (
  over: Partial<ReleasePlan["items"][number]> = {}
): ReleasePlan =>
  releasePlan({
    items: [
      {
        partNumber: "P-1",
        revision: "A",
        elementType: 0,
        elementId: "e1",
        versionId: "v1",
        action: "reuse",
        baseItemId: null,
        baseRevision: null,
        existingItemId: "item-p1",
        proposed: null,
        methodStatus: null,
        ...over
      }
    ],
    children: [],
    changeNotice: null
  });

describe("createReview", () => {
  it("opens a part review with the actionable rows selected and no edits", () => {
    const review = partReview([
      partRow({ partId: "p1", action: "create" }),
      partRow({ partId: "p2", action: "adopt", itemId: "i2" }),
      partRow({ partId: "p3", action: "update", itemId: "i3" }),
      partRow({ partId: "p4", action: "unchanged", itemId: "i4" }),
      partRow({ partId: "p5", action: "skip-no-part-number", partNumber: null })
    ]);
    expect(review.kind).toBe("part");
    expect([...review.selected]).toEqual(["p1", "p2", "p3"]);
    expect(review.edits).toEqual({});
    expect(review.applying).toBe(false);
    expect(review.error).toBeNull();
    expect(review.fieldErrors).toEqual({});
    expect(review.expired).toBe(false);
    expect(review.scope).toBe("d:w:w1:e");
  });

  it("opens an assembly review with nothing excluded", () => {
    const review = assemblyReview();
    expect(review.kind).toBe("assembly");
    expect(review.excluded.size).toBe(0);
  });

  it("copies the release plan's change notice and default flag, keeps warnings", () => {
    const plan = releasePlan();
    const review = releaseReview(plan, ["ASM-001: BOM could not be read"]);
    expect(review.changeNotice).toEqual(plan.changeNotice);
    expect(review.changeNotice).not.toBe(plan.changeNotice);
    expect(review.makeDefault).toBe(true);
    expect(review.warnings).toEqual(["ASM-001: BOM could not be read"]);
  });

  it("has no change notice to edit when the plan has none", () => {
    const review = releaseReview(
      releasePlan({ changeNotice: null, alreadyPushed: true })
    );
    expect(review.changeNotice).toBeNull();
    expect(review.warnings).toEqual([]);
  });
});

describe("defaultSelectedPartIds", () => {
  it("selects create, adopt and update; leaves unchanged and skipped alone", () => {
    expect([
      ...defaultSelectedPartIds([
        partRow({ partId: "a", action: "unchanged" }),
        partRow({ partId: "b", action: "update" }),
        partRow({ partId: "c", action: "skip-no-part-number" }),
        partRow({ partId: "d", action: "adopt" }),
        partRow({ partId: "e", action: "create" })
      ])
    ]).toEqual(["b", "d", "e"]);
  });
});

describe("editedItem", () => {
  it("returns the proposal itself when there is no edit", () => {
    const item = proposed();
    expect(editedItem(item, undefined)).toBe(item);
  });

  it("lays only the edited fields over the proposal", () => {
    expect(
      editedItem(proposed(), { name: "Pad", description: "Rubber" })
    ).toEqual(proposed({ name: "Pad", description: "Rubber" }));
  });
});

describe("customFieldDisplayValue", () => {
  it("renders review text for every value shape", () => {
    expect(customFieldDisplayValue(customField())).toBe("Anodized");
    expect(
      customFieldDisplayValue(customField({ value: 2.5, dataTypeId: 4 }))
    ).toBe("2.5");
    expect(customFieldDisplayValue(customField({ value: null }))).toBe("—");
  });

  it("renders a Yes/No field from the value the ERP stores", () => {
    expect(
      customFieldDisplayValue(
        customField({ value: BOOLEAN_TRUE, dataTypeId: 1 })
      )
    ).toBe("Yes");
    expect(
      customFieldDisplayValue(customField({ value: null, dataTypeId: 1 }))
    ).toBe("—");
  });
});

describe("applyRequestBody", () => {
  it("sends a part selection in plan order with edits only for selected creates", () => {
    const review = partReview([
      partRow({ partId: "p1", action: "create" }),
      partRow({ partId: "p2", action: "create", partNumber: "PAD-006" }),
      partRow({ partId: "p3", action: "adopt", itemId: "i3" })
    ]);
    const edited: PartReview = {
      ...review,
      selected: new Set(["p3", "p1"]),
      edits: {
        p1: { name: "Pad" },
        p2: { name: "Dropped" },
        p3: { name: "Never" }
      }
    };
    expect(applyRequestBody(edited)).toEqual({
      planId: "plan-1",
      selected: ["p1", "p3"],
      edits: { p1: { name: "Pad" } }
    });
  });

  it("sends manufacturing edits for a selected existing part, but never its name", () => {
    const review = partReview([
      partRow({ partId: "p1", action: "adopt", itemId: "i1" }),
      partRow({ partId: "p2", action: "update", itemId: "i2" })
    ]);
    const edited: PartReview = {
      ...review,
      selected: new Set(["p1", "p2"]),
      edits: {
        p1: { name: "Nope", replenishmentSystem: "Buy" },
        p2: { itemTrackingType: "Serial" }
      }
    };
    expect(applyRequestBody(edited)).toEqual({
      planId: "plan-1",
      selected: ["p1", "p2"],
      edits: {
        p1: { replenishmentSystem: "Buy" },
        p2: { itemTrackingType: "Serial" }
      }
    });
  });

  it("sends assembly edits for the root and included creates, and the exclusions", () => {
    const review = assemblyReview();
    const edited: AssemblyReview = {
      ...review,
      excluded: new Set(["PAD-005"]),
      edits: {
        "ASM-001": { name: "Base plate" },
        "PAD-005": { name: "Excluded" },
        "HDW-010": { name: "Reused" }
      }
    };
    expect(applyRequestBody(edited)).toEqual({
      planId: "plan-2",
      edits: { "ASM-001": { name: "Base plate" } },
      excluded: ["PAD-005"],
      modelRows: [],
      drawingRows: [],
      removeLines: []
    });
  });

  it("drops root edits when the root is reused", () => {
    const plan = assemblyPlan();
    plan.root = {
      ...plan.root,
      action: "reuse",
      itemId: "item-asm",
      proposed: null
    };
    const edited: AssemblyReview = {
      ...assemblyReview(plan),
      edits: { "ASM-001": { name: "Nope" }, "PAD-005": { name: "Pad" } }
    };
    expect(applyRequestBody(edited)).toEqual({
      planId: "plan-2",
      edits: { "PAD-005": { name: "Pad" } },
      excluded: [],
      modelRows: [],
      drawingRows: [],
      removeLines: []
    });
  });

  it("sends release edits for created items and children, the change notice and the default flag", () => {
    const edited: ReleaseReview = {
      ...releaseReview(),
      makeDefault: false,
      changeNotice: { name: "ECO-12", description: "Tolerance change" },
      edits: {
        "NEW-001": { name: "New part" },
        "PAD-005": { unitOfMeasureCode: "M" },
        "HDW-010": { name: "Reused" },
        "ASM-001": { name: "Revised" }
      }
    };
    expect(applyRequestBody(edited)).toEqual({
      planId: "plan-3",
      edits: {
        "NEW-001": { name: "New part" },
        "PAD-005": { unitOfMeasureCode: "M" }
      },
      changeNotice: { name: "ECO-12", description: "Tolerance change" },
      createChangeNotice: true,
      makeDefault: false
    });
  });

  it("drops the change notice when the review opted out of one", () => {
    const review: ReleaseReview = {
      ...releaseReview(),
      createChangeNotice: false
    };
    expect(applyRequestBody(review)).toMatchObject({
      changeNotice: null,
      createChangeNotice: false
    });
  });

  it("sends a null change notice when the plan has none", () => {
    const review = releaseReview(
      releasePlan({ changeNotice: null, alreadyPushed: true })
    );
    expect(applyRequestBody(review)).toMatchObject({ changeNotice: null });
  });

  it("leaves the notice decision to the apply when the plan proposed none", () => {
    const review = releaseReview(
      releasePlan({ changeNotice: null, alreadyPushed: true })
    );
    expect(applyRequestBody(review)).not.toHaveProperty("createChangeNotice");
  });
});

describe("applyCount", () => {
  it("counts selected parts", () => {
    const review = partReview([
      partRow({ partId: "p1", action: "create" }),
      partRow({ partId: "p2", action: "unchanged", itemId: "i2" })
    ]);
    expect(applyCount(review)).toBe(1);
  });

  it("counts the assembly rows a push writes to, not a reused item it only lists", () => {
    const review = assemblyReview();
    expect(applyCount(review)).toBe(2);
    expect(applyCount({ ...review, excluded: new Set(["PAD-005"]) })).toBe(1);
  });

  it("counts nothing when every file is current and the BOM is unchanged", () => {
    expect(applyCount(settledReview())).toBe(0);
  });

  it("counts a row whose picked file is not current, and not one whose file is", () => {
    const review = settledReview({ modelCurrent: false });
    expect(applyCount(review)).toBe(0);
    expect(applyCount({ ...review, modelRows: new Set(["HDW-010"]) })).toBe(1);
    expect(
      applyCount({ ...settledReview(), modelRows: new Set(["HDW-010"]) })
    ).toBe(0);
  });

  it("counts the root when its own model would export", () => {
    const plan = settledReview().plan;
    const { modelCurrent: _current, ...root } = plan.root;
    expect(applyCount(assemblyReview({ ...plan, root }))).toBe(1);
  });

  it("counts the parent of a BOM whose quantity changed", () => {
    const plan = settledReview().plan;
    expect(
      applyCount(
        assemblyReview({
          ...plan,
          methods: [
            settledMethod({
              replaces: [{ readableId: "HDW-010", quantity: 2 }]
            })
          ]
        })
      )
    ).toBe(1);
  });

  it("counts a reviewer's edit only when it differs from the item", () => {
    const review = settledReview();
    expect(
      applyCount({
        ...review,
        edits: { "HDW-010": { replenishmentSystem: "Buy" } }
      })
    ).toBe(0);
    expect(
      applyCount({
        ...review,
        edits: { "HDW-010": { replenishmentSystem: "Make" } }
      })
    ).toBe(1);
  });

  it("counts release model items, new children and attached drawings", () => {
    expect(applyCount(releaseReview())).toBe(4);
  });

  it("leaves out a drawing with no model to attach to", () => {
    const plan = releasePlan();
    const items = plan.items.map((item) =>
      item.action === "drawing"
        ? { ...item, action: "drawing-unmatched" as const }
        : item
    );
    expect(applyCount(releaseReview({ ...plan, items }))).toBe(3);
  });

  it("leaves out a reused revision with nothing to write, which can still be pushed again", () => {
    const review = releaseReview(reusedRelease());
    expect(applyCount(review)).toBe(0);
    expect(canRepushRelease(review)).toBe(true);
  });

  it("leaves out a reused revision a change notice locks, which cannot be pushed again", () => {
    const review = releaseReview(
      reusedRelease({ locked: "change notice CN-1: locked" })
    );
    expect(applyCount(review)).toBe(0);
    expect(canRepushRelease(review)).toBe(false);
  });

  it("counts a reused released assembly whose BOM the push rewrites", () => {
    expect(
      applyCount(
        releaseReview(reusedRelease({ elementType: 1, methodStatus: "draft" }))
      )
    ).toBe(1);
  });
});

describe("changedPartNumbers", () => {
  it("is empty when the push has nothing to write or export", () => {
    expect(changedPartNumbers(settledReview())).toEqual(new Set());
  });

  it("keeps a row with an unsaved edit that the push will write", () => {
    expect(
      changedPartNumbers({
        ...settledReview(),
        edits: { "HDW-010": { replenishmentSystem: "Make" } }
      })
    ).toEqual(new Set(["HDW-010"]));
  });

  it("keeps a row offering a file Carbon lacks, picked or not", () => {
    expect(changedPartNumbers(settledReview({ modelCurrent: false }))).toEqual(
      new Set(["HDW-010"])
    );
  });

  it("keeps the parent of a BOM the push changes", () => {
    const plan = settledReview().plan;
    expect(
      changedPartNumbers(
        assemblyReview({
          ...plan,
          methods: [
            settledMethod({
              replaces: [
                { readableId: "HDW-010", quantity: 8 },
                { readableId: "OLD-1", quantity: 1 }
              ]
            })
          ]
        })
      )
    ).toEqual(new Set(["ASM-001"]));
  });
});

describe("methodBomChanges", () => {
  const lines = (...parts: Array<[string, number]>) =>
    parts.map(([readableId, quantity]) => ({ readableId, quantity }));
  const writes = (...parts: Array<[string, number]>) =>
    parts.map(([partNumber, quantity], index) => ({
      index: String(index + 1),
      partNumber,
      name: null,
      quantity
    }));

  it("reports lines removed, added and with a new quantity", () => {
    expect(
      methodBomChanges(
        method({
          status: "draft",
          writes: writes(["KEEP-1", 2], ["QTY-1", 3], ["NEW-1", 1]),
          replaces: lines(["KEEP-1", 2], ["QTY-1", 1], ["GONE-1", 4])
        }),
        new Set()
      )
    ).toEqual({
      added: [{ partNumber: "NEW-1", quantity: 1 }],
      removed: [{ readableId: "GONE-1", quantity: 4 }],
      quantities: [{ partNumber: "QTY-1", from: 1, to: 3 }],
      reordered: false
    });
  });

  it("reports a BOM whose lines only moved", () => {
    expect(
      methodBomChanges(
        method({
          status: "draft",
          writes: writes(["B-1", 1], ["A-1", 1]),
          replaces: lines(["A-1", 1], ["B-1", 1])
        }),
        new Set()
      ).reordered
    ).toBe(true);
  });

  it("removes the line of an excluded part", () => {
    expect(
      methodBomChanges(
        method({
          status: "draft",
          writes: writes(["A-1", 1], ["B-1", 1]),
          replaces: lines(["A-1", 1], ["B-1", 1])
        }),
        new Set(["B-1"])
      ).removed
    ).toEqual([{ readableId: "B-1", quantity: 1 }]);
  });

  it("does not report a manual line taken over as added", () => {
    expect(
      methodBomChanges(
        method({
          status: "draft",
          writes: writes(["A-1", 1]),
          takesOver: [{ readableId: "A-1", quantity: 2, onshapeQuantity: 1 }]
        }),
        new Set()
      ).added
    ).toEqual([]);
  });

  it.each([
    [
      "a method missing in Carbon",
      { status: "missing" as const },
      new Set<string>()
    ],
    ["an excluded parent", {}, new Set(["ASM-001"])]
  ])("reports nothing for %s", (_name, over, excluded) => {
    expect(methodBomChanges(method(over), excluded)).toEqual({
      added: [],
      removed: [],
      quantities: [],
      reordered: false
    });
  });
});

describe("drawingsSummary", () => {
  const drawing = (state: "current" | "outOfDate" | "unchecked" | "new") => ({
    elementId: state,
    name: state,
    ...(state === "current" ? { current: true as const } : {}),
    ...(state === "outOfDate" ? { outOfDate: true as const } : {}),
    ...(state === "unchecked" ? { unchecked: true as const } : {})
  });

  it.each([
    [[], null],
    [[drawing("new")], null],
    [[drawing("current")], { state: "current", count: 1, total: 1 }],
    [[drawing("outOfDate")], { state: "out-of-date", count: 1, total: 1 }],
    [
      [drawing("current"), drawing("outOfDate")],
      { state: "out-of-date", count: 1, total: 2 }
    ],
    [
      [drawing("current"), drawing("new")],
      { state: "partly-current", count: 1, total: 2 }
    ],
    [[drawing("unchecked")], { state: "unchecked", count: 1, total: 1 }],
    [
      [drawing("current"), drawing("unchecked")],
      { state: "unchecked", count: 1, total: 2 }
    ],
    [
      [drawing("outOfDate"), drawing("unchecked")],
      { state: "out-of-date", count: 1, total: 2 }
    ]
  ])("summarises %j", (drawings, expected) => {
    expect(drawingsSummary(drawings)).toEqual(expected);
  });
});

describe("field errors", () => {
  it("indexes the server's list by key and tolerates junk", () => {
    expect(
      indexFieldErrors([
        { key: "p1", errors: ["Name is required"] },
        { key: 3, errors: ["x"] } as unknown as {
          key: string;
          errors: string[];
        },
        null as unknown as { key: string; errors: string[] }
      ])
    ).toEqual({ p1: ["Name is required"] });
    expect(indexFieldErrors(undefined)).toEqual({});
  });

  it("clears one key and returns the same object when there is nothing to clear", () => {
    const errors = { p1: ["a"], p2: ["b"] };
    expect(clearFieldErrors(errors, "p1")).toEqual({ p2: ["b"] });
    expect(clearFieldErrors(errors, "p3")).toBe(errors);
  });
});

describe("describeMethod", () => {
  it("describes a draft method with its counts", () => {
    const m = method({
      status: "draft",
      parentItemId: "item-asm",
      replaces: [{ readableId: "OLD-1", quantity: 1 }],
      keeps: [
        { readableId: "MAN-1", quantity: 1 },
        { readableId: "MAN-2", quantity: 2 }
      ]
    });
    expect(describeMethod(m, new Set())).toEqual({
      text: "ASM-001 · Draft: 2 added, 1 replaced, 2 manual kept",
      tone: "normal"
    });
  });

  it("counts manual lines taken over, and an excluded part's as kept", () => {
    const m = method({
      status: "draft",
      parentItemId: "item-asm",
      takesOver: [
        { readableId: "TOP-001", quantity: 2, onshapeQuantity: 1 },
        { readableId: "HDW-010", quantity: 8, onshapeQuantity: 8 }
      ],
      keeps: [{ readableId: "MAN-1", quantity: 1 }]
    });
    expect(describeMethod(m, new Set())).toEqual({
      text: "ASM-001 · Draft: 2 added, 0 replaced, 2 manual taken over, 1 manual kept",
      tone: "normal"
    });
    expect(describeMethod(m, new Set(["HDW-010"])).text).toBe(
      "ASM-001 · Draft: 1 added, 0 replaced, 1 manual taken over, 2 manual kept"
    );
  });

  it("labels a new method and subtracts excluded children", () => {
    expect(describeMethod(method(), new Set(["HDW-010"]))).toEqual({
      text: "ASM-001 · new method: 1 added, 0 replaced, 0 manual kept",
      tone: "normal"
    });
  });

  it("describes a released method as a new Draft version, with its counts", () => {
    const described = describeMethod(method({ status: "active" }), new Set());
    expect(described).toEqual({
      text: "ASM-001 · released in Carbon — new Draft version: 2 added, 0 replaced, 0 manual kept",
      tone: "notice"
    });
    expect(described.text).not.toMatch(/will not be applied/);
  });

  it("says a released method with no change needs no Draft", () => {
    const unchanged = method({ status: "active", unchanged: true });
    expect(describeMethod(unchanged, new Set())).toEqual({
      text: "ASM-001 · released in Carbon — no change",
      tone: "muted"
    });
    expect(describeMethod(unchanged, new Set(["PAD-005"])).tone).toBe("notice");
  });

  it("warns that a method missing in Carbon won't be written", () => {
    expect(describeMethod(method({ status: "missing" }), new Set())).toEqual({
      text: "ASM-001 · no make method in Carbon, so its lines won't be written",
      tone: "warning"
    });
  });

  it("mutes a method whose parent is excluded", () => {
    expect(
      describeMethod(
        method({ parentPartNumber: "SUB-001", status: "new" }),
        new Set(["SUB-001"])
      )
    ).toEqual({ text: "SUB-001 · excluded", tone: "muted" });
  });
});

describe("repeated hand lines", () => {
  // ASM-001's Draft: PAD-005 x1 repeats Onshape's PAD-005 here, LEG-003 x1
  // repeats SUB-1's line below; SUB-1 is written by the same push.
  const repeated = (over: Partial<AssemblyPlanMethod> = {}) =>
    method({
      status: "draft",
      parentItemId: "item-asm",
      duplicates: [
        {
          readableId: "PAD-005",
          quantity: 1,
          lineId: "l-pad",
          inThisMethod: true,
          inSubAssemblies: []
        },
        {
          readableId: "LEG-003",
          quantity: 1,
          lineId: "l-leg",
          inThisMethod: false,
          inSubAssemblies: ["SUB-1"]
        }
      ],
      keeps: [{ readableId: "GLUE-01", quantity: 1, lineId: "l-glue" }],
      ...over
    });
  const review = () =>
    assemblyReview(
      assemblyPlan({
        methods: [
          repeated(),
          method({
            parentPartNumber: "SUB-1",
            writes: [
              { index: "1", partNumber: "LEG-003", name: "Leg", quantity: 1 }
            ]
          })
        ]
      })
    );
  const ids = (map: Map<string, Array<{ lineId?: string }>>) =>
    [...map.entries()].map(([parent, lines]) => [
      parent,
      lines.map((line) => line.lineId)
    ]);

  it("ticks every repeated line for removal and sends them", () => {
    expect(ids(removedDuplicates(review()))).toEqual([
      ["ASM-001", ["l-pad", "l-leg"]]
    ]);
    const body = applyRequestBody(review()) as { removeLines: string[] };
    expect(body.removeLines).toEqual(["l-pad", "l-leg"]);
  });

  it("keeps an unticked line, and never offers a kept extra", () => {
    const unticked = setDuplicateKept(review(), "l-pad", true);
    expect(ids(removedDuplicates(unticked))).toEqual([["ASM-001", ["l-leg"]]]);
    expect(ids(offeredDuplicates(unticked))).toEqual([
      ["ASM-001", ["l-pad", "l-leg"]]
    ]);
    expect(
      ids(removedDuplicates(setDuplicateKept(unticked, "l-pad", false)))
    ).toEqual([["ASM-001", ["l-pad", "l-leg"]]]);
  });

  it("stops offering a line whose repeat is excluded", () => {
    const excluded = { ...review(), excluded: new Set(["SUB-1", "PAD-005"]) };
    expect(ids(offeredDuplicates(excluded))).toEqual([]);
  });

  it("counts removed and kept hand lines", () => {
    expect(describeMethod(repeated(), new Set(), new Set(["l-pad"])).text).toBe(
      "ASM-001 · Draft: 2 added, 0 replaced, 1 manual removed, 2 manual kept"
    );
  });

  it("counts a push that only removes a repeated line", () => {
    const plan = assemblyPlan({
      items: [],
      methods: [
        method({
          status: "draft",
          parentItemId: "item-asm",
          writes: [],
          duplicates: [
            {
              readableId: "PAD-005",
              quantity: 1,
              lineId: "l-pad",
              inThisMethod: true,
              inSubAssemblies: []
            }
          ]
        })
      ]
    });
    plan.root = {
      ...plan.root,
      action: "reuse",
      itemId: "item-asm",
      released: { revision: "A" }
    };
    const pushing = assemblyReview(plan);
    expect(applyCount(pushing)).toBe(1);
    expect(applyCount(setDuplicateKept(pushing, "l-pad", true))).toBe(0);
  });
});

describe("patchPartStatuses", () => {
  const status = (over: Partial<PanelPartStatus> = {}): PanelPartStatus => ({
    partId: "p1",
    name: "Foot pad",
    partNumber: "PAD-005",
    revision: null,
    microversionId: "m1",
    state: "missing",
    item: null,
    lastSyncedAt: null,
    ...over
  });

  it("links a created part with the merged proposal's revision and name", () => {
    const review: PartReview = {
      ...partReview([partRow({ partId: "p1", action: "create" })]),
      edits: { p1: { name: "Pad" } }
    };
    expect(
      patchPartStatuses([status()], review, [
        {
          partId: "p1",
          action: "created",
          itemId: "item-1",
          readableId: "PAD-005"
        }
      ])
    ).toEqual([
      status({
        state: "linked",
        item: {
          id: "item-1",
          readableId: "PAD-005",
          revision: "0",
          name: "Pad"
        }
      })
    ]);
  });

  it("links an adopted part to the plan row's item with the Onshape name", () => {
    const review = partReview([
      partRow({
        partId: "p1",
        action: "adopt",
        itemId: "item-9",
        item: { readableId: "PAD-005", revision: "B", name: "Old name" },
        proposed: null
      })
    ]);
    expect(
      patchPartStatuses(
        [
          status({
            state: "matched",
            item: {
              id: "item-9",
              readableId: "PAD-005",
              revision: "B",
              name: "Old name"
            }
          })
        ],
        review,
        [{ partId: "p1", action: "adopted", itemId: "item-9" }]
      )
    ).toEqual([
      status({
        state: "linked",
        item: {
          id: "item-9",
          readableId: "PAD-005",
          revision: "B",
          name: "Foot pad"
        }
      })
    ]);
  });

  it("leaves unchanged, skipped, errored and unknown rows as they were", () => {
    const rows = [
      status({
        partId: "p1",
        state: "linked",
        item: {
          id: "i1",
          readableId: "PAD-005",
          revision: "0",
          name: "Foot pad"
        }
      }),
      status({ partId: "p2", partNumber: null }),
      status({ partId: "p3" }),
      status({ partId: "p4" })
    ];
    const review = partReview([
      partRow({ partId: "p1", action: "unchanged", itemId: "i1" }),
      partRow({
        partId: "p2",
        action: "skip-no-part-number",
        partNumber: null
      }),
      partRow({ partId: "p3", action: "create" })
    ]);
    expect(
      patchPartStatuses(rows, review, [
        { partId: "p1", action: "unchanged", itemId: "i1" },
        {
          partId: "p2",
          action: "skipped",
          message: "Set a part number in Onshape first"
        },
        { partId: "p3", action: "error", message: "boom" },
        { partId: "p4", action: "created", itemId: "i4" }
      ])
    ).toEqual(rows);
  });
});

describe("normalizeWarnings", () => {
  it("keeps strings and messages, drops the rest", () => {
    expect(
      normalizeWarnings([
        "ASM-001: BOM could not be read",
        { message: "x" },
        { partNumber: "y" },
        3,
        null
      ])
    ).toEqual(["ASM-001: BOM could not be read", "x"]);
    expect(normalizeWarnings(undefined)).toEqual([]);
  });
});

describe("replenishmentMismatches", () => {
  const current = (replenishmentSystem: "Buy" | "Make" | "Buy and Make") => ({
    replenishmentSystem,
    defaultMethodType:
      replenishmentSystem === "Buy"
        ? ("Pull from Inventory" as const)
        : ("Make to Order" as const),
    itemTrackingType: "Inventory" as const
  });
  const reusedRoot = (replenishmentSystem: "Buy" | "Make" | "Buy and Make") =>
    assemblyPlan({
      root: {
        partNumber: "ASM-001",
        name: "Base",
        description: null,
        revision: null,
        action: "reuse",
        itemId: "item-asm",
        proposed: null,
        current: current(replenishmentSystem)
      }
    });

  it("flags a Buy item the push writes a BOM into, until it is set to Make", () => {
    const plan = reusedRoot("Buy");
    expect(replenishmentMismatches(plan, {}, new Set())).toEqual([
      "ASM-001 is Buy in Carbon, so the BOM written to it isn't used until it's set to Make"
    ]);
    expect(
      replenishmentMismatches(
        plan,
        { "ASM-001": { replenishmentSystem: "Make" } },
        new Set()
      )
    ).toEqual([]);
    expect(
      replenishmentMismatches(reusedRoot("Buy and Make"), {}, new Set())
    ).toEqual([]);
  });

  it("reads the Replenishment an every-push mapping writes", () => {
    const plan = reusedRoot("Make");
    plan.root.target = current("Buy");
    expect(replenishmentMismatches(plan, {}, new Set())).toEqual([
      "ASM-001 is Buy in Carbon, so the BOM written to it isn't used until it's set to Make"
    ]);
  });

  it("flags a Make item Onshape shows as one unit, but not a new one proposed as Buy", () => {
    const plan = assemblyPlan({
      items: [
        {
          partNumber: "ASM-009",
          name: "Foot assembly",
          revision: null,
          action: "reuse",
          itemId: "item-foot",
          proposed: null,
          current: current("Make"),
          isAssembly: false,
          shownAsUnit: true
        },
        {
          partNumber: "ASM-010",
          name: "Caster assembly",
          revision: null,
          action: "create",
          itemId: null,
          proposed: proposed({
            readableId: "ASM-010",
            replenishmentSystem: "Buy",
            defaultMethodType: "Pull from Inventory"
          }),
          isAssembly: false,
          shownAsUnit: true
        }
      ]
    });
    expect(replenishmentMismatches(plan, {}, new Set())).toEqual([
      "ASM-009 is one unit in Onshape (Show Assembly only), so no BOM is written for it, but Carbon makes it"
    ]);
    expect(replenishmentMismatches(plan, {}, new Set(["ASM-009"]))).toEqual([]);
  });
});

describe("assembly file picks", () => {
  const model = (partNumber: string) => ({
    partNumber,
    kind: "partstudio" as const,
    documentId: "d",
    wvm: "w" as const,
    wvmId: "w1",
    elementId: "ps",
    partId: "JHD",
    configuration: null
  });
  const drawings = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      elementId: `drw-${index}`,
      name: `Drawing ${index}`
    }));
  const base = assemblyPlan();
  const plan = assemblyPlan({
    root: { ...base.root, assets: { model: null, drawings: drawings(1) } },
    items: [
      {
        ...base.items[0]!,
        assets: { model: model("PAD-005"), drawings: drawings(2) }
      },
      // No assets: standard content, released, or linked elsewhere.
      base.items[1]!
    ]
  });

  it("offers STEP models and drawings only on rows that have them", () => {
    expect(assetOffers(plan)).toEqual({
      model: ["PAD-005"],
      drawing: ["ASM-001", "PAD-005"]
    });
  });

  it("starts with nothing picked and sends empty lists", () => {
    const review = assemblyReview(plan);
    expect(assetCounts(review)).toEqual({ models: 0, drawings: 0, current: 0 });
    expect(applyRequestBody(review)).toMatchObject({
      modelRows: [],
      drawingRows: []
    });
  });

  it("picks All for a kind, ignoring rows that do not offer it", () => {
    const review = setAssetRows(
      assemblyReview(plan),
      "drawing",
      ["ASM-001", "PAD-005", "HDW-010"],
      true
    );
    expect(assetCounts(review)).toEqual({ models: 0, drawings: 3, current: 0 });
    expect(applyRequestBody(review)).toMatchObject({
      modelRows: [],
      drawingRows: ["ASM-001", "PAD-005"]
    });
  });

  it("clears with None after All", () => {
    const all = setAssetRows(assemblyReview(plan), "model", ["PAD-005"], true);
    const none = setAssetRows(all, "model", ["PAD-005"], false);
    expect(applyRequestBody(all)).toMatchObject({ modelRows: ["PAD-005"] });
    expect(applyRequestBody(none)).toMatchObject({ modelRows: [] });
  });

  it("sends no pick for an excluded row", () => {
    const review = {
      ...setAssetRows(assemblyReview(plan), "model", ["PAD-005"], true),
      excluded: new Set(["PAD-005"])
    };
    expect(applyRequestBody(review)).toMatchObject({ modelRows: [] });
    expect(assetCounts(review)).toEqual({ models: 0, drawings: 0, current: 0 });
  });

  it("counts a picked file the item already has as current, not as an export", () => {
    const marked = assemblyPlan({
      ...plan,
      items: [
        {
          ...plan.items[0]!,
          assets: {
            model: model("PAD-005"),
            modelCurrent: true,
            drawings: [
              { elementId: "drw-0", name: "Drawing 0", current: true },
              { elementId: "drw-1", name: "Drawing 1" }
            ]
          }
        }
      ]
    });
    const review = setAssetRows(
      setAssetRows(assemblyReview(marked), "model", ["PAD-005"], true),
      "drawing",
      ["PAD-005"],
      true
    );
    expect(assetCounts(review)).toEqual({ models: 0, drawings: 1, current: 2 });
  });
});
