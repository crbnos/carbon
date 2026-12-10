// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { motor } from "./data/motor/index.ts";
import type {
  Dataset,
  InventoryData,
  ItemsData,
  JobSpec,
  KanbanItemSpec,
  ProductionData,
  TrackedStockSpec
} from "./types.ts";
import { validateDataset } from "./validate.ts";

// A copy of motor with the line-flow fields patched in. Only the touched
// sections are copied: the dataset holds functions structuredClone refuses.
function withLineFlow(patch: {
  items?: Partial<ItemsData>;
  inventory?: Partial<InventoryData>;
  production?: Partial<ProductionData>;
}): Dataset {
  return {
    ...motor,
    items: { ...motor.items, ...patch.items },
    inventory: { ...motor.inventory, ...patch.inventory },
    production: { ...motor.production, ...patch.production }
  };
}

const violationsOn = (dataset: Dataset, field: string) =>
  validateDataset(dataset).filter((v) => v.includes(field));

const withTracked = (item: string, patch: Partial<TrackedStockSpec>) =>
  withLineFlow({
    inventory: {
      onHandTracked: motor.inventory.onHandTracked.map((tracked) =>
        tracked.item === item ? { ...tracked, ...patch } : tracked
      )
    }
  });

const withKanban = (item: string, patch: Partial<KanbanItemSpec>) =>
  withLineFlow({
    inventory: {
      kanbanItems: motor.inventory.kanbanItems.map((kanban) =>
        kanban.item === item ? { ...kanban, ...patch } : kanban
      )
    }
  });

const withJobs = (patches: Record<string, Partial<JobSpec>>) =>
  withLineFlow({
    production: {
      jobs: motor.production.jobs.map((job) =>
        patches[job.key] ? { ...job, ...patches[job.key] } : job
      )
    }
  });

const serialsOf = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);

const readyWith = (serial: string) => ({
  ready: { serials: [serial, ...serialsOf("M45", 3)] }
});

