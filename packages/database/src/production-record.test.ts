// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type CompiledQuery,
  type DatabaseConnection,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult
} from "kysely";
import { describe, expect, it } from "vitest";
import type { KyselyDatabase } from "./client";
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
  hashProductionRecordFacts,
  loadProductionRecordData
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
      "a material line's unit",
      (d) => {
        d.materials[0]!.unitOfMeasureCode = "KG";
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

// The Postgres wire is the boundary: each statement is recorded and answered
// with the rows the source table would hold for one job.
class TableDriver extends DummyDriver {
  readonly sent: CompiledQuery[] = [];
  /** The most statements in flight at once: a single pg client takes one. */
  mostInFlight = 0;
  private inFlight = 0;
  constructor(private readonly answer: (query: CompiledQuery) => unknown[]) {
    super();
  }
  override async acquireConnection(): Promise<DatabaseConnection> {
    return {
      executeQuery: async <R>(
        query: CompiledQuery
      ): Promise<QueryResult<R>> => {
        this.sent.push(query);
        this.inFlight += 1;
        this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
        await new Promise((resolve) => setTimeout(resolve, 0));
        this.inFlight -= 1;
        return { rows: this.answer(query) as R[] };
      },
      // biome-ignore lint/correctness/useYield: never streamed
      streamQuery: async function* () {
        throw new Error("not streamed");
      }
    };
  }
}

const at = "2026-03-02T15:00:00.000Z";

// Rows as each writer leaves them.
// - RM-BAR: the completion backflush issued 10 with no documentLineId and a
//   return at op_x gave 4 back.
// - RM-UNPL: an unplanned part issued 5 at op_cut and returned 5 at op_x from
//   the MES; each wrote a new jobMaterial line with quantityIssued 5.
// - RM-OLD's line drew its successor RM-NEW through its pick; RM-NEW2's line
//   (substituted from RM-OLD2) drew RM-OLD2 stock.
const material = (
  row: Partial<Record<string, unknown>> & { id: string; itemId: string }
) => ({
  substitutedFromItemId: null,
  jobOperationId: "op_x",
  description: null,
  quantityIssued: 0,
  unitOfMeasureCode: "EA",
  itemReadableId: null,
  itemName: null,
  itemUnit: "EA",
  ...row
});
// itemTrackingType is the item's type now, which the loader must not filter on.
const consumption = (
  itemId: string,
  quantity: number,
  documentLineId: string | null,
  item: { itemReadableId: string; itemName: string; itemUnit: string },
  itemTrackingType = "Inventory"
) => ({ itemId, quantity, documentLineId, itemTrackingType, ...item });
const bar = { itemReadableId: "RM-BAR", itemName: "Steel", itemUnit: "KG" };
const unplanned = {
  itemReadableId: "RM-UNPL",
  itemName: "Shim",
  itemUnit: "EA"
};

function customFieldDefinition(
  id: string,
  name: string,
  sortOrder: number,
  flags: Partial<Record<"isUser" | "isCustomer" | "isSupplier", boolean>>
) {
  return {
    id,
    name,
    sortOrder,
    isBoolean: false,
    isDate: false,
    isUser: false,
    isCustomer: false,
    isSupplier: false,
    ...flags
  };
}

const tables: Record<string, unknown[]> = {
  job: [
    {
      id: "job_1",
      jobId: "J000001",
      status: "Completed",
      quantity: 10,
      quantityComplete: 10,
      unitOfMeasureCode: "EA",
      releasedDate: "2026-03-01T08:00:00.000Z",
      completedDate: "2026-03-03T08:00:00.000Z",
      itemReadableId: "FG-100",
      itemName: "Widget",
      locationName: "Main",
      customFields: {
        cf_owner: "user_1",
        cf_customer: "cus_1",
        cf_supplier: "sup_other",
        cf_empty: "",
        cf_deleted: "kept out: no active definition"
      }
    }
  ],
  customField: [
    customFieldDefinition("cf_owner", "Owner", 1, { isUser: true }),
    customFieldDefinition("cf_customer", "End customer", 0, {
      isCustomer: true
    }),
    customFieldDefinition("cf_supplier", "Plater", 2, { isSupplier: true }),
    customFieldDefinition("cf_empty", "Notes", 3, {})
  ],
  user: [{ id: "user_1", name: "Dana Lee" }],
  customer: [{ id: "cus_1", name: "Demo Customer" }],
  // sup_other belongs to no supplier of the company.
  supplier: [],
  company: [fixture().company],
  jobMakeMethod: [
    {
      id: "mm_root",
      parentMaterialId: null,
      createdAt: at,
      itemReadableId: "FG-100",
      itemName: "Widget",
      itemUnit: "EA"
    }
  ],
  jobOperation: [
    {
      id: "op_cut",
      jobMakeMethodId: "mm_root",
      order: 1,
      description: "Cut",
      processName: null
    },
    {
      id: "op_x",
      jobMakeMethodId: "mm_root",
      order: 2,
      description: "Assemble",
      processName: null
    }
  ],
  jobMaterial: [
    material({
      id: "mat_bar",
      itemId: "item_bar",
      jobOperationId: "op_cut",
      description: "Steel bar",
      quantityIssued: 6,
      unitOfMeasureCode: "KG",
      itemReadableId: "RM-BAR",
      itemName: "Steel",
      itemUnit: "KG"
    }),
    material({
      id: "mat_unpl_issue",
      itemId: "item_unpl",
      jobOperationId: "op_cut",
      quantityIssued: 5,
      itemReadableId: "RM-UNPL"
    }),
    material({
      id: "mat_unpl_return",
      itemId: "item_unpl",
      quantityIssued: 5,
      itemReadableId: "RM-UNPL"
    }),
    material({
      id: "mat_old",
      itemId: "item_old",
      quantityIssued: 3,
      itemReadableId: "RM-OLD",
      itemName: "Old bolt"
    }),
    material({
      id: "mat_new2",
      itemId: "item_new2",
      substitutedFromItemId: "item_old2",
      quantityIssued: 2,
      itemReadableId: "RM-NEW2"
    }),
    material({
      id: "mat_glue",
      itemId: "item_glue",
      quantityIssued: "2",
      unitOfMeasureCode: null,
      itemReadableId: "CON-GLUE",
      itemName: "Glue",
      itemUnit: "L"
    }),
    material({
      id: "mat_unused",
      itemId: "item_unused",
      itemReadableId: "RM-UNUSED"
    }),
    material({
      id: "mat_ser",
      itemId: "item_ser",
      description: "Sensor",
      quantityIssued: 1,
      itemReadableId: "RM-SER",
      itemName: "Sensor"
    })
  ],
  pickingListLine: [{ jobMaterialId: "mat_old", itemId: "item_new" }],
  Consume: [
    {
      jobMaterialId: "mat_ser",
      trackedEntityId: "te_1",
      itemId: "item_ser",
      quantity: 1,
      batch: "SN-1",
      itemReadableId: "RM-SER",
      itemName: "Sensor",
      itemUnit: "EA",
      receiptReadableId: null,
      receiptSourceDocument: null,
      receiptSourceDocumentReadableId: null
    }
  ],
  "Job Consumption": [
    consumption("item_bar", -10, null, bar),
    consumption("item_bar", 4, "op_x", bar),
    consumption("item_unpl", -5, "op_cut", unplanned),
    consumption("item_unpl", 5, "op_x", unplanned),
    consumption("item_new", -3, "op_x", {
      itemReadableId: "RM-NEW",
      itemName: "New bolt",
      itemUnit: "EA"
    }),
    consumption("item_old2", -2, "op_x", {
      itemReadableId: "RM-OLD2",
      itemName: "Old washer",
      itemUnit: "EA"
    })
  ],
  // jobOperationScrap: its serial Scrap activity has no Job attribute.
  productionQuantity: [
    { jobOperationId: "op_x", quantity: 1, reason: "Damaged", createdAt: at }
  ],
  // scrapJobPart: SN-2 under a jobMaterialScrap row and a Scrap activity.
  jobMaterialScrap: [
    {
      jobOperationId: "op_x",
      quantity: 1,
      reason: "Bent",
      createdAt: at,
      trackedEntityId: "te_2",
      batch: "SN-2",
      itemReadableId: "RM-SER",
      itemName: "Sensor",
      itemUnit: "EA"
    },
    // A partial scrap of LOT-9 split it: te_9c was scrapped, then unscrapped.
    {
      jobOperationId: "op_x",
      quantity: 2,
      reason: "Bent",
      createdAt: at,
      trackedEntityId: "te_9",
      scrappedEntityId: "te_9c",
      batch: "LOT-9",
      itemReadableId: "RM-LOT",
      itemName: "Rod",
      itemUnit: "M"
    }
  ],
  Scrap: [
    {
      attributes: {
        Job: "job_1",
        "Job Material": "mat_ser",
        "Scrap Reason": "sr_bent",
        Employee: "u1"
      },
      createdAt: at,
      trackedEntityId: "te_2",
      jobOperationId: "op_x",
      quantity: 1,
      reason: "Bent",
      batch: "SN-2",
      itemReadableId: "RM-SER",
      itemName: "Sensor",
      itemUnit: "EA"
    },
    // scrapTrackedEntity, the MES scrap of a used part: no other row counts it.
    // SN-3 was unscrapped once before this scrap, so it is still scrap.
    {
      attributes: {
        Job: "job_1",
        "Job Make Method": "mm_root",
        "Job Material": "mat_ser",
        "Scrap Reason": "sr_cracked",
        Employee: "u1"
      },
      createdAt: at,
      trackedEntityId: "te_3",
      jobOperationId: "op_x",
      quantity: 1,
      reason: "Cracked",
      batch: "SN-3",
      itemReadableId: "RM-SER",
      itemName: "Sensor",
      itemUnit: "EA"
    },
    // SN-4 was unscrapped after this scrap, back into stock.
    {
      attributes: {
        Job: "job_1",
        "Job Make Method": "mm_root",
        "Job Material": "mat_ser",
        "Scrap Reason": "sr_cracked",
        Employee: "u1"
      },
      createdAt: at,
      trackedEntityId: "te_4",
      jobOperationId: "op_x",
      quantity: 1,
      reason: "Cracked",
      batch: "SN-4",
      itemReadableId: "RM-SER",
      itemName: "Sensor",
      itemUnit: "EA"
    }
  ],
  Unscrap: [
    { trackedEntityId: "te_3", createdAt: "2026-03-02T14:00:00.000Z" },
    { trackedEntityId: "te_4", createdAt: "2026-03-02T16:00:00.000Z" },
    { trackedEntityId: "te_9c", createdAt: "2026-03-02T16:00:00.000Z" }
  ]
};

function tableOf(query: CompiledQuery): string {
  // Its select holds a subquery on trackedActivity, which comes first in the text.
  if (/\bfrom "jobMaterialScrap"/.test(query.sql)) return "jobMaterialScrap";
  const table = /\bfrom "(\w+)"/.exec(query.sql)?.[1] ?? "";
  const kinds = ["Consume", "Unconsume", "Scrap", "Unscrap", "Job Consumption"];
  if (table === "trackedActivity" || table === "itemLedger") {
    return kinds.find((kind) => query.parameters.includes(kind)) ?? `${table}?`;
  }
  return table;
}

// Answers by table, and applies a filter on the item's current tracking type,
// the filter a material's rows were lost to when its type changed.
function answer(source: Record<string, unknown[]>) {
  return (query: CompiledQuery) => {
    const rows = source[tableOf(query)] ?? [];
    const tracking = /"item"\."itemTrackingType" = \$(\d+)/.exec(query.sql);
    if (!tracking) return rows;
    const type = query.parameters[Number(tracking[1]) - 1];
    return rows.filter(
      (row) => (row as { itemTrackingType?: unknown }).itemTrackingType === type
    );
  };
}

async function loadRecord(overrides: Record<string, unknown[]> = {}) {
  const driver = new TableDriver(answer({ ...tables, ...overrides }));
  const db = new Kysely<KyselyDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  });
  const data = await loadProductionRecordData(db, "c1", "job_1");
  return {
    record: buildProductionRecord(data!, UTC),
    sent: driver.sent,
    mostInFlight: driver.mostInFlight
  };
}

