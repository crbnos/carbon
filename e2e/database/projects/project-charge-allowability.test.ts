// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seed } from "@e2e/helpers/company";
import { type Db, fixtureDatabase } from "@e2e/helpers/database";
import { handlesOf } from "@e2e/helpers/handles";
import {
  type ProjectCompany,
  createProjectCompany
} from "@e2e/helpers/project";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  postChargeTransaction,
  postReimbursementTransaction
} from "~/modules/accounting/accounting.service";
import { postPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A travel account and an Expressly Unallowable entertainment account. */
async function createAllowability(db: Db) {
  const f = await createProjectCompany(db, { costTreatment: "Contract" });
  await f.db
    .insertInto("account")
    .values(
      (
        [
          ["card", "Card liability", "Liability", "Allowable"],
          ["reimb-payable", "Reimbursements payable", "Liability", "Allowable"],
          ["travel", "Travel", "Expense", "Allowable"],
          ["entertainment", "Entertainment", "Expense", "Expressly Unallowable"]
        ] as const
      ).map(([key, name, accountClass, allowability]) => ({
        id: f.account(key),
        name,
        class: accountClass,
        incomeBalance:
          accountClass === "Expense"
            ? ("Income Statement" as const)
            : ("Balance Sheet" as const),
        allowability,
        companyGroupId: f.groupId,
        createdBy: "system"
      }))
    )
    .execute();
  return f;
}

/** The project's ledger rows, as [amount, unallowable], largest first. */
async function ledgerFlags(f: ProjectCompany) {
  const rows = await f.db
    .selectFrom("projectLedger")
    .select(["amount", "unallowable"])
    .where("companyId", "=", f.companyId)
    .where("projectId", "=", f.projectId)
    .orderBy("amount", "desc")
    .execute();
  return rows.map((row) => [Number(row.amount), row.unallowable]);
}

test("a card charge line on an Expressly Unallowable account makes its ledger row unallowable", async ({
  db
}) => {
  const allowability = await createAllowability(db);
  const chargeId = `${allowability.prefix}-charge`;
  await seed(allowability, async (trx) => {
    await trx
      .insertInto("charge")
      .values({
        id: chargeId,
        chargeId: `${allowability.prefix}-CH`,
        type: "Charge",
        status: "Draft",
        cardAccountId: allowability.account("card"),
        transactionDate: "2026-09-11",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 80,
        companyId: allowability.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("chargeLine")
      .values(
        (
          [
            ["entertainment", 50],
            ["travel", 30]
          ] as const
        ).map(([key, amount], sequence) => ({
          id: `${chargeId}-${sequence}`,
          chargeId,
          accountId: allowability.account(key),
          projectId: allowability.projectId,
          projectElementId: allowability.elementId,
          description: key,
          amount,
          sequence,
          companyId: allowability.companyId,
          createdBy: "system"
        }))
      )
      .execute();
  });

  await postChargeTransaction(allowability.db, {
    type: "post",
    chargeId,
    companyId: allowability.companyId,
    userId: "system"
  });

  expect(await ledgerFlags(allowability)).toEqual([
    [50, true],
    [30, false]
  ]);
});

test("a reimbursement line on an Expressly Unallowable account makes its ledger row unallowable", async ({
  db
}) => {
  const allowability = await createAllowability(db);
  const reimbursementId = `${allowability.prefix}-reimbursement`;
  const employeeTypeId = `${allowability.prefix}-employee-type`;
  await seed({ db: fixtureDatabase(allowability.db) }, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: "Employee",
        companyId: allowability.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: "system",
        companyId: allowability.companyId,
        employeeTypeId,
        active: true
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    await trx
      .updateTable("accountDefault")
      .set({
        employeeReimbursementsPayableAccount:
          allowability.account("reimb-payable")
      })
      .where("companyId", "=", allowability.companyId)
      .execute();
    await trx
      .insertInto("reimbursement")
      .values({
        id: reimbursementId,
        reimbursementId: `${allowability.prefix}-RB`,
        employeeId: "system",
        status: "Draft",
        reimbursementDate: "2026-09-11",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 100,
        companyId: allowability.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("reimbursementLine")
      .values(
        (
          [
            ["entertainment", 25],
            ["travel", 75]
          ] as const
        ).map(([key, amount], sequence) => ({
          id: `${reimbursementId}-${sequence}`,
          reimbursementId,
          accountId: allowability.account(key),
          projectId: allowability.projectId,
          projectElementId: allowability.elementId,
          description: key,
          amount,
          sequence,
          companyId: allowability.companyId,
          createdBy: "system"
        }))
      )
      .execute();
  });

  await postReimbursementTransaction(allowability.db, {
    type: "post",
    reimbursementId,
    companyId: allowability.companyId,
    userId: "system"
  });

  expect(await ledgerFlags(allowability)).toEqual([
    [75, false],
    [25, true]
  ]);
});

test("a G/L Account invoice line on an Expressly Unallowable account makes its ledger row unallowable", async ({
  db
}) => {
  const allowability = await createAllowability(db);
  const { locationId } = await allowability.addStockedItem("filler", {
    quantity: 1,
    unitCost: 1
  });
  const po = await allowability.addPurchaseOrder("a", {
    locationId,
    lines: []
  });
  const invoice = await allowability.addPurchaseInvoice("a", {
    supplierId: po.supplierId,
    lines: [
      {
        invoiceLineType: "G/L Account",
        accountId: allowability.account("entertainment"),
        quantity: 1,
        unitPrice: 60,
        locationId,
        charged: true
      },
      {
        invoiceLineType: "G/L Account",
        accountId: allowability.account("travel"),
        quantity: 1,
        unitPrice: 40,
        locationId,
        charged: true
      }
    ]
  });

  const posted = await invokePosting(
    handlesOf(allowability.ctx),
    "post-purchase-invoice",
    { invoiceId: invoice.invoiceId },
    postPurchaseInvoice
  );
  expect(posted.error).toBeNull();

  expect(await ledgerFlags(allowability)).toEqual([
    [60, true],
    [40, false]
  ]);
});
