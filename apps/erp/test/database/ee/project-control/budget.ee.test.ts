// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @edition enterprise
// Runs against the local database; skipped without one. The budget check of a
// project charge: what counts as committed and actual, whose rows it reads,
// and what it refuses.

import {
  ACWP_PERIOD_NOT_CLOSED,
  buildAcwpExport,
  checkBudgetAvailability
} from "@carbon/ee/project-control.server";
import { describe, expect } from "vitest";
import { databaseTest } from "../../fixtures/local-database";
import {
  PROJECT_TEST_USER as USER,
  projectPostingFixture
} from "../../fixtures/project-posting";

type Fixture = Awaited<ReturnType<typeof projectPostingFixture>>;
/** The check reads no plan row in Enterprise; it has no use for a client. */
const noClient = {} as never;

/** Cost charged to one project's element: an open PO line, a pegged share of a
 *  planning group's PO line, and posted labor. */
async function addCost(
  f: Fixture,
  args: {
    projectId: string;
    elementId: string;
    purchase: number;
    pegged: number;
    labor: number;
  }
) {
  const { locationId, itemId } = await f.addStockedItem("part", {
    quantity: 1,
    unitCost: 1
  });
  const { planningGroupId } = await f.addPlanningGroup({
    locationId,
    members: [{ key: "member", identifier: "MEM" }]
  });
  // The supplier every other order of this company is from.
  await f.addPurchaseOrder("first", { locationId, lines: [] });
  const own = await purchaseLine(f, "own", {
    locationId,
    itemId,
    unitPrice: args.purchase,
    charge: args
  });
  const grouped = await purchaseLine(f, "grouped", {
    locationId,
    itemId,
    unitPrice: args.pegged,
    planningGroupId
  });
  await peg(f, {
    ...args,
    planningGroupId,
    locationId,
    itemId,
    supplyId: grouped.lineId,
    quantity: 1
  });
  await ledger(f, { ...args, costType: "Labor", amount: args.labor });
  return { locationId, itemId, planningGroupId, own, grouped };
}

