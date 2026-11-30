// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Which companies a scheduled job runs for. Both read every company, so each
// case asks about the test's own.
import type { KyselyDatabase } from "@carbon/database/client";
import { type Company, stampCutover, USER } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { companiesWithPlanningWork } from "@packages/jobs/src/inngest/functions/scheduled/mrp-companies";
import { companiesToPropose } from "@packages/jobs/src/inngest/functions/scheduled/revenue-recognition-proposal";
import { type Insertable, sql, type Transaction } from "kysely";

type Table = keyof KyselyDatabase & string;
type Row = { [T in Table]: [T, Partial<Insertable<KyselyDatabase[T]>>] }[Table];

/** Whether a run would plan for `f`'s company with these rows, which are
 *  rolled back after. */
async function isPlanned(company: Company, rows: Row[]): Promise<boolean> {
  const rollback = new Error("rolled back");
  let planned = false;
  await fixtureDatabase(company.db)
    .transaction()
    .execute(async (trx: Transaction<KyselyDatabase>) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      // The fixture's items bring their own planning rows.
      await trx
        .deleteFrom("itemPlanning")
        .where("companyId", "=", company.companyId)
        .execute();
      for (const [table, row] of rows) {
        await trx
          .insertInto(table)
          .values({ companyId: company.companyId, ...row } as never)
          .execute();
      }
      planned = (await companiesWithPlanningWork(trx)).has(company.companyId);
      throw rollback;
    })
    .catch((error) => {
      if (error !== rollback) throw error;
    });
  return planned;
}

test("MRP plans for a company a run could change something for", async ({
  company
}) => {
  const by = { createdBy: USER };
  const at = { itemId: company.partId, locationId: company.locationId };
  const cell = { ...at, periodId: "week", ...by, updatedBy: USER };
  const planning = { ...at, ...by };
  const job = {
    id: `${company.prefix}-job`,
    jobId: "J-1",
    ...at,
    unitOfMeasureCode: "EA",
    ...by
  };
  const orderedJob = {
    ...job,
    itemId: company.assemblyId,
    status: "Ready" as const,
    salesOrderId: "so"
  };
  const salesOrder = (status: string): Row[] => [
    [
      "salesOrder",
      {
        id: `${company.prefix}-so`,
        salesOrderId: "SO-1",
        customerId: company.customerId,
        currencyCode: "USD",
        status,
        ...by
      } as never
    ],
    [
      "salesOrderLine",
      {
        salesOrderId: `${company.prefix}-so`,
        salesOrderLineType: "Part",
        itemId: company.partId,
        saleQuantity: 1,
        ...by
      }
    ]
  ];
  const purchaseOrder = (status: string): Row[] => [
    [
      "purchaseOrder",
      {
        id: `${company.prefix}-po`,
        purchaseOrderId: "PO-1",
        supplierId: company.supplierId,
        supplierInteractionId: "x",
        status,
        ...by
      } as never
    ],
    ["purchaseOrderDelivery", { id: `${company.prefix}-po` }],
    [
      "purchaseOrderLine",
      {
        purchaseOrderId: `${company.prefix}-po`,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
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
            id: `${company.prefix}-jmm`,
            jobId: orderedJob.id,
            itemId: company.assemblyId,
            ...by
          } as never
        ],
        [
          "jobMaterial",
          {
            jobId: orderedJob.id,
            jobMakeMethodId: `${company.prefix}-jmm`,
            itemId: company.partId,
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
            itemId: company.partId,
            periodId: "week",
            sourceType: "Demand Projection",
            demandProjectionId: "dp",
            parentItemId: company.assemblyId,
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
      [["itemPlanning", { ...planning, reorderingPolicy: "Maximum Quantity" }]]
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
              id: `${company.prefix}-p`,
              name: "Project",
              status,
              locationId: company.locationId,
              ...by
            } as never
          ],
          [
            "projectState",
            {
              id: `${company.prefix}-ps`,
              name: "Started",
              group: "Started",
              color: "red",
              ...by
            } as never
          ],
          [
            "projectElement",
            {
              id: `${company.prefix}-pe`,
              projectId: `${company.prefix}-p`,
              type: "Task",
              name: "Task",
              stateId: `${company.prefix}-ps`,
              ...by
            } as never
          ],
          [
            "projectElementMaterial",
            {
              projectId: `${company.prefix}-p`,
              projectElementId: `${company.prefix}-pe`,
              itemId: company.partId,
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
    expect(await isPlanned(company, rows), what).toBe(planned);
  }
});

test("revenue recognition is proposed only for a company with an accounting cutover", async ({
  company: accounting,
  otherCompany,
  db
}) => {
  await stampCutover(accounting);
  const proposed = await companiesToPropose(db).execute();
  const ids = proposed.map((company) => company.id);
  expect(ids).toContain(accounting.companyId);
  expect(ids).not.toContain(otherCompany.companyId);
  expect(new Set(ids).size).toBe(ids.length);
});
