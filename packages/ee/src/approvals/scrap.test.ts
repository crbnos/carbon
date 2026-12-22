// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  batchScrapApprovalToConfirm,
  batchScrapPostedDespiteError,
  failedScrapPostingSettlement,
  madeUnitValue,
  materialUnitCost,
  offeredScrapApprovers,
  operationScrapUnitValue,
  resolveScrapPartLines,
  type ScrapValuationMaterial,
  scrapApproverRefusal,
  scrapWriteFailure,
  stockScrapSettlement,
  sumBatchScrap
} from "./scrap";

describe("materialUnitCost", () => {
  it("uses the unit cost", () => {
    expect(materialUnitCost({ unitCost: 12.5, standardCost: 10 })).toBe(12.5);
  });

  it("falls back to the standard cost when the unit cost is 0 or missing", () => {
    // A new item reads 0 until something is received; scrap of it must still
    // meet the tiers.
    expect(materialUnitCost({ unitCost: 0, standardCost: 10 })).toBe(10);
    expect(materialUnitCost({ unitCost: null, standardCost: 10 })).toBe(10);
  });

  it("is 0 with no cost at all", () => {
    expect(materialUnitCost({ unitCost: null, standardCost: null })).toBe(0);
  });

  it("values a Standard item at its standard cost, as the posting does", () => {
    expect(
      materialUnitCost({
        costingMethod: "Standard",
        unitCost: 12.5,
        standardCost: 10
      })
    ).toBe(10);
  });
});

const material = (
  overrides: Partial<ScrapValuationMaterial>
): ScrapValuationMaterial => ({
  itemId: "steel",
  quantity: 1,
  jobMakeMethodId: "mm",
  jobOperationId: "op-20",
  itemType: "Material",
  estimatedQuantity: 1,
  madeByMethodId: null,
  ...overrides
});
const costs = new Map([
  ["steel", 10],
  ["bolt", 1],
  ["board", 100],
  ["kit-part", 50],
  ["housing", 500],
  ["motor", 5000],
  ["sub", 0]
]);

