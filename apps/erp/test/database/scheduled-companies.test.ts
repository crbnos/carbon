// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Which companies a scheduled job runs for. Both read every company, so each
// case asks about the test's own.
import type { KyselyDatabase } from "@carbon/database/client";
import { type Insertable, sql, type Transaction } from "kysely";
import { expect } from "vitest";
import { companiesWithPlanningWork } from "@packages/jobs/src/inngest/functions/scheduled/mrp-companies";
import { companiesToPropose } from "@packages/jobs/src/inngest/functions/scheduled/revenue-recognition-proposal";
import {
  alwaysPostFixture,
  type Fixture,
  stampCutover,
  USER
} from "./fixtures/always-post";
import { databaseTest } from "./fixtures/local-database";

type Table = keyof KyselyDatabase & string;
type Row = { [T in Table]: [T, Partial<Insertable<KyselyDatabase[T]>>] }[Table];

/** Whether a run would plan for `f`'s company with these rows, which are
 *  rolled back after. */
async function isPlanned(f: Fixture, rows: Row[]): Promise<boolean> {
  const rollback = new Error("rolled back");
  let planned = false;
  await f.db
    .transaction()
    .execute(async (trx: Transaction<KyselyDatabase>) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      // The fixture's items bring their own planning rows.
      await trx
        .deleteFrom("itemPlanning")
        .where("companyId", "=", f.companyId)
        .execute();
      for (const [table, row] of rows) {
        await trx
          .insertInto(table)
          .values({ companyId: f.companyId, ...row } as never)
          .execute();
      }
      planned = (await companiesWithPlanningWork(trx)).has(f.companyId);
      throw rollback;
    })
    .catch((error) => {
      if (error !== rollback) throw error;
    });
  return planned;
}

