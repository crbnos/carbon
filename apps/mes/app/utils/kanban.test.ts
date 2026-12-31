// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  completeScanConfirmation,
  completeScanQuantity,
  isKanbanCompleteScan,
  isScanWriterPath,
  kanbanCompleteTarget,
  kanbanScanPath,
  scannedKanbanId,
  soleUnitId
} from "./kanban";

const kanban = { id: "kbn_8f3k2m1q", completedBarcodeOverride: null };

describe("kanbanScanPath", () => {
  it.each([
    ["https://app.carbon.ms/api/kanban/kb1", "/api/kanban/kb1"],
    ["http://other-host.example/api/kanban/start/kb1", "/api/kanban/start/kb1"],
    [
      "https://www.example.com/api/kanban/link/kb1?x=1",
      "/api/kanban/link/kb1?x=1"
    ]
  ])("reads the path of a label printed from any origin: %s", (input, path) => {
    expect(kanbanScanPath(input)).toBe(path);
  });

  it.each([
    "https://app.carbon.ms/api/kanban/complete/kb1",
    "https://app.carbon.ms/x/traveler/te1",
    "https://app.carbon.ms/api/kanban/start/kb1/extra",
    "kb1"
  ])("is not a create, start or link label: %s", (input) => {
    expect(kanbanScanPath(input)).toBeNull();
  });
});

describe("isKanbanCompleteScan", () => {
  it("refuses another kanban's label", () => {
    expect(
      isKanbanCompleteScan(
        "https://erp.carbon.ms/api/kanban/complete/kbn_other01",
        kanban
      )
    ).toBe(false);
  });

  it("accepts the override and, beside it, the printed label", () => {
    const withOverride = {
      ...kanban,
      completedBarcodeOverride: "KB 0042/DONE#1"
    };
    expect(isKanbanCompleteScan("KB 0042/DONE#1", withOverride)).toBe(true);
    expect(
      isKanbanCompleteScan(
        "https://erp.carbon.ms/api/kanban/complete/kbn_8f3k2m1q",
        withOverride
      )
    ).toBe(true);
  });

  it("refuses text that is not a URL", () => {
    expect(isKanbanCompleteScan("kbn_8f3k2m1q", kanban)).toBe(false);
  });
});

describe("kanbanCompleteTarget", () => {
  const serial = { requiresSerialTracking: true };

  it("completes the unit on screen when it is still open here", () => {
    expect(
      kanbanCompleteTarget({
        ...serial,
        isFirstOperation: false,
        selectedEntityId: "te_2",
        selectedIsIncomplete: true
      })
    ).toEqual({ action: "complete", trackedEntityId: "te_2" });
  });

  it("asks for a unit at a later operation when none is held", () => {
    expect(
      kanbanCompleteTarget({
        ...serial,
        isFirstOperation: false,
        selectedEntityId: null,
        selectedIsIncomplete: false
      })
    ).toEqual({ action: "select" });
    // The unit on screen is already done here: never complete it twice.
    expect(
      kanbanCompleteTarget({
        ...serial,
        isFirstOperation: false,
        selectedEntityId: "te_1",
        selectedIsIncomplete: false
      })
    ).toEqual({ action: "select" });
  });

  it("lets the first operation take the next unit in order", () => {
    expect(
      kanbanCompleteTarget({
        ...serial,
        isFirstOperation: true,
        selectedEntityId: "te_1",
        selectedIsIncomplete: false
      })
    ).toEqual({ action: "complete" });
  });

  it("completes the job's only unit at a later operation without asking", () => {
    expect(
      kanbanCompleteTarget({
        ...serial,
        isFirstOperation: false,
        selectedEntityId: null,
        selectedIsIncomplete: false,
        soleUnitId: "te_only"
      })
    ).toEqual({ action: "complete", trackedEntityId: "te_only" });
  });

  it("names no unit for a batch or untracked part", () => {
    expect(
      kanbanCompleteTarget({
        requiresSerialTracking: false,
        isFirstOperation: false,
        selectedEntityId: "lot_1",
        selectedIsIncomplete: true
      })
    ).toEqual({ action: "complete" });
  });
});

describe("soleUnitId", () => {
  it("names the unit of a one-unit job", () => {
    expect(soleUnitId([{ id: "te_1" }], 1)).toBe("te_1");
    // No count to compare: one entity is the whole job.
    expect(soleUnitId([{ id: "te_1" }], null)).toBe("te_1");
  });

  it("names the one unit a correction or rework operation works", () => {
    expect(
      soleUnitId(
        [
          { id: "te_1", inOperationScope: false },
          { id: "te_2", inOperationScope: true },
          { id: "te_3", inOperationScope: false }
        ],
        1
      )
    ).toBe("te_2");
  });

  it("names none when the job makes several units", () => {
    expect(soleUnitId([{ id: "te_1" }, { id: "te_2" }], 2)).toBeNull();
    // The entity list can run short of the units: a count of 3 is not one unit.
    expect(soleUnitId([{ id: "te_1" }], 3)).toBeNull();
  });

  it("names none when the job has no unit yet", () => {
    expect(soleUnitId([], 1)).toBeNull();
  });
});

