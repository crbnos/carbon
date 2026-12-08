// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildProductionRecord,
  canonicalJson,
  PRODUCTION_RECORD_CSV_COLUMNS,
  type ProductionRecordData,
  productionRecordCsvRows,
  productionRecordSections
} from "./production-record";
import {
  hashProductionRecord,
  hashProductionRecordFacts
} from "./production-record-reads";

const UTC = { timeZone: "UTC" };

function fixture(): ProductionRecordData {
  return {
    company: {
      name: "Demo Works",
      addressLine1: "1 Main St",
      addressLine2: null,
      city: "Springfield",
      stateProvince: "OR",
      postalCode: "97000",
      countryCode: "US",
      taxId: "TAX-1",
      vatNumber: null
    },
    job: {
      id: "job_1",
      jobId: "J000001",
      status: "Completed",
      quantity: "10",
      quantityComplete: 9,
      unitOfMeasureCode: "EA",
      releasedDate: "2026-02-27T08:00:00.000Z",
      completedDate: "2026-03-03T12:00:00.000Z",
      itemId: "item_fg",
      itemReadableId: "FG-100",
      itemName: "Widget",
      locationId: "loc_main",
      locationName: "Main",
      customFieldValues: { cf_shift: "  Night run ", cf_super: "user_1" }
    },
    customFields: [
      field({ name: "Shift note", sortOrder: 2, value: "  Night run " }),
      field({ name: "Inspected", sortOrder: 1, value: "on", isBoolean: true }),
      field({
        name: "Due back",
        sortOrder: 1,
        value: "2026-03-05T00:00:00.000Z",
        isDate: true
      }),
      field({ name: "Blank", sortOrder: 0, value: "  " }),
      field({ name: "Batch size", sortOrder: 3, value: 12.5 }),
      field({
        name: "Supervisor",
        sortOrder: 4,
        value: "user_1",
        recordName: "Dana Lee"
      })
    ],
    makeMethods: [
      {
        id: "mm_root",
        parentMaterialId: null,
        createdAt: "2026-02-01T00:00:00.000Z",
        itemId: "item_fg",
        itemReadableId: "FG-100",
        itemName: "Widget",
        itemUnit: "PCS"
      },
      {
        id: "mm_sub",
        parentMaterialId: "mat_sub",
        createdAt: "2026-02-01T00:00:01.000Z",
        itemId: "item_sub",
        itemReadableId: "SUB-200",
        itemName: " Frame ",
        itemUnit: "SET"
      }
    ],
    operations: [
      // The sub-assembly operation has the lowest order but runs after the root's.
      {
        id: "op_sub",
        jobMakeMethodId: "mm_sub",
        order: 0,
        description: "Weld sub",
        processId: null,
        processName: null
      },
      {
        id: "op_cut",
        jobMakeMethodId: "mm_root",
        order: 1,
        description: " Cut ",
        processId: "proc_saw",
        processName: "Sawing"
      },
      {
        id: "op_assemble",
        jobMakeMethodId: "mm_root",
        order: "2",
        description: null,
        processId: "proc_asm",
        processName: "Assembly"
      }
    ],
    events: [
      {
        id: "ev_1",
        jobOperationId: "op_cut",
        startTime: "2026-03-01T23:30:00.000Z",
        endTime: null,
        employeeId: "zoe_id",
        employeeName: "Zoe",
        workCenterId: "wc_saw_1",
        workCenterName: "Saw 1"
      },
      {
        id: "ev_2",
        jobOperationId: "op_cut",
        startTime: "2026-03-02T08:00:00.000Z",
        endTime: null,
        employeeId: "adam_id",
        employeeName: "Adam",
        workCenterId: "wc_saw_1",
        workCenterName: "Saw 1"
      },
      {
        id: "ev_3",
        jobOperationId: "op_assemble",
        startTime: "2026-03-02T10:00:00.000Z",
        endTime: null,
        employeeId: "adam_id",
        employeeName: "Adam",
        workCenterId: null,
        workCenterName: null
      },
      {
        id: "ev_4",
        jobOperationId: "op_sub",
        startTime: "2026-03-02T12:00:00.000Z",
        endTime: null,
        employeeId: "zoe_id",
        employeeName: "Zoe",
        workCenterId: "wc_welder",
        workCenterName: "Welder"
      }
    ],
    materials: [
      {
        id: "mat_a",
        jobOperationId: "op_cut",
        itemId: "item_a",
        description: "Steel bar",
        unitOfMeasureCode: null
      },
      {
        id: "mat_b",
        jobOperationId: "op_assemble",
        itemId: "item_b",
        description: null,
        unitOfMeasureCode: null
      },
      {
        id: "mat_c",
        jobOperationId: "op_sub",
        itemId: "item_c",
        description: "Grease",
        unitOfMeasureCode: null
      },
      {
        id: "mat_sub",
        jobOperationId: "op_assemble",
        itemId: "item_sub",
        description: "Sub",
        unitOfMeasureCode: null
      }
    ],
    consumed: [
      {
        jobMaterialId: "mat_a",
        trackedEntityId: "te_a",
        quantity: "3",
        batch: "LOT-A",
        itemReadableId: "RM-A",
        itemName: "Steel",
        itemUnit: "KG",
        receiptId: "rcpt_1",
        receiptReadableId: "RE001",
        receiptSourceDocument: "Purchase Order",
        receiptSourceDocumentId: "po_1",
        receiptSourceDocumentReadableId: "PO001"
      },
      {
        jobMaterialId: "mat_b",
        trackedEntityId: "te_b",
        quantity: 2.5,
        batch: "LOT-B",
        itemReadableId: "RM-B",
        itemName: "Bolt kit",
        itemUnit: "EA",
        receiptId: "rcpt_2",
        receiptReadableId: "RE002",
        receiptSourceDocument: "Purchase Order",
        receiptSourceDocumentId: "po_2",
        receiptSourceDocumentReadableId: "PO002"
      }
    ],
    mergedReceipts: [],
    returned: [
      { jobMaterialId: "mat_a", trackedEntityId: "te_a", quantity: 1 },
      // A give-back with no matching consume is ignored.
      { jobMaterialId: "mat_b", trackedEntityId: "te_other", quantity: "5" }
    ],
    untrackedConsumption: [
      {
        jobOperationId: "op_sub",
        jobMaterialId: null,
        itemId: "item_c",
        quantity: "0.75",
        itemReadableId: "RM-C",
        itemName: "Grease",
        description: "Grease",
        unit: "L"
      }
    ],
    operationScrap: [
      {
        id: "pq_1",
        jobOperationId: "op_assemble",
        quantity: 1,
        scrapReasonId: "sr_damaged",
        reason: "Damaged",
        createdAt: "2026-03-02T15:00:00.000Z"
      },
      {
        id: "pq_2",
        jobOperationId: "op_cut",
        quantity: "0",
        scrapReasonId: null,
        reason: null,
        createdAt: "2026-03-02T15:00:00.000Z"
      }
    ],
    materialScrap: [],
    outputs: [
      {
        trackedEntityId: "te_fg",
        batch: "FG-LOT-1",
        storageUnitId: "su_1",
        storageUnitName: "FG-01",
        quantity: "9"
      },
      {
        trackedEntityId: null,
        batch: null,
        storageUnitId: "su_2",
        storageUnitName: "FG-02",
        quantity: 0
      }
    ]
  };
}

