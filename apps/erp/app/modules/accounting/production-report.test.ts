// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type ProductionReportJobDetails,
  productionReportJobs,
  splitWipTimeReversals,
  type WipActivity,
  type WipLineKey,
  type WipTimeLine,
  wipLineUnits,
  wipMovementOf,
  wipRollForward
} from "./accounting.utils";

const key = (overrides: Partial<WipLineKey> = {}): WipLineKey => ({
  jobId: "job-1",
  documentType: "Job Consumption",
  sourceType: "Job Consumption",
  eventType: null,
  isOverhead: false,
  ...overrides
});

const activity = (overrides: Partial<WipActivity> = {}): WipActivity => ({
  ...key(),
  opening: 0,
  amount: 0,
  lastPostingDate: null,
  ...overrides
});

describe("the movement of a line on the WIP account", () => {
  it.each([
    ["Job Consumption", "Materials Issued"],
    ["Receipt", "Outside Processing"],
    ["Job Receipt", "Received to Stock"],
    ["Asset Transfer", "Transferred to Asset"],
    ["Scrap", "Scrapped"],
    ["Job Close", "Variance at Close"],
    ["Inventory Adjustment", "Other"]
  ] as const)("is what posted it: %s", (documentType, movement) => {
    expect(wipMovementOf(key({ documentType }))).toBe(movement);
  });

  it.each([
    ["Setup", false, "Labor"],
    ["Labor", false, "Labor"],
    ["Machine", false, "Machine"],
    ["Machine", true, "Overhead"],
    ["Labor", true, "Overhead"]
  ] as const)(
    "is the kind of time for a time entry: %s, overhead %s",
    (eventType, isOverhead, movement) => {
      expect(
        wipMovementOf(
          key({ documentType: "Production Event", eventType, isOverhead })
        )
      ).toBe(movement);
    }
  );

  it("is kept off the jobs when the line is no job's, whatever posted it", () => {
    expect(wipMovementOf(key({ jobId: null }))).toBe("Not on a Job");
    expect(
      wipMovementOf(key({ jobId: null, sourceType: "Opening Balance" }))
    ).toBe("Not on a Job");
  });

  it("is the cutover's for a job open when accounting was set up", () => {
    expect(
      wipMovementOf(key({ documentType: null, sourceType: "Opening Balance" }))
    ).toBe("Opening at Cutover");
  });
});

describe("the units of a line on the WIP account", () => {
  it.each([
    ["Materials Issued", 2, 2],
    ["Materials Issued", -2, -2],
    ["Outside Processing", 4, 4],
    ["Received to Stock", -3, 3],
    ["Received to Stock", 3, -3],
    ["Scrapped", -1, 1],
    ["Variance at Close", 0, null]
  ] as const)(
    "go up the way the movement goes: %s, %s",
    (movement, signedQuantity, units) => {
      expect(wipLineUnits(movement, signedQuantity)).toBe(units);
    }
  );
});

describe("the reversal of an edited time entry", () => {
  const line = (overrides: Partial<WipTimeLine>): WipTimeLine => ({
    id: "line",
    journalId: "journal",
    reversalOfId: null,
    eventReference: "production-event:1",
    eventType: "Labor",
    isReversal: false,
    isOverhead: false,
    amount: 0,
    ...overrides
  });

  it("gives back labor and overhead apart, though it posts them together", () => {
    const splits = splitWipTimeReversals([
      line({ id: "labor", amount: 60 }),
      line({ id: "overhead", amount: 15, isOverhead: true }),
      line({ id: "back", journalId: "edit", isReversal: true, amount: -75 }),
      line({ id: "again", journalId: "edit", amount: 80 })
    ]);
    expect([...splits]).toEqual([
      [
        "back",
        [
          expect.objectContaining({ isOverhead: false, amount: -60 }),
          expect.objectContaining({ isOverhead: true, amount: -15 })
        ]
      ]
    ]);
  });

  it("takes back only what stands after an earlier edit", () => {
    const splits = splitWipTimeReversals([
      line({ amount: 60 }),
      line({ id: "first", isReversal: true, amount: -60 }),
      line({ amount: 80 }),
      line({ id: "second", isReversal: true, amount: -80 })
    ]);
    expect(splits.get("second")).toEqual([
      expect.objectContaining({ amount: -80 })
    ]);
  });

  it("takes back machine time when the entry became labor", () => {
    const splits = splitWipTimeReversals([
      line({ eventType: "Machine", amount: 40 }),
      line({ id: "back", eventType: "Labor", isReversal: true, amount: -40 }),
      line({ eventType: "Labor", amount: 30 })
    ]);
    expect(splits.get("back")).toEqual([
      expect.objectContaining({ eventType: "Machine", amount: -40 })
    ]);
  });

  it("is undone part by part when its journal is reversed", () => {
    const splits = splitWipTimeReversals([
      line({ amount: 60 }),
      line({ amount: 15, isOverhead: true }),
      line({ id: "back", journalId: "edit", isReversal: true, amount: -75 }),
      line({
        id: "undo",
        journalId: "manual",
        reversalOfId: "edit",
        isReversal: true,
        amount: 75
      })
    ]);
    expect(splits.get("undo")).toEqual([
      expect.objectContaining({ isOverhead: false, amount: 60 }),
      expect.objectContaining({ isOverhead: true, amount: 15 })
    ]);
  });

  it("always adds up to the line, whatever the history says", () => {
    const splits = splitWipTimeReversals([
      line({ amount: 33.33333 }),
      line({ amount: 11.11111, isOverhead: true }),
      line({ id: "back", isReversal: true, amount: -44.44445 }),
      line({
        id: "alone",
        eventReference: "production-event:2",
        isReversal: true,
        amount: -5
      })
    ]);
    const total = (id: string) =>
      splits.get(id)!.reduce((sum, part) => sum + part.amount, 0);
    expect(total("back")).toBeCloseTo(-44.44445, 8);
    expect(total("alone")).toBe(-5);
  });
});