describe("isScanWriterPath", () => {
  it.each([
    ["/x/start/op1", true],
    ["/x/end/op1", true],
    ["/x/end/op1/", true],
    ["/x/start", false],
    ["/x/start/op1/extra", false],
    ["/x/auto-start/op1", false],
    ["/x/operation/op1", false]
  ])("%s is a start or end link that writes on GET: %s", (pathname, is) => {
    expect(isScanWriterPath(pathname)).toBe(is);
  });
});

describe("completeScanQuantity", () => {
  // An operation making 5, nothing done, the process completing one per scan.
  const operation = (overrides = {}) => ({
    completeAll: false,
    operationQuantity: 5,
    targetQuantity: 5,
    quantityReworked: 0,
    completed: 0,
    ...overrides
  });

  it("records one per scan when the process does not complete all", () => {
    expect(completeScanQuantity(operation({ completed: 1 }))).toEqual({
      quantity: 1,
      finishes: false
    });
  });

  it("finishes the operation with the scan that reaches its target", () => {
    expect(completeScanQuantity(operation({ completed: 4 }))).toEqual({
      quantity: 1,
      finishes: true
    });
  });

  it("records everything left and finishes when the process completes all", () => {
    expect(
      completeScanQuantity(operation({ completeAll: true, completed: 1 }))
    ).toEqual({ quantity: 4, finishes: true });
  });

  // 5 to make, 1 done, 1 sent to rework: 3 are left, and the 4 good ones
  // stay short of the target of 5.
  it("leaves reworked quantity out of what is left", () => {
    expect(
      completeScanQuantity(
        operation({ completeAll: true, completed: 1, quantityReworked: 1 })
      )
    ).toEqual({ quantity: 3, finishes: false });
  });

  it("records nothing and finishes when nothing is left", () => {
    expect(
      completeScanQuantity(operation({ completeAll: true, completed: 5 }))
    ).toEqual({ quantity: 0, finishes: true });
  });

  it("counts the operation quantity as the target when it has none", () => {
    expect(
      completeScanQuantity(operation({ targetQuantity: null, completed: 4 }))
    ).toEqual({ quantity: 1, finishes: true });
  });
});

describe("completeScanConfirmation", () => {
  const lastOfFive = { quantity: 1, finishes: true };

  it("says what an untracked or batch part's scan records", () => {
    expect(
      completeScanConfirmation({ quantity: 4, finishes: true }, { kind: "lot" })
    ).toEqual({ quantity: 4, finishes: true });
  });

  // The last open unit at a later operation, or at a first operation whose
  // units all exist: the write completes it and finishes the operation.
  it("says a serial scan of the last unit records one and finishes", () => {
    expect(
      completeScanConfirmation(lastOfFive, {
        kind: "serial",
        movesToNextUnit: false
      })
    ).toEqual({ quantity: 1, finishes: true });
  });

  // Complete all on scan still posts one serial unit, then finishes the
  // operation with the rest open.
  it("says a serial scan with complete all records one and finishes", () => {
    expect(
      completeScanConfirmation(
        { quantity: 4, finishes: true },
        { kind: "serial", movesToNextUnit: false }
      )
    ).toEqual({ quantity: 1, finishes: true });
  });

  // At the first operation, a completion that makes the next unit opens it
  // instead of finishing.
  it("says nothing of finishing when the scan moves on to the next unit", () => {
    expect(
      completeScanConfirmation(lastOfFive, {
        kind: "serial",
        movesToNextUnit: true
      })
    ).toEqual({ quantity: 1, finishes: false });
  });

  // The write then names no unit, and records nothing.
  it("says nothing when the scan cannot name a unit", () => {
    expect(
      completeScanConfirmation(lastOfFive, { kind: "refused" })
    ).toBeNull();
  });

  // The write then names no unit, records nothing, and finishes.
  it("says a scan with nothing left finishes the operation", () => {
    expect(
      completeScanConfirmation(
        { quantity: 0, finishes: true },
        { kind: "refused" }
      )
    ).toEqual({ quantity: 0, finishes: true });
  });
});

describe("scannedKanbanId", () => {
  it.each([
    ["KB000012", "KB000012"],
    ["LINE-2/KB 7", "LINE-2/KB 7"],
    [null, null],
    ["", null],
    ["A".repeat(41), null],
    ["KB1<script>", null]
  ])("shows %s as %s", (passed, shown) => {
    const url = new URL("https://mes.example.com/x/start/op1?confirm=1");
    if (passed !== null) url.searchParams.set("kanban", passed);
    expect(scannedKanbanId(url)).toBe(shown);
  });
});