function field(
  row: Pick<
    ProductionRecordData["customFields"][number],
    "name" | "sortOrder" | "value"
  > &
    Partial<ProductionRecordData["customFields"][number]>
): ProductionRecordData["customFields"][number] {
  return { isBoolean: false, isDate: false, recordName: null, ...row };
}

function event(
  row: Pick<
    ProductionRecordData["events"][number],
    "jobOperationId" | "startTime" | "employeeName" | "workCenterName"
  >
): ProductionRecordData["events"][number] {
  return {
    id: `ev_${row.startTime}`,
    endTime: null,
    employeeId: null,
    workCenterId: null,
    ...row
  };
}

function output(
  row: Partial<ProductionRecordData["outputs"][number]>
): ProductionRecordData["outputs"][number] {
  return {
    trackedEntityId: null,
    batch: null,
    storageUnitId: "su_2",
    storageUnitName: "FG-02",
    quantity: 0,
    ...row
  };
}

function reversed(data: ProductionRecordData): ProductionRecordData {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      Array.isArray(value) ? [...value].reverse() : value
    ])
  ) as ProductionRecordData;
}

describe("buildProductionRecord", () => {
  it("1. nets the give-back and lists one row per material", () => {
    const record = buildProductionRecord(fixture(), UTC);
    expect(record.materials).toEqual([
      {
        step: "1. Cut",
        item: "RM-A",
        description: "Steel bar",
        batch: "LOT-A",
        unit: "KG",
        quantity: 2
      },
      {
        step: "2. Assembly",
        item: "RM-B",
        description: "Bolt kit",
        batch: "LOT-B",
        unit: "EA",
        quantity: 2.5
      },
      {
        step: "3. Weld sub",
        item: "RM-C",
        description: "Grease",
        batch: null,
        unit: "L",
        quantity: 0.75
      }
    ]);
  });

  it("2. lists the receipts of tracked lots only", () => {
    const record = buildProductionRecord(fixture(), UTC);
    expect(record.purchases).toEqual([
      {
        item: "RM-A",
        description: "Steel",
        batch: "LOT-A",
        receipt: "RE001",
        purchaseOrder: "PO001"
      },
      {
        item: "RM-B",
        description: "Bolt kit",
        batch: "LOT-B",
        receipt: "RE002",
        purchaseOrder: "PO002"
      }
    ]);
    expect(record.purchases.some((p) => p.item === "RM-C")).toBe(false);
  });

  it("2b. lists the receipts of the lots merged into a lot that has none", () => {
    const data = fixture();
    Object.assign(data.consumed[0]!, {
      receiptId: null,
      receiptReadableId: null,
      receiptSourceDocument: null,
      receiptSourceDocumentId: null,
      receiptSourceDocumentReadableId: null
    });
    const fromPurchase = (receipt: string, purchaseOrder: string) => ({
      trackedEntityId: "te_a",
      receiptId: `rcpt_${receipt}`,
      receiptReadableId: receipt,
      receiptSourceDocument: "Purchase Order",
      receiptSourceDocumentId: `po_${purchaseOrder}`,
      receiptSourceDocumentReadableId: purchaseOrder
    });
    data.mergedReceipts = [
      fromPurchase("RE007", "PO007"),
      fromPurchase("RE008", "PO008")
    ];
    const record = buildProductionRecord(data, UTC);
    expect(record.purchases.filter((p) => p.batch === "LOT-A")).toEqual([
      {
        item: "RM-A",
        description: "Steel",
        batch: "LOT-A",
        receipt: "RE007",
        purchaseOrder: "PO007"
      },
      {
        item: "RM-A",
        description: "Steel",
        batch: "LOT-A",
        receipt: "RE008",
        purchaseOrder: "PO008"
      }
    ]);
    const withoutParents = hashProductionRecordFacts({
      ...data,
      mergedReceipts: []
    });
    expect(hashProductionRecordFacts(data)).not.toBe(withoutParents);
  });

  it("3. leaves the purchase order out when the receipt is not from one", () => {
    const data = fixture();
    data.consumed[1]!.receiptSourceDocument = "Inbound Transfer";
    const record = buildProductionRecord(data, UTC);
    expect(
      record.purchases.find((p) => p.receipt === "RE002")?.purchaseOrder
    ).toBeNull();
  });

  it("4. orders the steps root first and fills people and equipment", () => {
    const record = buildProductionRecord(fixture(), UTC);
    expect(record.steps.map((s) => s.step)).toEqual([
      "1. Cut",
      "2. Assembly",
      "3. Weld sub"
    ]);
    expect(record.steps[0]).toMatchObject({
      people: ["Adam", "Zoe"],
      equipment: ["Saw 1"],
      materials: ["RM-A (LOT-A)"]
    });
    expect(record.steps[2]!.materials).toEqual(["RM-C"]);
  });

  it("5. takes dates in the company time zone", () => {
    expect(buildProductionRecord(fixture(), UTC).steps[0]!.firstDate).toBe(
      "2026-03-01"
    );
    const record = buildProductionRecord(fixture(), {
      timeZone: "Europe/Oslo"
    });
    expect(record.steps[0]!.firstDate).toBe("2026-03-02");
  });

  it("6. counts the duration in days, both ends included", () => {
    const data = fixture();
    data.events = [
      event({
        jobOperationId: "op_cut",
        startTime: "2026-01-01T09:00:00.000Z",
        employeeName: "Adam",
        workCenterName: null
      })
    ];
    data.job.completedDate = "2026-01-03T09:00:00.000Z";
    const record = buildProductionRecord(data, UTC);
    expect(record.job).toMatchObject({
      startDate: "2026-01-01",
      endDate: "2026-01-03",
      durationDays: 3
    });
  });

  it("7. gives the same record whatever the input order", () => {
    expect(canonicalJson(buildProductionRecord(reversed(fixture()), UTC))).toBe(
      canonicalJson(buildProductionRecord(fixture(), UTC))
    );
  });

  it("8. reads a driver Date and an ISO string the same way", () => {
    const asString = fixture();
    asString.events[0]!.startTime = "2026-03-01T10:00:00.000Z";
    const asDate = fixture();
    // A timestamptz as node-postgres returns it.
    asDate.events[0]!.startTime = new Date("2026-03-01T10:00:00Z");
    expect(buildProductionRecord(asDate, UTC)).toEqual(
      buildProductionRecord(asString, UTC)
    );
  });

  it("9a. shows custom fields with a value, ordered by sort order then name", () => {
    expect(buildProductionRecord(fixture(), UTC).job.customFields).toEqual([
      { name: "Due back", value: "2026-03-05" },
      { name: "Inspected", value: "Yes" },
      { name: "Shift note", value: "Night run" },
      { name: "Batch size", value: "12.5" },
      { name: "Supervisor", value: "Dana Lee" }
    ]);
  });

  it("9b. says No for a cleared yes/no field and shows an unresolved id as stored", () => {
    const data = fixture();
    data.customFields = [
      field({ name: "Inspected", sortOrder: 0, value: false, isBoolean: true }),
      field({ name: "Supplier", sortOrder: 1, value: "sup_gone" })
    ];
    expect(buildProductionRecord(data, UTC).job.customFields).toEqual([
      { name: "Inspected", value: "No" },
      { name: "Supplier", value: "sup_gone" }
    ]);
  });

  it("9c. lists equipment as the work centers of the step's events only", () => {
    const record = buildProductionRecord(fixture(), UTC);
    expect(record.steps.map((s) => s.equipment)).toEqual([
      ["Saw 1"],
      [],
      ["Welder"]
    ]);
  });

  it("9d. trims names, so one person or work center is one entry", () => {
    const data = fixture();
    data.events = [
      event({
        jobOperationId: "op_cut",
        startTime: "2026-03-02T08:00:00.000Z",
        employeeName: "Adam ",
        workCenterName: " Saw 1"
      }),
      event({
        jobOperationId: "op_cut",
        startTime: "2026-03-02T09:00:00.000Z",
        employeeName: "Adam",
        workCenterName: "Saw 1"
      })
    ];
    data.customFields = [
      field({
        name: "Supervisor",
        sortOrder: 0,
        value: "user_1",
        recordName: "Dana "
      })
    ];
    const record = buildProductionRecord(data, UTC);
    expect(record.steps[0]).toMatchObject({
      people: ["Adam"],
      equipment: ["Saw 1"]
    });
    expect(record.job.customFields).toEqual([
      { name: "Supervisor", value: "Dana" }
    ]);
  });

  it("9e. names the item of every scrap row", () => {
    const data = fixture();
    data.materialScrap = [
      {
        id: "jms_1",
        jobOperationId: "op_cut",
        quantity: "2",
        scrapReasonId: "sr_bent",
        reason: "Bent",
        createdAt: "2026-03-02T16:00:00.000Z",
        trackedEntityId: "te_a",
        batch: "LOT-A",
        itemId: "item_a",
        itemReadableId: "RM-A",
        itemName: "Steel",
        itemUnit: "KG"
      }
    ];
    const record = buildProductionRecord(data, UTC);
    expect(record.scrap).toEqual([
      {
        date: "2026-03-02",
        step: "1. Cut",
        item: "RM-A",
        description: "Steel",
        batch: "LOT-A",
        reason: "Bent",
        unit: "KG",
        quantity: 2
      },
      {
        date: "2026-03-02",
        step: "2. Assembly",
        item: "FG-100",
        description: "Widget",
        batch: null,
        reason: "Damaged",
        unit: "EA",
        quantity: 1
      }
    ]);
    const csvScrap = productionRecordCsvRows(record, {
      version: null,
      status: "Live"
    }).filter((row) => row.section === "Scrap");
    expect(csvScrap.map((row) => row.description)).toEqual(["Steel", "Widget"]);
  });

  it("9g. names a sub-assembly's operation scrap by its make method's item and unit", () => {
    const data = fixture();
    data.operationScrap = [
      {
        id: "pq_sub",
        jobOperationId: "op_sub",
        quantity: 2,
        scrapReasonId: null,
        reason: "Cracked",
        createdAt: "2026-03-02T16:00:00.000Z"
      },
      // An operation the job no longer has: the job's item.
      {
        id: "pq_gone",
        jobOperationId: "op_gone",
        quantity: 1,
        scrapReasonId: null,
        reason: null,
        createdAt: "2026-03-02T16:00:00.000Z"
      },
      ...data.operationScrap
    ];
    // The root's scrap is in the job's unit (EA), not the item's own (PCS).
    expect(buildProductionRecord(data, UTC).scrap).toEqual([
      {
        date: "2026-03-02",
        step: "2. Assembly",
        item: "FG-100",
        description: "Widget",
        batch: null,
        reason: "Damaged",
        unit: "EA",
        quantity: 1
      },
      {
        date: "2026-03-02",
        step: "3. Weld sub",
        item: "SUB-200",
        description: "Frame",
        batch: null,
        reason: "Cracked",
        unit: "SET",
        quantity: 2
      },
      {
        date: "2026-03-02",
        step: null,
        item: "FG-100",
        description: "Widget",
        batch: null,
        reason: null,
        unit: "EA",
        quantity: 1
      }
    ]);
  });

  it("9f. lists no output lot for untracked output with no storage unit", () => {
    const data = fixture();
    data.outputs = [
      output({ storageUnitId: null, storageUnitName: null, quantity: "9" }),
      output({ quantity: 0 })
    ];
    expect(buildProductionRecord(data, UTC).output).toEqual({
      completedDate: "2026-03-03",
      quantity: 9,
      unit: "EA",
      lots: []
    });
    data.outputs = [output({ quantity: 9 })];
    expect(buildProductionRecord(data, UTC).output.lots).toEqual([
      { batch: null, storageUnit: "FG-02", quantity: 9 }
    ]);
  });

  it("9h. shows split output lots of one batch and storage unit as one lot", () => {
    const data = fixture();
    data.outputs = [
      output({ trackedEntityId: "te_x", batch: "FG-LOT-2", quantity: 4 }),
      output({ trackedEntityId: "te_x2", batch: "FG-LOT-2", quantity: "5" })
    ];
    expect(buildProductionRecord(data, UTC).output.lots).toEqual([
      { batch: "FG-LOT-2", storageUnit: "FG-02", quantity: 9 }
    ]);
  });

  it("9. gives an untracked row the step of its material line", () => {
    const record = buildProductionRecord(fixture(), UTC);
    expect(record.materials.find((m) => m.item === "RM-C")?.step).toBe(
      "3. Weld sub"
    );
  });

  it("10. writes the CSV rows with every column", () => {
    const rows = productionRecordCsvRows(
      buildProductionRecord(fixture(), UTC),
      {
        version: 2,
        status: "Confirmed"
      }
    );
    expect(rows[0]).toMatchObject({
      section: "Job",
      jobId: "J000001",
      version: 2,
      row: 1
    });
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        [...PRODUCTION_RECORD_CSV_COLUMNS].sort()
      );
    }
    expect(
      rows.filter((r) => r.section === "Purchases" && r.item === "RM-C")
    ).toEqual([]);
    expect(rows.filter((r) => r.section === "Purchases")).toHaveLength(2);
    expect(rows.filter((r) => r.section === "Custom Fields")[0]).toMatchObject({
      row: 1,
      field: "Due back",
      value: "2026-03-05"
    });
  });
});