async function purchaseLine(
  f: Fixture,
  key: string,
  args: {
    locationId: string;
    itemId: string;
    unitPrice: number;
    quantity?: number;
    received?: number;
    conversionFactor?: number;
    status?: "Draft" | "Closed" | "To Receive" | "Planned";
    charge?: { projectId: string; elementId: string };
    planningGroupId?: string;
  }
) {
  const { supplierId, supplierInteractionId } = await f.db
    .selectFrom("purchaseOrder")
    .select(["supplierId", "supplierInteractionId"])
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const purchaseOrderId = `${f.prefix}-po-${key}`;
  const lineId = `${f.prefix}-pol-${key}`;
  await f.db
    .insertInto("purchaseOrder")
    .values({
      id: purchaseOrderId,
      purchaseOrderId,
      status: args.status ?? "To Receive",
      supplierId,
      supplierInteractionId,
      currencyCode: "USD",
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
  await f.db
    .insertInto("purchaseOrderLine")
    .values({
      id: lineId,
      purchaseOrderId,
      purchaseOrderLineType: "Part",
      itemId: args.itemId,
      locationId: args.locationId,
      purchaseQuantity: args.quantity ?? 1,
      quantityReceived: args.received ?? 0,
      conversionFactor: args.conversionFactor ?? 1,
      supplierUnitPrice: args.unitPrice,
      projectId: args.charge?.projectId ?? null,
      projectElementId: args.charge?.elementId ?? null,
      planningGroupId: args.planningGroupId ?? null,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
  return { purchaseOrderId, lineId };
}

async function peg(
  f: Fixture,
  args: {
    planningGroupId: string;
    locationId: string;
    itemId: string;
    supplyId: string;
    projectId: string;
    elementId: string;
    quantity: number;
    state?: "Soft" | "Hard" | "Manual";
    superseded?: boolean;
  }
) {
  const state = args.state ?? "Soft";
  await f.db
    .insertInto("projectPeg")
    .values({
      planningGroupId: args.planningGroupId,
      itemId: args.itemId,
      locationId: args.locationId,
      supplyType: "Purchase Order Line",
      supplyId: args.supplyId,
      projectId: args.projectId,
      projectElementId: args.elementId,
      demandSourceType: "Project Material",
      demandSourceId: "demand",
      quantity: args.quantity,
      needDate: "2026-10-01",
      state,
      manualReason: state === "Manual" ? "Expedite" : null,
      hardenedAt: state === "Hard" ? "2026-10-01T00:00:00Z" : null,
      supersededAt: args.superseded ? "2026-10-01T00:00:00Z" : null,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
}

async function ledger(
  f: Fixture,
  args: {
    projectId: string;
    elementId: string;
    costType: "Labor" | "Material" | "Burden";
    amount: number;
    postingDate?: string;
  }
) {
  const poolId = `${f.prefix}-pool`;
  if (args.costType === "Burden") {
    await f.db
      .insertInto("indirectPool")
      .values({
        id: poolId,
        name: "Overhead",
        poolType: "Overhead",
        sequence: 1,
        baseType: "Direct Labor Dollars",
        companyId: f.companyId,
        createdBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
  await f.db
    .insertInto("projectLedger")
    .values({
      projectId: args.projectId,
      projectElementId: args.elementId,
      costType: args.costType,
      documentType: "Timesheet",
      documentId: "doc",
      postingDate: args.postingDate ?? "2026-10-15",
      quantity: 1,
      amount: args.amount,
      ...(args.costType === "Burden"
        ? {
            indirectPoolId: poolId,
            indirectRateType: "Provisional" as const,
            burdenFiscalYear: 2026
          }
        : {}),
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
}

/** Our Block project: its element `TP-1` has a budget of 10,000.00 and 9,000.00
 *  of cost (a 4,000 PO line, 2,000 of pegged group supply, 3,000 of labor),
 *  all on the element two levels below it that takes the charge. Another
 *  company holds a project and elements under the same ids, with cost on each. */
async function budgetFixture() {
  const [f, other] = [
    await projectPostingFixture(),
    await projectPostingFixture()
  ];
  const ids = {
    projectId: f.projectId,
    rootId: f.elementId,
    midId: `${f.prefix}-mid`,
    leafId: `${f.prefix}-leaf`
  };
  await other.db
    .insertInto("project")
    .values({
      id: ids.projectId,
      name: "Same id",
      status: "Released",
      budgetControl: "Block",
      companyId: other.companyId,
      createdBy: USER
    })
    .execute();
  for (const company of [f, other]) {
    if (company === other) {
      await element(company, ids.projectId, ids.rootId, null, "S-1", 1);
    }
    await element(company, ids.projectId, ids.midId, ids.rootId, "S-2", null);
    await element(company, ids.projectId, ids.leafId, ids.midId, "S-3", null);
  }
  await f.db
    .updateTable("project")
    .set({ budgetControl: "Block", ownerId: USER })
    .where("id", "=", ids.projectId)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .updateTable("projectElement")
    .set({ budget: 10000 })
    .where("id", "=", ids.rootId)
    .where("companyId", "=", f.companyId)
    .execute();
  const cost = await addCost(f, {
    projectId: ids.projectId,
    elementId: ids.leafId,
    purchase: 4000,
    pegged: 2000,
    labor: 3000
  });
  await addCost(other, {
    projectId: ids.projectId,
    elementId: ids.leafId,
    purchase: 500,
    pegged: 500,
    labor: 500
  });

  return {
    ...f,
    ...ids,
    fixture: f,
    cost,
    check: (
      amount: number,
      {
        source = "purchase",
        excludePurchaseOrderLineIds
      }: {
        source?: "purchase" | "timesheet";
        excludePurchaseOrderLineIds?: string[];
      } = {}
    ) =>
      checkBudgetAvailability(f.db, noClient, {
        companyId: f.companyId,
        source,
        charges: [
          {
            projectId: ids.projectId,
            projectElementId: ids.leafId,
            amount,
            excludePurchaseOrderLineIds
          }
        ]
      }),
    async cleanup() {
      await f.cleanup();
      await other.cleanup();
    }
  };
}

const element = (
  f: Fixture,
  projectId: string,
  id: string,
  parentId: string | null,
  readableId: string,
  budget: number | null
) =>
  f.db
    .insertInto("projectElement")
    .values({
      id,
      projectId,
      parentId,
      readableId: `${f.prefix}-${readableId}`,
      sequence: 1,
      type: "Task",
      name: readableId,
      stateId: f.state("todo"),
      budget,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();

async function withBudget(
  run: (f: Awaited<ReturnType<typeof budgetFixture>>) => Promise<void>
) {
  const f = await budgetFixture();
  try {
    await run(f);
  } finally {
    await f.cleanup();
  }
}

const OK = { status: "ok", overruns: [] };

describe("checkBudgetAvailability", () => {
  databaseTest(
    "blocks a purchase that takes the nearest budgeted element over, on this company's cost only",
    () =>
      withBudget(async (f) => {
        // 9,000.00 of cost: 1,000.00 fits exactly, a cent more does not.
        expect(await f.check(1000)).toEqual(OK);
        expect(await f.check(1500)).toEqual({
          status: "block",
          overruns: [
            {
              projectId: f.projectId,
              projectName: "Test project",
              elementId: f.rootId,
              readableId: "TP-1",
              elementName: "Design",
              budget: 10000,
              projected: 10500,
              overBy: 500,
              budgetControl: "Block",
              ownerId: USER
            }
          ]
        });
        expect((await f.check(1000.01)).status).toBe("block");
      })
  );

  databaseTest(
    "counts only what is still open and current, and no burden",
    () =>
      withBudget(async (f) => {
        const { locationId, itemId, planningGroupId } = f.cost;
        const charge = { projectId: f.projectId, elementId: f.leafId };
        const line = (
          key: string,
          rest: Omit<
            Parameters<typeof purchaseLine>[2],
            "locationId" | "itemId"
          >
        ) => purchaseLine(f.fixture, key, { locationId, itemId, ...rest });
        const pegOn = (supplyId: string, rest: object) =>
          peg(f.fixture, {
            ...charge,
            planningGroupId,
            locationId,
            itemId,
            supplyId,
            quantity: 1,
            ...rest
          });

        await line("draft", { unitPrice: 9999, status: "Draft", charge });
        await line("closed", { unitPrice: 9999, status: "Closed", charge });
        // Over-received: nothing is left to receive, and it frees nothing.
        await line("over", { unitPrice: 50, quantity: 2, received: 9, charge });
        // 10 of 100 received at 2.00: 180.00 is open.
        await line("part", {
          unitPrice: 2,
          quantity: 100,
          received: 10,
          charge
        });
        const groupLine = await line("group", {
          unitPrice: 30,
          conversionFactor: 5,
          planningGroupId,
          status: "Planned"
        });
        // 20 pegged pieces of a box of 5 at 30.00 a box: 120.00.
        await pegOn(groupLine.lineId, { quantity: 20, state: "Manual" });
        await pegOn(groupLine.lineId, { quantity: 9999, superseded: true });
        await pegOn(groupLine.lineId, { quantity: 9999, state: "Hard" });
        const draftGroupLine = await line("draft-group", {
          unitPrice: 9999,
          planningGroupId,
          status: "Draft"
        });
        await pegOn(draftGroupLine.lineId, {});
        await ledger(f.fixture, {
          ...charge,
          costType: "Burden",
          amount: 9999
        });
        // A credit counts: 100.00 of material taken back.
        await ledger(f.fixture, {
          ...charge,
          costType: "Material",
          amount: -100
        });

        // 9,000 + 180 + 120 − 100 = 9,200.
        expect(await f.check(800)).toEqual(OK);
        expect((await f.check(801)).overruns[0]).toMatchObject({
          projected: 10001,
          overBy: 1
        });
      })
  );

  databaseTest(
    "leaves out the lines a save replaces, its own and a group's",
    () =>
      withBudget(async (f) => {
        // 9,000 − 4,000 − 2,000 = 3,000 of cost is left.
        const excludePurchaseOrderLineIds = [
          f.cost.own.lineId,
          f.cost.grouped.lineId
        ];
        expect(await f.check(7000, { excludePurchaseOrderLineIds })).toEqual(
          OK
        );
        expect(
          (await f.check(7001, { excludePurchaseOrderLineIds })).overruns[0]
        ).toMatchObject({ projected: 10001 });
      })
  );

  databaseTest(
    "warns where the project only warns, or the charge is time, and stays within the tolerance",
    () =>
      withBudget(async (f) => {
        const project = (values: {
          budgetControl?: "Warn" | "None" | "Block";
          budgetTolerancePercent?: number;
        }) =>
          f.db
            .updateTable("project")
            .set(values)
            .where("id", "=", f.projectId)
            .where("companyId", "=", f.companyId)
            .execute();

        expect((await f.check(1500, { source: "timesheet" })).status).toBe(
          "warn"
        );
        await project({ budgetControl: "Warn" });
        expect((await f.check(1500)).status).toBe("warn");
        await project({ budgetControl: "None" });
        expect(await f.check(1500)).toEqual(OK);
        await project({ budgetControl: "Block", budgetTolerancePercent: 0.05 });
        expect(await f.check(1500)).toEqual(OK);
        expect((await f.check(1501)).status).toBe("block");
      })
  );

  databaseTest(
    "lets through a charge that adds no cost, or has no budget above it",
    () =>
      withBudget(async (f) => {
        await ledger(f.fixture, {
          projectId: f.projectId,
          elementId: f.leafId,
          costType: "Labor",
          amount: 50000
        });
        expect((await f.check(1)).status).toBe("block");
        expect(await f.check(0)).toEqual(OK);
        expect(await f.check(-500)).toEqual(OK);

        await f.db
          .updateTable("projectElement")
          .set({ budget: null })
          .where("id", "=", f.rootId)
          .where("companyId", "=", f.companyId)
          .execute();
        expect(await f.check(1)).toEqual(OK);
      })
  );
});

describe("buildAcwpExport", () => {
  databaseTest(
    "refuses an open period and exports a closed one's cost, burden marked",
    () =>
      withBudget(async (f) => {
        const period = (
          companyId = f.companyId,
          accountingPeriodId = `${f.prefix}-period`
        ) =>
          buildAcwpExport(f.db, noClient, {
            companyId,
            accountingPeriodId,
            projectId: f.projectId
          });
        await ledger(f.fixture, {
          projectId: f.projectId,
          elementId: f.leafId,
          costType: "Burden",
          amount: 600
        });

        expect(await period()).toEqual({
          data: null,
          error: { message: ACWP_PERIOD_NOT_CLOSED }
        });

        await f.db
          .updateTable("accountingPeriod")
          .set({ closeStatus: "Closed" })
          .where("id", "=", `${f.prefix}-period`)
          .execute();
        const result = await period();
        expect(result.data?.rows).toEqual([
          [
            "TP",
            `${f.prefix}-S-3`,
            "S-3",
            "",
            2099,
            1,
            "Labor",
            "Direct",
            1,
            3000
          ],
          [
            "TP",
            `${f.prefix}-S-3`,
            "S-3",
            "",
            2099,
            1,
            "Overhead",
            "Burden",
            "",
            600
          ]
        ]);
        await expect(period("another-company")).rejects.toThrow(
          "The accounting period could not be found"
        );
      })
  );
});