describe("loadProductionRecordData", () => {
  it("13. nets an untracked issue against a return filed under another step", async () => {
    const { record, sent } = await loadRecord();
    expect(record.materials.filter((m) => m.item === "RM-BAR")).toEqual([
      {
        step: "1. Cut",
        item: "RM-BAR",
        description: "Steel bar",
        batch: null,
        unit: "KG",
        quantity: 6
      }
    ]);
    // Issued 5 at one step and returned 5 at another: nothing was used.
    expect(record.materials.some((m) => m.item === "RM-UNPL")).toBe(false);
    expect(record.materials.some((m) => m.item === "RM-UNUSED")).toBe(false);
    const ledger = sent.find((q) => tableOf(q) === "Job Consumption")!;
    expect(ledger.sql).toMatch(/"trackedEntityId" is null/);
    expect(ledger.parameters).toEqual(expect.arrayContaining(["c1", "job_1"]));
  });

  it("14. names the item the ledger drew, not the planned one", async () => {
    const { record } = await loadRecord();
    const items = record.materials.map((m) => m.item);
    expect(items).not.toContain("RM-OLD");
    expect(items).not.toContain("RM-NEW2");
    // No line of the job names the successor, so it has no step.
    expect(record.materials.filter((m) => m.item === "RM-NEW")).toEqual([
      {
        step: null,
        item: "RM-NEW",
        description: "New bolt",
        batch: null,
        unit: "EA",
        quantity: 3
      }
    ]);
    // A drawn predecessor takes the step of the line substituted from it.
    expect(record.materials.find((m) => m.item === "RM-OLD2")).toMatchObject({
      step: "2. Assemble",
      quantity: 2
    });
  });

  it("15. shows a Non-Inventory material by its issued quantity", async () => {
    const { record } = await loadRecord();
    expect(record.materials.filter((m) => m.item === "CON-GLUE")).toEqual([
      {
        step: "2. Assemble",
        item: "CON-GLUE",
        description: "Glue",
        batch: null,
        unit: "L",
        quantity: 2
      }
    ]);
    // A serial line is counted by its Consume, never by quantityIssued too.
    expect(record.materials.filter((m) => m.item === "RM-SER")).toEqual([
      expect.objectContaining({ batch: "SN-1", quantity: 1 })
    ]);
  });

  it("16. lists a shop-floor scrap once and leaves out an unscrapped unit", async () => {
    const { record, sent } = await loadRecord();
    expect(
      record.scrap.map(({ item, description, batch, reason, step }) => ({
        item,
        description,
        batch,
        reason,
        step
      }))
    ).toEqual([
      {
        item: "FG-100",
        description: "Widget",
        batch: null,
        reason: "Damaged",
        step: "2. Assemble"
      },
      {
        item: "RM-SER",
        description: "Sensor",
        batch: "SN-2",
        reason: "Bent",
        step: "2. Assemble"
      },
      {
        item: "RM-SER",
        description: "Sensor",
        batch: "SN-3",
        reason: "Cracked",
        step: "2. Assemble"
      }
    ]);
    const unscrap = sent.find((q) => tableOf(q) === "Unscrap")!;
    expect(unscrap.parameters).toEqual(
      expect.arrayContaining(["te_2", "te_3", "te_4"])
    );
  });

  it("16b. matches a partial batch scrap's Unscrap on the split lot it scrapped", async () => {
    const { record, sent } = await loadRecord();
    expect(record.scrap.some((s) => s.batch === "LOT-9")).toBe(false);
    const unscrap = sent.find((q) => tableOf(q) === "Unscrap")!;
    expect(unscrap.parameters).toContain("te_9c");
    expect(unscrap.parameters).not.toContain("te_9");
  });

  it("16c. reads each make method's item in the company", async () => {
    const { sent } = await loadRecord();
    const makeMethods = sent.find((q) => tableOf(q) === "jobMakeMethod")!;
    expect(makeMethods.sql).toMatch(
      /left join "item" on "item"\."id" = "jobMakeMethod"\."itemId" and "item"\."companyId" = "jobMakeMethod"\."companyId"/
    );
    expect(makeMethods.sql).toMatch(
      /"item"\."unitOfMeasureCode" as "itemUnit"/
    );
    expect(makeMethods.parameters).toEqual(["job_1", "c1"]);
  });

  it("17. finds a job's activities by attribute containment", async () => {
    const { sent } = await loadRecord();
    const activityQueries = sent.filter(
      (q) =>
        /\bfrom "trackedActivity"/.test(q.sql) &&
        !["Unscrap", "jobMaterialScrap"].includes(tableOf(q))
    );
    expect(activityQueries.map(tableOf)).toEqual([
      "Consume",
      "Unconsume",
      "Scrap"
    ]);
    for (const query of activityQueries) {
      expect(query.sql).toMatch(
        /ta\.attributes @> jsonb_build_object\('Job', \$\d+::text\)/
      );
      expect(query.parameters).toContain("job_1");
      expect(query.sql).not.toMatch(/->>'Job'/);
    }
  });

  it("18. names the user and customer of a custom field, in one query per type", async () => {
    const { record, sent } = await loadRecord();
    expect(record.job.customFields).toEqual([
      { name: "End customer", value: "Demo Customer" },
      { name: "Owner", value: "Dana Lee" },
      { name: "Plater", value: "sup_other" }
    ]);
    const definitions = sent.filter((q) => tableOf(q) === "customField");
    expect(definitions).toHaveLength(1);
    expect(definitions[0]!.parameters).toEqual(
      expect.arrayContaining(["c1", "job"])
    );
    for (const table of ["user", "customer", "supplier"]) {
      const lookups = sent.filter((q) => tableOf(q) === table);
      expect(lookups).toHaveLength(1);
      expect(lookups[0]!.parameters).toContain("c1");
    }
    expect(sent.some((q) => /jobOperationTool/.test(q.sql))).toBe(false);
  });

  it("19. gives the same hash for the same custom fields in any order", async () => {
    const { record } = await loadRecord();
    const job = tables.job![0] as { customFields: Record<string, string> };
    const original = job.customFields;
    job.customFields = Object.fromEntries(Object.entries(original).reverse());
    tables.customField!.reverse();
    try {
      const { record: again } = await loadRecord();
      expect(hashProductionRecord(again)).toBe(hashProductionRecord(record));
    } finally {
      job.customFields = original;
      tables.customField!.reverse();
    }
  });

  it("19b. sends one statement at a time", async () => {
    const { mostInFlight } = await loadRecord();
    expect(mostInFlight).toBe(1);
  });

  // An item's tracking type can change once the job is complete. The record
  // reads what the job's writers recorded, so it keeps every material.
  const rod = { itemReadableId: "RM-ROD", itemName: "Rod", itemUnit: "M" };
  const lot = (
    jobMaterialId: string | null,
    trackedEntityId: string,
    batch: string,
    quantity: number
  ) => ({
    jobMaterialId,
    trackedEntityId,
    itemId: "item_rod",
    quantity,
    batch,
    ...rod,
    receiptReadableId: null,
    receiptSourceDocument: null,
    receiptSourceDocumentReadableId: null
  });

  it("20. lists the lots a job consumed of an item now Inventory, and nothing more", async () => {
    const { record } = await loadRecord({
      jobMaterial: [
        material({
          id: "mat_rod",
          itemId: "item_rod",
          jobOperationId: "op_cut",
          quantityIssued: 3,
          ...rod
        })
      ],
      // LOT-2's activity names no line: its item still marks the line as used.
      Consume: [
        lot("mat_rod", "te_r1", "LOT-1", 2),
        lot(null, "te_r2", "LOT-2", 1)
      ],
      Unconsume: [],
      "Job Consumption": [],
      pickingListLine: []
    });
    expect(record.materials).toEqual([
      {
        step: "1. Cut",
        item: "RM-ROD",
        description: "Rod",
        batch: "LOT-1",
        unit: "M",
        quantity: 2
      },
      {
        step: null,
        item: "RM-ROD",
        description: "Rod",
        batch: "LOT-2",
        unit: "M",
        quantity: 1
      }
    ]);
  });

  it("21. lists the untracked use of an item now Batch once, not again by its issued quantity", async () => {
    const { record } = await loadRecord({
      jobMaterial: [
        material({
          id: "mat_rod",
          itemId: "item_rod",
          quantityIssued: 4,
          unitOfMeasureCode: "M",
          ...rod
        })
      ],
      Consume: [],
      Unconsume: [],
      "Job Consumption": [
        consumption("item_rod", -5, null, rod, "Batch"),
        consumption("item_rod", 1, "op_x", rod, "Batch")
      ],
      pickingListLine: []
    });
    expect(record.materials).toEqual([
      {
        step: "2. Assemble",
        item: "RM-ROD",
        description: "Rod",
        batch: null,
        unit: "M",
        quantity: 4
      }
    ]);
  });

  it("22. lists a line the job drew no stock for by its issued quantity, whatever the item is now", async () => {
    const { record } = await loadRecord({
      jobMaterial: [
        // A Non-Inventory part when issued; the item may be Inventory now.
        material({
          id: "mat_tape",
          itemId: "item_tape",
          quantityIssued: "1.5",
          unitOfMeasureCode: null,
          itemReadableId: "CON-TAPE",
          itemName: "Tape",
          itemUnit: "RL"
        }),
        // A sub-assembly the job builds is never a drawn material.
        material({
          id: "mat_sub",
          itemId: "item_sub",
          methodType: "Make to Order",
          quantityIssued: 1,
          itemReadableId: "SUB-1"
        })
      ],
      Consume: [],
      Unconsume: [],
      "Job Consumption": [],
      pickingListLine: []
    });
    expect(record.materials).toEqual([
      {
        step: "2. Assemble",
        item: "CON-TAPE",
        description: "Tape",
        batch: null,
        unit: "RL",
        quantity: 1.5
      }
    ]);
  });
});