describe("operationScrapUnitValue", () => {
  const routing = [
    { id: "op-10", jobMakeMethodId: "mm", order: 1 },
    { id: "op-20", jobMakeMethodId: "mm", order: 2 },
    { id: "op-20b", jobMakeMethodId: "mm", order: 2 },
    { id: "op-30", jobMakeMethodId: "mm", order: 3 }
  ];
  const value = (materials: ScrapValuationMaterial[]) =>
    operationScrapUnitValue({
      operation: { id: "op-20", jobMakeMethodId: "mm", order: 2 },
      routing,
      materials,
      costs
    });

  it("counts this operation's backflush and every earlier operation", () => {
    expect(
      value([
        material({ itemId: "steel", quantity: 2, jobOperationId: "op-20" }),
        material({ itemId: "bolt", quantity: 4, jobOperationId: "op-10" })
      ])
    ).toBe(24);
  });

  it("leaves out later operations and siblings at the same step", () => {
    expect(
      value([
        material({ itemId: "board", jobOperationId: "op-30" }),
        material({ itemId: "board", jobOperationId: "op-20b" })
      ])
    ).toBe(0);
  });

  // The backflush skips a line planned at 0 and a tool.
  it("leaves out this operation's lines its backflush skips", () => {
    expect(
      value([
        material({ itemId: "board", estimatedQuantity: 0 }),
        material({ itemId: "board", itemType: "Tool" })
      ])
    ).toBe(0);
  });

  // The scrap journal writes off every earlier line whatever its type; the
  // value never counts less.
  it.each([
    ["an earlier operation", { jobOperationId: "op-10" }],
    ["no operation", { jobOperationId: null }],
    ["a subassembly", { jobMakeMethodId: "mm-sub" }]
  ])("counts a tool and a line planned at 0 listed at %s", (_, where) => {
    expect(
      value([
        material({ itemId: "sub", madeByMethodId: "mm-sub" }),
        material({ itemId: "board", estimatedQuantity: 0, ...where }),
        material({ itemId: "board", itemType: "Tool", ...where })
      ])
    ).toBe(200);
  });

  // The platform consumes a material with no operation at its make method's
  // first open operation.
  it("counts a material with no operation at every operation", () => {
    expect(value([material({ itemId: "motor", jobOperationId: null })])).toBe(
      5000
    );
  });

  it("counts a made subassembly at its own method's materials", () => {
    // $20 of the unit's own parts and one subassembly holding $500: 520, not
    // the subassembly item's cost of 0.
    expect(
      value([
        material({ itemId: "steel", quantity: 2 }),
        material({ itemId: "sub", madeByMethodId: "mm-sub" }),
        material({ itemId: "housing", jobMakeMethodId: "mm-sub" })
      ])
    ).toBe(520);
  });

  it("counts a subassembly's own subassemblies, once per unit each holds", () => {
    // Two subassemblies at op 10, each holding three inner ones of 2 boards:
    // 2 × 3 × 2 × 100.
    expect(
      value([
        material({
          itemId: "sub",
          quantity: 2,
          jobOperationId: "op-10",
          madeByMethodId: "mm-sub"
        }),
        material({
          itemId: "sub",
          quantity: 3,
          jobMakeMethodId: "mm-sub",
          madeByMethodId: "mm-inner"
        }),
        material({
          itemId: "board",
          quantity: 2,
          jobMakeMethodId: "mm-inner"
        })
      ])
    ).toBe(1200);
  });

  it("counts a kit's materials once per kit in the unit", () => {
    // Two kits per unit, each holding 3 kit parts at 50 and a serial motor.
    expect(
      value([
        material({ itemId: "sub", quantity: 2, madeByMethodId: "mm-kit" }),
        material({
          itemId: "kit-part",
          quantity: 3,
          jobMakeMethodId: "mm-kit"
        }),
        material({ itemId: "motor", jobMakeMethodId: "mm-kit" })
      ])
    ).toBe(10300);
  });

  it("ends at a make method that lists itself", () => {
    expect(
      value([
        material({ itemId: "sub", madeByMethodId: "mm-loop" }),
        material({
          itemId: "sub",
          jobMakeMethodId: "mm-loop",
          madeByMethodId: "mm-loop"
        }),
        material({ itemId: "bolt", jobMakeMethodId: "mm-loop" })
      ])
    ).toBe(1);
  });

  it("leaves out another make method's materials", () => {
    expect(
      value([material({ itemId: "board", jobMakeMethodId: "mm-other" })])
    ).toBe(0);
  });
});

describe("madeUnitValue", () => {
  // A subassembly scrapped as a component holds what its method put in it; its
  // item cost is often 0, as a part made only to order is never received.
  it("values a unit at every line of its method, its own subassemblies included", () => {
    expect(
      madeUnitValue({
        jobMakeMethodId: "mm-sub",
        materials: [
          material({ itemId: "motor", jobMakeMethodId: "mm-sub" }),
          material({
            itemId: "housing",
            jobMakeMethodId: "mm-sub",
            jobOperationId: null
          }),
          material({
            itemId: "sub",
            quantity: 2,
            jobMakeMethodId: "mm-sub",
            madeByMethodId: "mm-inner"
          }),
          material({
            itemId: "board",
            jobMakeMethodId: "mm-inner",
            itemType: "Tool"
          }),
          material({ itemId: "steel" })
        ],
        costs
      })
      // 5000 motor + 500 housing + 2 inner subassemblies × 100.
    ).toBe(5700);
  });
});

describe("sumBatchScrap", () => {
  const values = new Map([
    ["op-1", { jobId: "job-1", itemId: "item-a", unitValue: 4 }],
    ["op-2", { jobId: "job-1", itemId: "item-a", unitValue: 6 }],
    ["op-3", { jobId: "job-2", itemId: "item-b", unitValue: 10 }]
  ]);

  it("sums quantity and value over the members that scrapped", () => {
    const total = sumBatchScrap(
      [
        { jobOperationId: "op-1", scrapQuantity: 2 },
        { jobOperationId: "op-2", scrapQuantity: 1 },
        { jobOperationId: "op-3", scrapQuantity: 0 }
      ],
      values
    );
    expect(total).toEqual({
      jobId: "job-1",
      itemId: "item-a",
      quantity: 3,
      value: 14
    });
  });

  it("names no job or item when the members differ", () => {
    const total = sumBatchScrap(
      [
        { jobOperationId: "op-1", scrapQuantity: 1 },
        { jobOperationId: "op-3", scrapQuantity: 1 }
      ],
      values
    );
    expect(total.jobId).toBeNull();
    expect(total.itemId).toBeNull();
    expect(total.value).toBe(14);
  });
});