databaseTest(
  "MRP plans for a company a run could change something for",
  async () => {
    const f = await alwaysPostFixture();
    try {
      const by = { createdBy: USER };
      const at = { itemId: f.partId, locationId: f.locationId };
      const cell = { ...at, periodId: "week", ...by, updatedBy: USER };
      const planning = { ...at, ...by };
      const job = {
        id: `${f.prefix}-job`,
        jobId: "J-1",
        ...at,
        unitOfMeasureCode: "EA",
        ...by
      };
      const orderedJob = {
        ...job,
        itemId: f.assemblyId,
        status: "Ready" as const,
        salesOrderId: "so"
      };
      const salesOrder = (status: string): Row[] => [
        [
          "salesOrder",
          {
            id: `${f.prefix}-so`,
            salesOrderId: "SO-1",
            customerId: f.customerId,
            currencyCode: "USD",
            status,
            ...by
          } as never
        ],
        [
          "salesOrderLine",
          {
            salesOrderId: `${f.prefix}-so`,
            salesOrderLineType: "Part",
            itemId: f.partId,
            saleQuantity: 1,
            ...by
          }
        ]
      ];
      const purchaseOrder = (status: string): Row[] => [
        [
          "purchaseOrder",
          {
            id: `${f.prefix}-po`,
            purchaseOrderId: "PO-1",
            supplierId: f.supplierId,
            supplierInteractionId: "x",
            status,
            ...by
          } as never
        ],
        ["purchaseOrderDelivery", { id: `${f.prefix}-po` }],
        [
          "purchaseOrderLine",
          {
            purchaseOrderId: `${f.prefix}-po`,
            purchaseOrderLineType: "Part",
            itemId: f.partId,
            purchaseQuantity: 1,
            ...by
          }
        ]
      ];
      const plannedOrder = (row: object): Row => [
        "plannedOrder",
        {
          ...at,
          orderType: "Make",
          quantity: 1,
          dueDate: "2298-01-05",
          releaseDate: "2298-01-01",
          periodId: "week",
          ...by,
          ...row
        } as never
      ];
      const borrow = (status: string): Row => [
        "projectBorrow",
        {
          ...at,
          borrowerProjectId: "p1",
          lenderProjectId: "p2",
          quantity: 1,
          borrowedUnitCost: 1,
          paybackDueDate: "2298-01-05",
          projectStockTransferLineId: "x",
          status,
          ...by
        } as never
      ];
      const stock = (quantityOnHand: number, quantityNonNettable = 0): Row => [
        "itemStockQuantities",
        { ...at, quantityOnHand, quantityNonNettable }
      ];

      const cases: [boolean, string, Row[]][] = [
        [false, "nothing", []],
        [true, "an open sales order", salesOrder("To Ship")],
        [false, "a draft sales order", salesOrder("Draft")],
        [true, "an open purchase order", purchaseOrder("To Receive")],
        [false, "a closed purchase order", purchaseOrder("Closed")],
        [true, "an open job", [["job", { ...job, status: "Ready" }]]],
        [false, "a finished job", [["job", { ...job, status: "Completed" }]]],
        // A job for a sales order is that order's supply, not open production.
        [false, "a job for a sales order", [["job", orderedJob]]],
        [
          true,
          "what a job for a sales order picks",
          [
            ["job", orderedJob],
            [
              "jobMakeMethod",
              {
                id: `${f.prefix}-jmm`,
                jobId: orderedJob.id,
                itemId: f.assemblyId,
                ...by
              } as never
            ],
            [
              "jobMaterial",
              {
                jobId: orderedJob.id,
                jobMakeMethodId: `${f.prefix}-jmm`,
                itemId: f.partId,
                description: "Part",
                quantity: 1,
                methodType: "Pull from Inventory",
                ...by
              } as never
            ]
          ]
        ],
        [true, "a demand projection", [["demandProjection", cell]]],
        [true, "a supply forecast", [["supplyForecast", cell]]],
        [
          true,
          "a forecast's source",
          [
            [
              "demandForecastSource",
              {
                itemId: f.partId,
                periodId: "week",
                sourceType: "Demand Projection",
                demandProjectionId: "dp",
                parentItemId: f.assemblyId,
                quantity: 1
              } as never
            ]
          ]
        ],
        [
          true,
          "a forecast a run wrote",
          [["demandForecast", { ...cell, forecastMethod: "mrp" } as never]]
        ],
        [
          false,
          "a forecast a run did not write",
          [["demandForecast", { ...cell, forecastMethod: "manual" } as never]]
        ],
        ...(["demandActual", "supplyActual"] as const).flatMap(
          (table): [boolean, string, Row[]][] => {
            const sourceType =
              table === "demandActual" ? "Sales Order" : "Purchase Order";
            return [0, 1].map((actualQuantity) => [
              actualQuantity > 0,
              `${table} of ${actualQuantity}`,
              [[table, { ...cell, sourceType, actualQuantity } as never]]
            ]);
          }
        ),
        [
          true,
          "a worklist to clear",
          [
            [
              "planningAction",
              {
                ...at,
                periodId: "week",
                type: "Order",
                suggestedQuantity: 1,
                suggestedDate: "2298-01-01",
                horizonDate: "2298-01-01",
                ...by
              }
            ]
          ]
        ],
        [true, "a planned order", [plannedOrder({})]],
        [
          true,
          "a firm planned order",
          [plannedOrder({ status: "Firm", firmedBy: USER })]
        ],
        [
          false,
          "a converted planned order",
          [plannedOrder({ status: "Converted", jobId: "j" })]
        ],
        [
          true,
          "a reserve, whatever the policy",
          [["itemPlanning", { ...planning, minimumReserveQuantity: 1 }]]
        ],
        [
          true,
          "a demand-based item with safety stock",
          [
            [
              "itemPlanning",
              {
                ...planning,
                reorderingPolicy: "Demand-Based Reorder",
                demandAccumulationSafetyStock: 1
              }
            ]
          ]
        ],
        ...(
          [
            ["Fixed Reorder Quantity", true],
            ["Maximum Quantity", true],
            ["Demand-Based Reorder", false],
            ["Manual Reorder", false]
          ] as const
        ).map(([reorderingPolicy, planned]): [boolean, string, Row[]] => [
          planned,
          `a reorder point under ${reorderingPolicy}`,
          [["itemPlanning", { ...planning, reorderingPolicy, reorderPoint: 1 }]]
        ]),
        [
          false,
          "a reordered item with no reorder point",
          [
            [
              "itemPlanning",
              { ...planning, reorderingPolicy: "Maximum Quantity" }
            ]
          ]
        ],
        [true, "negative stock", [stock(-1)]],
        [true, "stock it cannot plan with", [stock(5, 6)]],
        [false, "no stock", [stock(0)]],
        ...(["Released", "Draft"] as const).map(
          (status): [boolean, string, Row[]] => [
            status === "Released",
            `the materials of a ${status} project`,
            [
              [
                "project",
                {
                  id: `${f.prefix}-p`,
                  name: "Project",
                  status,
                  locationId: f.locationId,
                  ...by
                } as never
              ],
              [
                "projectState",
                {
                  id: `${f.prefix}-ps`,
                  name: "Started",
                  group: "Started",
                  color: "red",
                  ...by
                } as never
              ],
              [
                "projectElement",
                {
                  id: `${f.prefix}-pe`,
                  projectId: `${f.prefix}-p`,
                  type: "Task",
                  name: "Task",
                  stateId: `${f.prefix}-ps`,
                  ...by
                } as never
              ],
              [
                "projectElementMaterial",
                {
                  projectId: `${f.prefix}-p`,
                  projectElementId: `${f.prefix}-pe`,
                  itemId: f.partId,
                  quantity: 1,
                  methodType: "Pull from Inventory",
                  ...by
                } as never
              ]
            ]
          ]
        ),
        [true, "an open borrow", [borrow("Open")]],
        [false, "a borrow paid back", [borrow("Paid Back")]]
      ];
      for (const [planned, what, rows] of cases) {
        expect(await isPlanned(f, rows), what).toBe(planned);
      }
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "revenue recognition is proposed only for a company with an accounting cutover",
  async () => {
    const [accounting, operations] = await Promise.all([
      alwaysPostFixture(),
      alwaysPostFixture()
    ]);
    try {
      await stampCutover(accounting);
      const proposed = await companiesToPropose(accounting.db).execute();
      const ids = proposed.map((company) => company.id);
      expect(ids).toContain(accounting.companyId);
      expect(ids).not.toContain(operations.companyId);
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      await accounting.cleanup();
      await operations.cleanup();
    }
  }
);