describe("opening to closing WIP", () => {
  // Opens at 100. Issues 500, labor 120, machine 80, overhead 50, outside
  // processing 75. Receives 700, scraps 25, writes 20 off. Closes at 180.
  const activities = [
    activity({ opening: 100 }),
    activity({ amount: 500 }),
    activity({
      documentType: "Production Event",
      eventType: "Labor",
      amount: 120
    }),
    activity({
      documentType: "Production Event",
      eventType: "Machine",
      amount: 80
    }),
    activity({
      documentType: "Production Event",
      eventType: "Machine",
      isOverhead: true,
      amount: 50
    }),
    activity({ documentType: "Receipt", amount: 75 }),
    activity({ documentType: "Job Receipt", amount: -700 }),
    activity({ documentType: "Scrap", amount: -25 }),
    activity({ documentType: "Job Close", amount: -20 })
  ];

  it("puts every line in one movement", () => {
    const { opening, movements, closing } = wipRollForward(activities);
    expect(opening).toBe(100);
    expect(movements).toEqual({
      "Materials Issued": 500,
      Labor: 120,
      Machine: 80,
      Overhead: 50,
      "Outside Processing": 75,
      "Received to Stock": -700,
      "Transferred to Asset": 0,
      Scrapped: -25,
      "Variance at Close": -20,
      "Opening at Cutover": 0,
      Other: 0,
      "Not on a Job": 0
    });
    expect(closing).toBe(180);
  });

  const job = (
    overrides: Partial<ProductionReportJobDetails> = {}
  ): ProductionReportJobDetails => ({
    id: "job-1",
    jobId: "job-1",
    jobNumber: "J-1",
    status: "In Progress",
    completedDate: null,
    itemId: "item-1",
    itemReadableId: "GEARBOX",
    itemName: "Gearbox",
    itemPostingGroupId: null,
    itemPostingGroupName: null,
    unitOfMeasureCode: "EA",
    customerId: null,
    customerName: null,
    salesOrderId: null,
    salesOrderNumber: null,
    locationId: "location-1",
    locationName: "Main",
    quantityReceived: 0,
    quantityScrapped: 0,
    ...overrides
  });

  it("is the same by job, with the days since the job last moved", () => {
    const [row] = productionReportJobs(
      [
        activity({ opening: 40, lastPostingDate: "2026-02-20" }),
        activity({ amount: 60, lastPostingDate: "2026-03-11" })
      ],
      [job()],
      "2026-03-31"
    );
    expect(row).toMatchObject({
      openingWip: 40,
      materialsIssued: 60,
      closingWip: 100,
      lastActivityDate: "2026-03-11",
      daysSinceLastActivity: 20
    });
  });

  it("has one last row for the cost that is on no job, so the rows add up to the account", () => {
    const rows = productionReportJobs(
      [
        activity({ opening: 40, amount: 60 }),
        activity({ jobId: null, opening: 5, amount: 25 })
      ],
      [job()],
      "2026-03-31"
    );
    expect(
      rows.map((row) => [
        row.jobNumber,
        row.openingWip,
        row.materialsIssued,
        row.notOnAJob,
        row.closingWip
      ])
    ).toEqual([
      ["J-1", 40, 60, 0, 100],
      [null, 5, 0, 25, 30]
    ]);
  });

  it("leaves out a job that was settled before the period", () => {
    const settled = [
      activity({ opening: 40, lastPostingDate: "2026-01-20" }),
      activity({
        documentType: "Job Receipt",
        opening: -40,
        lastPostingDate: "2026-01-21"
      })
    ];
    expect(productionReportJobs(settled, [job()], "2026-03-31")).toEqual([]);
  });

  it("keeps a job that only received goods without cost", () => {
    expect(
      productionReportJobs([], [job({ quantityReceived: 3 })], "2026-03-31")
    ).toHaveLength(1);
  });
});