describe("line-flow validation", () => {
  it("accepts motor as it ships", () => {
    expect(validateDataset(motor)).toEqual([]);
  });

  it("accepts a work center shelf and refuses an unknown one", () => {
    const workCenter = motor.foundation.workCenters[0]!.name;
    const known = withTracked("MAG-NDFB-38", { shelf: `wc:${workCenter}` });
    expect(
      violationsOn(known, "shelf").filter((v) => v.includes("unknown"))
    ).toEqual([]);

    const violations = violationsOn(
      withTracked("MAG-NDFB-38", { shelf: "wc:No Such Center" }),
      'unknown shelf "wc:No Such Center"'
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("shelf");
  });

  it("refuses a bom operation that is no bop order", () => {
    const method = motor.items.methods.find((m) => m.bom.length > 0)!;
    const [line, ...rest] = method.bom;
    const dataset = withLineFlow({
      items: {
        methods: motor.items.methods.map((m) =>
          m === method
            ? { ...m, bom: [{ ...line!, operation: 99 }, ...rest] }
            : m
        )
      }
    });
    const violations = violationsOn(dataset, "is not a bop order");
    expect(violations).toEqual([
      `items.methods "${method.readableId}" bom "${line!.component}": operation 99 is not a bop order`
    ]);
  });

  it("refuses a replenishmentLevel on a kanban that is not Transfer", () => {
    const violations = violationsOn(
      withKanban("FST-M6-SS", { replenishmentLevel: 2 }),
      "replenishmentLevel"
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("Buy kanban");
  });

  it("refuses a replenishmentLevel that is not a whole number of 0 or more", () => {
    for (const level of [-1, 1.5]) {
      const violations = violationsOn(
        withKanban("MAT-VARNISH", { replenishmentLevel: level }),
        "replenishmentLevel"
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("not an integer of 0 or more");
    }
  });

  it("refuses a tracked shelf that is not a shelf", () => {
    const violations = violationsOn(
      withTracked("MAG-NDFB-38", { shelf: "No-Such-Shelf" }),
      'unknown shelf "No-Such-Shelf"'
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("shelf");
  });

  it("refuses a Scrapped lot scrapped from another shelf than its tracked shelf", () => {
    const tracked = motor.inventory.onHandTracked.find(
      (t) => t.item === "MAG-NDFB-38"
    )!;
    const [first, second] = tracked.entities;
    const violations = violationsOn(
      withTracked("MAG-NDFB-38", {
        entities: [
          first!,
          {
            ...second!,
            status: "Scrapped",
            scrap: {
              shelf: "A1-L3",
              reason: "Quality",
              dateOffset: -10,
              comment: "Chipped"
            }
          }
        ]
      }),
      "is scrapped from"
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('"A1-L3", not "Magnet-Vault"');
  });

  it("refuses tracked lots that do not sum to the opening stock", () => {
    const tracked = motor.inventory.onHandTracked.find(
      (t) => t.item === "MAG-NDFB-45"
    )!;
    const violations = violationsOn(
      withTracked("MAG-NDFB-45", { entities: tracked.entities.slice(1) }),
      "entity quantities"
    );
    expect(violations).toHaveLength(1);
    const stock = motor.inventory.openingStock.find(
      (s) => s.item === "MAG-NDFB-45"
    )!;
    expect(violations[0]).toContain(`openingStock ${stock.qty}`);
  });

  it("refuses a tracked item's opening stock on a shelf no tracked entry names", () => {
    const violations = violationsOn(
      withLineFlow({
        inventory: {
          openingStock: [
            ...motor.inventory.openingStock,
            { item: "MAG-NDFB-38", qty: 12, shelf: "A1-L3" }
          ]
        }
      }),
      "no inventory.onHandTracked entry"
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(
      '"MAG-NDFB-38": Batch-tracked stock at "A1-L3"'
    );
  });

  // Joined as "item @ shelf", these two would share one key.
  it("never lets another item's tracked entry cover an item's opening stock", () => {
    const violations = violationsOn(
      withLineFlow({
        inventory: {
          openingStock: [
            ...motor.inventory.openingStock,
            { item: "MAG-NDFB-38", qty: 12, shelf: "Zone @ Rack" }
          ],
          onHandTracked: [
            ...motor.inventory.onHandTracked,
            {
              item: "MAG-NDFB-38 @ Zone",
              shelf: "Rack",
              entities: [{ readableId: "LOT-JOINED", quantity: 12 }]
            }
          ]
        }
      }),
      "no inventory.onHandTracked entry"
    );
    expect(violations).toEqual([
      'inventory.openingStock "MAG-NDFB-38": Batch-tracked stock at "Zone @ Rack" has no inventory.onHandTracked entry with that shelf'
    ]);
  });

  it("refuses a tracked item's opening stock when its tracked entry has no shelf", () => {
    const violations = violationsOn(
      withTracked("ENC-INC-2048", { shelf: undefined }),
      "no inventory.onHandTracked entry"
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(
      '"ENC-INC-2048": Serial-tracked stock at "A1-L3"'
    );
  });

  // Every refusal is of the serials, and says which rule they break.
  it.each([
    [
      "an item that is not Serial-tracked",
      () => ({ planned: { serials: serialsOf("STA", 4) } }),
      "not Serial-tracked"
    ],
    [
      "a count that differs from the job quantity",
      () => ({ "in-progress": { serials: serialsOf("MTR", 5) } }),
      "not the job quantity 6"
    ],
    [
      "a serial that repeats across jobs",
      () => ({
        "in-progress": { serials: serialsOf("MTR", 6) },
        ready: { serials: ["MTR-1", ...serialsOf("M45", 3)] }
      }),
      '"MTR-1" repeats across jobs'
    ],
    [
      "a serial that is an onHandTracked readableId",
      () => readyWith("ENC2048-SN-0031"),
      "inventory.onHandTracked"
    ],
    [
      "a serial that is a genealogy input readableId",
      () => readyWith(motor.production.genealogyInputs[0]!.readableId),
      "production.genealogyInputs"
    ],
    [
      "a serial that is the genealogy assembly serial",
      () => readyWith(motor.production.genealogyAssembly!.serial.readableId),
      "production.genealogyAssembly"
    ]
  ])("refuses %s", (_name, jobs, rule) => {
    const violations = violationsOn(withJobs(jobs()), "serials");
    expect(violations).toEqual([expect.stringContaining(rule)]);
  });

  it("accepts fractional tracked lots that sum to the opening stock", () => {
    const dataset = withLineFlow({
      inventory: {
        openingStock: motor.inventory.openingStock.map((stock) =>
          stock.item === "MAG-NDFB-38" && stock.shelf === "Magnet-Vault"
            ? { ...stock, qty: 0.3 }
            : stock
        ),
        onHandTracked: motor.inventory.onHandTracked.map((tracked) =>
          tracked.item === "MAG-NDFB-38"
            ? {
                ...tracked,
                shelf: "Magnet-Vault",
                entities: [
                  { readableId: "LOT-MAG38-2606", quantity: 0.1 },
                  { readableId: "LOT-MAG38-2607", quantity: 0.2 }
                ]
              }
            : tracked
        )
      }
    });
    expect(violationsOn(dataset, "entity quantities")).toEqual([]);
  });
});
