// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Finalizing a purchase order checks its project lines against the project's
// budget: the only budget gate an API caller meets.

import { expectOk, expectRefusal, valueIn } from "@carbon/testing/result";
import { seed } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { finalizePurchaseOrderAndNotify } from "~/modules/purchasing/purchasing.server";

/** The buyer's order of 5 × 8 = 40, planned for a project element that has
 *  cost 60 so far. The order needs approval, where a finalize that passes the
 *  budget stops. */
async function planProjectOrder(
  db: Db,
  { budgetControl, budget }: { budgetControl: "Block" | "Warn"; budget: number }
) {
  const buyer = await createBuyer(db, { approver: null });
  const { companyId, ids } = buyer;
  const projectId = `${companyId}-project`;
  const projectElementId = `${companyId}-element`;
  const stateId = `${companyId}-todo`;
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("project")
      .values({
        id: projectId,
        name: "Test project",
        identifier: "TP",
        status: "Released",
        budgetControl,
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("projectState")
      .values({
        id: stateId,
        name: "Todo",
        group: "Unstarted",
        color: "#000000",
        sortOrder: 0,
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("projectElement")
      .values({
        id: projectElementId,
        projectId,
        readableId: "TP-1",
        sequence: 1,
        type: "Task",
        name: "Design",
        stateId,
        budget,
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("projectLedger")
      .values({
        projectId,
        projectElementId,
        costType: "Labor",
        documentType: "Timesheet",
        documentId: "timesheet",
        postingDate: "2026-10-15",
        quantity: 1,
        amount: 60,
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .updateTable("purchaseOrderLine")
      .set({ projectId, projectElementId })
      .where("purchaseOrderId", "=", ids.order)
      .execute();
    await trx
      .updateTable("purchaseOrder")
      .set({ status: "Planned" })
      .where("id", "=", ids.order)
      .execute();
  });
  return {
    ...buyer,
    finalize: () =>
      finalizePurchaseOrderAndNotify(buyer.contextAs("system"), {
        purchaseOrderId: ids.order
      })
  };
}

test("finalizing an order that takes a Block project over its budget is refused", async ({
  db
}) => {
  const f = await planProjectOrder(db, { budgetControl: "Block", budget: 99 });

  const result = await f.finalize();

  expect(valueIn(result)).toBeNull();
  expect(expectRefusal(result)).toMatchObject({
    category: "rule",
    message: expect.stringContaining("TP-1")
  });
  expect(await f.order()).toEqual({ status: "Planned" });
  expect(await f.requests()).toEqual([]);
});

test("a planned order's own saved commitment is left out of its check", async ({
  db
}) => {
  // 60 of cost + this order's 40 = 100. Counted twice it would be 140.
  const f = await planProjectOrder(db, {
    budgetControl: "Block",
    budget: 100
  });

  expect(expectOk(await f.finalize())).toEqual({
    purchaseOrderId: f.ids.order,
    needsApproval: true,
    budgetWarning: null
  });
  expect(await f.order()).toEqual({ status: "Needs Approval" });
});

test("finalizing an order that takes a Warn project over its budget goes on and says so", async ({
  db
}) => {
  const f = await planProjectOrder(db, { budgetControl: "Warn", budget: 99 });

  expect(expectOk(await f.finalize())).toEqual({
    purchaseOrderId: f.ids.order,
    needsApproval: true,
    budgetWarning: expect.stringContaining("TP-1")
  });
  expect(await f.order()).toEqual({ status: "Needs Approval" });
});
