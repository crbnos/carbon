// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An outside processing receipt debits WIP under the receipt, with its
// purchase order line in the reference. The cutover opens a job's WIP as its
// own item, so that item must hold the job's receipts too: the enable
// supersedes the receipt's journal, and after it the job's completion and
// close read WIP from the opening line alone.

import {
  getMigrationClearing,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import {
  type UnbookedCompany,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A completed job whose supplier's 50.00 was received before the cutover:
 *  a Provisional receipt journal, Dr WIP 50 under the receipt with the
 *  purchase order line in the reference. */
async function outsideReceiptBeforeCutover(company: UnbookedCompany) {
  const jobId = `${company.prefix}-job`;
  const purchaseOrderId = `${company.prefix}-po`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: "J-OSP",
        itemId: company.partId,
        quantity: 10,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        status: "Completed",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-OSP",
        purchaseOrderType: "Outside Processing",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        jobId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Invoice",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const line = await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 10,
        quantityReceived: 10,
        receivedComplete: true,
        supplierUnitPrice: 5,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        jobId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: `${company.prefix}-JE-RCV`,
        description: "Purchase Receipt",
        postingDate: company.beforeCutover,
        sourceType: "Purchase Receipt",
        status: "Provisional",
        accountingPeriodId: null,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const receiptLine = {
      journalId: journal.id,
      quantity: 10,
      documentType: "Receipt" as const,
      documentId: `${company.prefix}-receipt`,
      documentLineReference: `receipt:${line.id}`,
      companyId: company.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("journalLine")
      .values([
        {
          ...receiptLine,
          accountId: company.account("wip"),
          description: "WIP Account",
          amount: 50,
          journalLineReference: `${company.prefix}-rcv-wip`
        },
        {
          ...receiptLine,
          accountId: company.account("inventory"),
          description: "Inventory",
          amount: -50,
          journalLineReference: `${company.prefix}-rcv-other`
        }
      ])
      .execute();
  });
  return jobId;
}

async function jobWipBalance(company: UnbookedCompany, jobId: string) {
  const { rows } = await sql<{ balance: number }>`
    SELECT job_wip_balance(${jobId}, ${company.companyId}) AS balance
  `.execute(company.db);
  return rows[0]!.balance;
}

test("a job's outside processing receipt before the cutover opens in the job's WIP item", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const jobId = await outsideReceiptBeforeCutover(company);
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("wip"), debit: 50, credit: 0 },
      { accountId: company.account("retained-earnings"), debit: 0, credit: 50 }
    ]
  });
  const clearing = await getMigrationClearing(db, args);
  expect(
    clearing.items
      .filter((item) => item.accountId === company.account("wip"))
      .map((item) => [item.documentId, item.amount])
  ).toEqual([[jobId, 50]]);
  expect(clearing.total).toBe(0);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );

  // The receipt's journal is Superseded; the job's opening line holds
  // the 50 its close will write off.
  expect(await jobWipBalance(company, jobId)).toBe(50);
});
