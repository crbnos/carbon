// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The enable's inventory reset and re-cost keep project stock on its stripe
// (`calculateCOGS` relieves a stripe from its own layers only), and a
// project stock transfer after the cutover moves its re-costed cost at cost.

import { round } from "@carbon/database/precision";
import {
  enableWithStockAtTen,
  type UnbookedCompany,
  moveBeforeCutover,
  receiveFiveParts,
  createUnbookedCompany
} from "@e2e/helpers/accounting-activation";
import { USER, seed } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  buildCostLedgerRow,
  buildItemLedgerRow
} from "~/modules/shared/shared.service";

async function addProject(company: UnbookedCompany) {
  const project = await company.db
    .insertInto("project")
    .values({ name: "Stripe", companyId: company.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  return project.id;
}

/** Moves `quantity` parts from common stock to `projectId` at `cost`. A
 *  Payback names a borrow that is not there: only its type matters to the
 *  re-cost, so its foreign keys are not checked. */
async function transferToProject(
  company: UnbookedCompany,
  args: {
    projectId: string;
    quantity: number;
    cost: number;
    date: string;
    type?: "Transfer" | "Payback";
  }
) {
  const type = args.type ?? "Transfer";
  return seed({ db: fixtureDatabase(company.db) }, async (trx) => {
    if (type === "Payback") {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    }
    const transfer = await trx
      .insertInto("projectStockTransfer")
      .values({
        projectStockTransferId: `${company.prefix}-PST`,
        type,
        status: "Posted",
        fromProjectId: null,
        toProjectId: args.projectId,
        settlesBorrowId: type === "Payback" ? `${company.prefix}-borrow` : null,
        locationId: company.locationId,
        reason: "Test",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    const base = {
      postingDate: args.date,
      entryType: "Transfer" as const,
      documentType: "Project Transfer" as const,
      documentId: transfer.id,
      itemId: company.partId,
      locationId: company.locationId,
      storageUnitId: null,
      trackedEntityId: null,
      companyId: company.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("itemLedger")
      .values([
        buildItemLedgerRow({ ...base, quantity: -args.quantity }),
        buildItemLedgerRow({
          ...base,
          quantity: args.quantity,
          projectId: args.projectId
        })
      ])
      .execute();
    const layer = {
      entryType: "Transfer" as const,
      documentType: "Project Transfer" as const,
      documentId: transfer.id,
      itemId: company.partId,
      postingDate: args.date,
      trackedEntityId: null,
      companyId: company.companyId
    };
    await trx
      .insertInto("costLedger")
      .values(
        buildCostLedgerRow({
          ...layer,
          quantity: -args.quantity,
          cost: -args.cost
        })
      )
      .execute();
    await trx
      .insertInto("costLedger")
      .values(
        buildCostLedgerRow({
          ...layer,
          quantity: args.quantity,
          cost: args.cost,
          projectId: args.projectId
        })
      )
      .execute();
    return transfer.id;
  });
}

function openLayers(company: UnbookedCompany) {
  return (
    company.db
      .selectFrom("costLedger")
      .select([
        "projectId",
        sql<number>`sum("remainingQuantity")`.as("remaining"),
        sql<number>`sum("cost" * "remainingQuantity" / "quantity")`.as("value")
      ])
      .where("companyId", "=", company.companyId)
      .where("remainingQuantity", ">", 0)
      .where("adjustment", "=", false)
      .groupBy("projectId")
      // The project's stripe first, then common stock.
      .orderBy(sql`"projectId" IS NULL`)
      .execute()
      .then((rows) =>
        rows.map((row) => ({
          projectId: row.projectId,
          remaining: Number(row.remaining),
          value: round(Number(row.value))
        }))
      )
  );
}

test("the inventory reset opens project stock on its own stripe", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  const projectId = await addProject(company);
  await transferToProject(company, {
    projectId,
    quantity: 3,
    cost: 24,
    date: company.today
  });
  await moveBeforeCutover(company);

  await enableWithStockAtTen(company);

  // 10 on hand at 10.00: 3 on the project's stripe, 7 in common stock.
  expect(await openLayers(company)).toEqual([
    { projectId, remaining: 3, value: 30 },
    { projectId: null, remaining: 7, value: 70 }
  ]);
});

test("a project stock transfer after the cutover is re-costed at cost, with no journal", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const projectId = await addProject(company);
  // Posted after the cutover from the first receipt's layer, at 8.00.
  const transferId = await transferToProject(company, {
    projectId,
    quantity: 3,
    cost: 24,
    date: company.today
  });

  await enableWithStockAtTen(company);

  // The opening layer is 10 at 10.00, so the 3 drawn cost 30.00, and the
  // layer they opened on the stripe holds 30.00.
  const rows = await db
    .selectFrom("costLedger")
    .select(["projectId", "quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", transferId)
    .orderBy("quantity")
    .execute();
  expect(
    rows.map((row) => [row.projectId, Number(row.quantity), Number(row.cost)])
  ).toEqual([
    [null, -3, -30],
    [projectId, 3, 30]
  ]);
  expect(await openLayers(company)).toEqual([
    { projectId, remaining: 3, value: 30 },
    { projectId: null, remaining: 7, value: 70 }
  ]);
  const recost = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("description", "=", "Cutover recost")
    .execute();
  expect(recost).toEqual([]);
});

test("the enable refuses a payback after the cutover whose cost the re-cost changes, and names it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const projectId = await addProject(company);
  // Posted after the cutover from the first receipt's layer, at 8.00;
  // against the opening layer at 10.00 its cost changes.
  await transferToProject(company, {
    projectId,
    quantity: 3,
    cost: 24,
    date: company.today,
    type: "Payback"
  });

  await expect(enableWithStockAtTen(company)).rejects.toThrow(
    new RegExp(`${company.prefix}-PST.*${company.today}`)
  );
  // Nothing was written: the company still has no cutover.
  const settings = await db
    .selectFrom("companySettings")
    .select("accountingCutoverDate")
    .where("id", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(settings.accountingCutoverDate).toBeNull();
});