describe("offeredScrapApprovers", () => {
  const offered = (activeIds: string[], withPin: string[]) =>
    offeredScrapApprovers({
      activeIds,
      withPin: new Set(withPin),
      recordedBy: "operator"
    });

  it("offers the active approvers with a PIN, never the recorder", () => {
    expect(
      offered(["operator", "lead", "manager"], ["operator", "lead"])
    ).toEqual({ approverIds: ["lead"], noApproverReason: null });
  });

  // The dialog says why no one can sign, so the operator asks the right
  // person: an admin for another approver, or for a PIN.
  it.each([
    [
      "the recorder is the only approver",
      ["operator"],
      ["operator"],
      "only-recorder"
    ],
    ["no approver is active", [], [], "no-active-approver"],
    [
      "no other approver has a PIN",
      ["operator", "lead"],
      ["operator"],
      "no-pin"
    ]
  ] as const)(
    "says why no one is offered when %s",
    (_, activeIds, withPin, noApproverReason) => {
      expect(offered([...activeIds], [...withPin])).toEqual({
        approverIds: [],
        noApproverReason
      });
    }
  );
});

describe("scrapApproverRefusal", () => {
  it("refuses the person who recorded the scrap at the tablet", () => {
    const verdict = scrapApproverRefusal({
      approverId: "operator",
      recordedBy: "operator",
      canApprove: true,
      allowSelf: false
    });
    expect(verdict.error?.code).toBe("self");
  });

  it("lets an approver record their own scrap where allowed", () => {
    // The ERP: an approver typing scrap in at a desk signs on their own
    // authority.
    const verdict = scrapApproverRefusal({
      approverId: "supervisor",
      recordedBy: "supervisor",
      canApprove: true,
      allowSelf: true
    });
    expect(verdict.error).toBeNull();
  });

  it("refuses a person without authority at this tier", () => {
    const verdict = scrapApproverRefusal({
      approverId: "lead",
      recordedBy: "operator",
      canApprove: false,
      allowSelf: false
    });
    expect(verdict.error?.code).toBe("forbidden");
  });
});

describe("failedScrapPostingSettlement", () => {
  it.each([
    [{ refused: true, committed: false }, "discard"],
    [{ refused: false, committed: false }, "keep"],
    [{ refused: true, committed: true }, "mark posted"],
    [{ refused: false, committed: true }, "mark posted"],
    // A refusal whose posting may have committed keeps its record.
    [{ refused: true, committed: "unknown" }, "keep"]
  ] as const)("settles %o as %s", (args, expected) => {
    expect(failedScrapPostingSettlement(args)).toBe(expected);
  });
});

describe("scrapWriteFailure", () => {
  it.each([
    [{ status: 409, code: "23505" }, "refused"],
    [{ status: 422 }, "refused"],
    [{ code: "P0001" }, "refused"]
  ] as const)("knows %o did not write", (error, expected) => {
    expect(scrapWriteFailure(error)).toBe(expected);
  });

  it.each([
    [{ status: 0, code: "" }, "unknown"],
    [{ status: 500 }, "unknown"],
    [{ status: 504 }, "unknown"],
    [{ code: "08006" }, "unknown"],
    [{ code: "57P01" }, "unknown"],
    [{ code: "ECONNRESET" }, "unknown"],
    [new Error("Connection terminated unexpectedly"), "unknown"],
    [null, "unknown"]
  ] as const)("cannot tell whether %o wrote", (error, expected) => {
    expect(scrapWriteFailure(error)).toBe(expected);
  });
});

