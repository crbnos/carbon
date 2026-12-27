// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import {
  kitPartsOfStep,
  NO_UNIT_RECORDS,
  pressTimer,
  withRecord
} from "./ShopFloorPreview.assembly.sample";
import { addKitUse, buildModel, deleteRows, setFields } from "./state/model";

const start = parseAbsolute("2026-01-01T08:00:00Z", "UTC");

describe("pressTimer", () => {
  it("starts an idle timer of the pressed type", () => {
    expect(pressTimer([], "Setup", start)).toEqual([
      { id: "sample-0", type: "Setup", startTime: start.toAbsoluteString() }
    ]);
  });

  it("pauses the running type and stores its seconds", () => {
    const running = pressTimer([], "Labor", start);
    expect(pressTimer(running, "Labor", start.add({ seconds: 5 }))).toEqual([
      {
        id: "sample-0",
        type: "Labor",
        startTime: start.toAbsoluteString(),
        endTime: start.add({ seconds: 5 }).toAbsoluteString(),
        duration: 5
      }
    ]);
  });

  it("starting another type ends the running one first", () => {
    const running = pressTimer([], "Labor", start);
    const next = pressTimer(running, "Machine", start.add({ seconds: 3 }));
    expect(next.map((event) => [event.type, event.duration])).toEqual([
      ["Labor", 3],
      ["Machine", undefined]
    ]);
    expect(next.filter((event) => !event.endTime)).toHaveLength(1);
  });
});

describe("withRecord", () => {
  it("keeps each unit's records apart", () => {
    const one = withRecord(NO_UNIT_RECORDS, 0, "step", { createdBy: "me" });
    const two = withRecord(one, 1, "step", { createdBy: "me" });
    const cleared = withRecord(two, 0, "step", null);
    expect(cleared.get(0)?.has("step")).toBe(false);
    expect(cleared.get(1)?.has("step")).toBe(true);
    expect(one.get(1)).toBeUndefined();
  });
});

describe("kitPartsOfStep", () => {
  const row = (id: string, values: Record<string, unknown>) => ({
    id,
    lineageId: `L-${id}`,
    ...values
  });
  // A kit issued at operation 1, with one of its parts placed at a step of operation 2.
  const head: MethodDocument = {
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
      operation: [
        row("op10", { order: 1, description: "Kit", makeMethodId: "mm" }),
        row("op20", { order: 2, description: "Join", makeMethodId: "mm" })
      ],
      step: [
        row("s20", { operationId: "op20", sortOrder: 1, name: "Fasten" }),
        row("s21", { operationId: "op20", sortOrder: 2, name: "Torque" })
      ],
      slide: [],
      parameter: [],
      tool: [],
      material: [
        row("kit", {
          makeMethodId: "mm",
          methodOperationId: "op10",
          itemId: "KIT-1",
          quantity: 1,
          kit: true,
          order: 1
        })
      ]
    },
    toolSteps: [],
    materialSteps: [],
    materialUses: [
      {
        id: "u20",
        kitMaterialId: "kit",
        itemId: "BOLT",
        stepId: "s20",
        quantity: 4
      }
    ],
    kitContents: new Map([["kit", new Map([["BOLT", 8]])]]),
    corrections: [],
    rework: [],
    childMethods: {},
    labels: {
      items: {},
      processes: {},
      workCenters: {},
      procedures: {},
      supplierProcesses: {},
      storageUnits: {}
    }
  };
  const KIT = "material:L-kit";
  const FASTEN = "step:L-s20";
  const TORQUE = "step:L-s21";

  it("lists a step's kit parts with the kit and the operation that issues it", () => {
    expect(kitPartsOfStep(buildModel(head), FASTEN)).toEqual([
      {
        key: `${KIT}:BOLT`,
        itemId: "BOLT",
        quantity: 4,
        kitItemId: "KIT-1",
        kitOperationOrder: 1
      }
    ]);
  });

  it("shows a kit part placed in the editor before it is saved", () => {
    const model = buildModel(head);
    expect(kitPartsOfStep(model, TORQUE)).toEqual([]);
    addKitUse(model, TORQUE, { kit: KIT, itemId: "BOLT", quantity: 2 });
    expect(kitPartsOfStep(model, TORQUE).map((p) => p.quantity)).toEqual([2]);
  });

  it("names no operation when the kit's operation runs with another", () => {
    const model = buildModel(head);
    setFields(model, "operation:L-op20", { operationOrder: "With Previous" });
    expect(kitPartsOfStep(model, FASTEN)[0]?.kitOperationOrder).toBeNull();
  });

  it("drops the parts of a kit line that is deleted", () => {
    const model = buildModel(head);
    deleteRows(model, [KIT]);
    expect(kitPartsOfStep(model, FASTEN)).toEqual([]);
  });
});