describe("productionRecordSections", () => {
  it("gives untracked output one row with its date and good quantity", () => {
    const record = buildProductionRecord(fixture(), UTC);
    const untracked = { ...record, output: { ...record.output, lots: [] } };
    const output = productionRecordSections(untracked).find(
      (section) => section.csvSection === "Output"
    );
    expect(output?.rows).toEqual([
      [
        "FG-100",
        "Widget",
        null,
        record.output.quantity,
        "EA",
        null,
        "2026-03-03"
      ]
    ]);
  });
});

describe("hashProductionRecord", () => {
  it("11. returns 64 hex characters", () => {
    expect(hashProductionRecord(buildProductionRecord(fixture(), UTC))).toMatch(
      /^[0-9a-f]{64}$/
    );
  });

  it("12. gives the same hash whatever the input order", () => {
    expect(
      hashProductionRecord(buildProductionRecord(reversed(fixture()), UTC))
    ).toBe(hashProductionRecord(buildProductionRecord(fixture(), UTC)));
  });
});

describe("hashProductionRecordFacts", () => {
  const snapshotHash = (data: ProductionRecordData, timeZone = "UTC") =>
    hashProductionRecord(buildProductionRecord(data, { timeZone }));
  const original = hashProductionRecordFacts(fixture());

  it.each<[string, ((data: ProductionRecordData) => void) | null, string?]>([
    [
      "a person is renamed",
      (d) => {
        for (const e of d.events) {
          if (e.employeeId === "zoe_id") e.employeeName = "Zoe Park";
        }
      }
    ],
    [
      "a work center is renamed",
      (d) => {
        for (const e of d.events) {
          if (e.workCenterId === "wc_saw_1") e.workCenterName = "Bandsaw";
        }
      }
    ],
    [
      "an item is renamed",
      (d) => {
        d.job.itemReadableId = "FG-100-B";
        d.job.itemName = "Widget Mk2";
        d.consumed[0]!.itemName = "Mild steel";
      }
    ],
    [
      "the location is renamed",
      (d) => {
        d.job.locationName = "Plant 2";
      }
    ],
    [
      "the company address changes",
      (d) => {
        d.company.addressLine1 = "9 Side St";
      }
    ],
    [
      "a custom field is relabelled",
      (d) => {
        d.customFields[0]!.name = "Shift remark";
      }
    ],
    ["the company time zone changes", null, "Pacific/Kiritimati"]
  ])("stays the same when %s", (_, change, timeZone) => {
    const data = fixture();
    change?.(data);
    expect(hashProductionRecordFacts(data)).toBe(original);
    expect(snapshotHash(data, timeZone)).not.toBe(snapshotHash(fixture()));
  });

  it.each<[string, (data: ProductionRecordData) => void]>([
    [
      "the job quantity",
      (d) => {
        d.job.quantity = 11;
      }
    ],
    [
      "who worked an event",
      (d) => {
        d.events[0]!.employeeId = "adam_id";
      }
    ],
    [
      "the lot consumed",
      (d) => {
        d.consumed[0]!.trackedEntityId = "te_a2";
      }
    ],
    [
      "the output quantity",
      (d) => {
        d.outputs[0]!.quantity = 8;
      }
    ],
    [
      "a custom field's stored value",
      (d) => {
        d.job.customFieldValues = { cf_shift: "Day run", cf_super: "user_1" };
      }
    ],
    [
      "a material line's unit",
      (d) => {
        d.materials[0]!.unitOfMeasureCode = "KG";
      }
    ],
    [
      "an operation's description",
      (d) => {
        d.operations[1]!.description = "Cut to length";
      }
    ]
  ])("changes with %s", (_, change) => {
    const data = fixture();
    change(data);
    expect(hashProductionRecordFacts(data)).not.toBe(original);
  });

  it("gives the same hash whatever the input order", () => {
    expect(hashProductionRecordFacts(reversed(fixture()))).toBe(original);
  });
});