describe("batchScrapApprovalToConfirm", () => {
  const approval = (id: string, quantity: number, posted = false) => ({
    id,
    quantity,
    posted
  });

  // Phase 1 recorded the scrap but its approval stayed unconfirmed.
  it("names the one unconfirmed approval of the quantity to mark posted", () => {
    expect(
      batchScrapApprovalToConfirm([approval("a", 2), approval("b", 3)], 2)
    ).toBe("a");
  });

  // Nothing to confirm, or no way to tell which approval of the quantity
  // phase 1 used.
  it.each([
    ["no approval has the scrap's quantity", [approval("a", 3)]],
    ["the approval is already posted", [approval("a", 2, true)]],
    [
      "a posted approval has the same quantity",
      [approval("a", 2), approval("b", 2, true)]
    ],
    [
      "two unconfirmed approvals have the same quantity",
      [approval("a", 2), approval("b", 2)]
    ]
  ])("marks nothing when %s", (_, approvals) => {
    expect(batchScrapApprovalToConfirm(approvals, 2)).toBeNull();
  });
});

describe("batchScrapPostedDespiteError", () => {
  it.each([
    ["Active", "Completing", true],
    ["Active", "Completed", true],
    ["Active", "Active", false]
  ] as const)(
    "reads %s then %s as %s",
    (statusBefore, statusAfter, expected) => {
      expect(batchScrapPostedDespiteError({ statusBefore, statusAfter })).toBe(
        expected
      );
    }
  );

  // A batch past phase 1 before the attempt resumes with phase 1's scrap, so
  // its status cannot confirm this attempt's approval.
  it.each(["Completing", "Completed"])(
    "cannot tell from a batch already %s before the attempt",
    (statusBefore) => {
      expect(
        batchScrapPostedDespiteError({
          statusBefore,
          statusAfter: "Completed"
        })
      ).toBe("unknown");
    }
  );
});

describe("stockScrapSettlement", () => {
  it("posts the items written off and refuses the rest", () => {
    expect(
      stockScrapSettlement(
        [
          { scrapRequestId: "scr-a", itemId: "item-a" },
          { scrapRequestId: "scr-b", itemId: "item-b" },
          { scrapRequestId: "scr-c", itemId: null }
        ],
        ["item-a"]
      )
    ).toEqual({ written: ["scr-a"], refused: ["scr-b", "scr-c"] });
  });
});

describe("resolveScrapPartLines", () => {
  const materials = [
    {
      id: "mat-bolt",
      parts: [{ itemId: "bolt" }],
      tracked: []
    },
    {
      id: "mat-kit",
      parts: [{ itemId: "washer" }, { itemId: "nut" }],
      tracked: [{ trackedEntityId: "sn-1", itemId: "sensor" }]
    }
  ];

  it("names each line's item: the part's own, or the serial's", () => {
    expect(
      resolveScrapPartLines(materials, [
        { materialId: "mat-bolt", itemId: "bolt", quantity: 3 },
        { materialId: "mat-kit", itemId: "nut", quantity: 2 },
        { materialId: "mat-kit", trackedEntityId: "sn-1", quantity: 1 }
      ])
    ).toEqual([
      {
        materialId: "mat-bolt",
        itemId: "bolt",
        trackedEntityId: null,
        quantity: 3
      },
      {
        materialId: "mat-kit",
        itemId: "nut",
        trackedEntityId: null,
        quantity: 2
      },
      {
        materialId: "mat-kit",
        itemId: "sensor",
        trackedEntityId: "sn-1",
        quantity: 1
      }
    ]);
  });

  it("refuses a part its material does not list, so no line goes unvalued", () => {
    expect(() =>
      resolveScrapPartLines(materials, [
        { materialId: "mat-bolt", itemId: "nut", quantity: 1 }
      ])
    ).toThrow("This part cannot be scrapped at this operation");
    expect(() =>
      resolveScrapPartLines(materials, [
        { materialId: "mat-other", itemId: "bolt", quantity: 1 }
      ])
    ).toThrow("This part cannot be scrapped at this operation");
  });

  it("refuses a serial or batch not used on its material", () => {
    expect(() =>
      resolveScrapPartLines(materials, [
        { materialId: "mat-bolt", trackedEntityId: "sn-1", quantity: 1 }
      ])
    ).toThrow("This serial or batch was not used at this operation");
  });
});
