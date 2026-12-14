// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the cutover itself changes for documents already posted, against the
// live database. A shipment, a purchase invoice or a reimbursement posted as
// Provisional and dated before a cutover the company then gets refuses its
// void (the receipt, sales invoice and charge are covered by
// activate-accounting/pre-cutover-voids.test.ts). And a posting that read
// Provisional before its transaction refuses when the cutover lands before it
// writes.

import { getActivationReadiness } from "@carbon/database/accounting-cutover-reads";
import {
  assertPostingStatusUnchanged,
  POSTING_STATUS_CHANGED_ERROR
} from "@carbon/database/journal-posting-status";
import { datetime } from "@carbon/utils/datetime";
import {
  type Company,
  newJournals,
  stampCutover,
  seedBatch
} from "@tests/helpers/company";
import {
  postSuppliesInvoice,
  shipSalesOrder,
  stockPart
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { createReimbursement } from "@tests/helpers/reimbursement";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postReimbursementTransaction } from "~/modules/accounting/accounting.service";
import { postShipment } from "~/modules/inventory/inventory.service";
import { postPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import {
  INVENTORY_VOID_BEFORE_CUTOVER_ERROR,
  PURCHASE_INVOICE_VOID_BEFORE_CUTOVER_ERROR,
  REIMBURSEMENT_VOID_BEFORE_CUTOVER_ERROR,
  invokePosting
} from "~/modules/shared/shared.service";

/** Re-dates every posted row of the company to the day before the cutover,
 *  as if it had been posted then. */
async function moveBeforeCutover(company: Company) {
  await seedBatch(company, async (trx) => {
    for (const table of [
      "journal",
      "itemLedger",
      "costLedger",
      "shipment",
      "purchaseInvoice"
    ] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: company.beforeCutover })
        .where("companyId", "=", company.companyId)
        .execute();
    }
  });
}

test("a shipment dated before the cutover refuses its void", async ({
  company,
  db
}) => {
  await stockPart(company, 10);
  const shipmentId = await shipSalesOrder(company);
  await moveBeforeCutover(company);
  await stampCutover(company);

  const voids = await newJournals(company, async () => {
    const result = await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      {
        type: "void",
        shipmentId
      },
      postShipment
    );
    expect(result.error?.message).toBe(INVENTORY_VOID_BEFORE_CUTOVER_ERROR);
  });
  expect(voids).toEqual([]);
  const shipment = await db
    .selectFrom("shipment")
    .select("status")
    .where("id", "=", shipmentId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(shipment.status).toBe("Posted");
});

test("a purchase invoice dated before the cutover refuses its void", async ({
  company,
  db
}) => {
  const invoiceId = await postSuppliesInvoice(company);
  await moveBeforeCutover(company);
  await stampCutover(company);
  const status = async () =>
    (
      await db
        .selectFrom("purchaseInvoice")
        .select("status")
        .where("id", "=", invoiceId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).status;
  const before = await status();
  expect(before).not.toBe("Voided");

  const voids = await newJournals(company, async () => {
    const result = await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      {
        type: "void",
        invoiceId
      },
      postPurchaseInvoice
    );
    expect(result.error?.message).toBe(
      PURCHASE_INVOICE_VOID_BEFORE_CUTOVER_ERROR
    );
  });
  expect(voids).toEqual([]);
  expect(await status()).toBe(before);
});

test("a reimbursement dated before the cutover refuses its void", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  const cutover = datetime.today("America/New_York").set({ day: 1 });
  // A company with no cutover posts the reimbursement, dated the day
  // before the cutover it gets later.
  await reimbursement.db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", reimbursement.companyId)
    .execute();
  await reimbursement.db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  await reimbursement.db
    .updateTable("reimbursement")
    .set({ reimbursementDate: cutover.subtract({ days: 1 }).toString() })
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  const posted = await postReimbursementTransaction(
    reimbursement.db,
    reimbursement.args
  );
  const journal = await reimbursement.db
    .selectFrom("journal")
    .select("status")
    .where("id", "=", posted.journalId!)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  expect(journal.status).toBe("Provisional");

  await reimbursement.db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: cutover.toString() })
    .where("id", "=", reimbursement.companyId)
    .execute();
  await expect(
    postReimbursementTransaction(reimbursement.db, {
      ...reimbursement.args,
      type: "void"
    })
  ).rejects.toThrow(REIMBURSEMENT_VOID_BEFORE_CUTOVER_ERROR);

  const header = await reimbursement.db
    .selectFrom("reimbursement")
    .select(["status", "voidedAt"])
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  expect(header).toEqual({ status: "Posted", voidedAt: null });
  const journals = await reimbursement.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  expect(journals).toHaveLength(1);
});

test("a posting that read Provisional refuses once the cutover lands in its transaction", async ({
  company,
  transaction: { db }
}) => {
  await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(db);
  // Before the cutover the status a posting read still holds.
  await expect(
    assertPostingStatusUnchanged(db, company.companyId, "Provisional")
  ).resolves.toBeUndefined();

  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: company.cutoverDate })
    .where("id", "=", company.companyId)
    .execute();
  await expect(
    assertPostingStatusUnchanged(db, company.companyId, "Provisional")
  ).rejects.toThrow(POSTING_STATUS_CHANGED_ERROR);
  await expect(
    assertPostingStatusUnchanged(db, company.companyId, "Posted")
  ).resolves.toBeUndefined();
});

test("readiness does not require an empty default that has a fallback, and still requires one that has none", async ({
  company,
  db
}) => {
  // Every default with a fallback is empty; so is the labor absorption
  // default, which has none.
  const fallbackRoles = [
    "costOfServiceAccount",
    "employeeReimbursementsPayableAccount",
    "intercompanyPayablesAccount",
    "intercompanyReceivablesAccount",
    "salesReturnsAccount",
    "scrapAccount",
    "serviceRevenueAccount"
  ];
  await db
    .updateTable("accountDefault")
    .set(Object.fromEntries(fallbackRoles.map((role) => [role, null])))
    .where("companyId", "=", company.companyId)
    .execute();
  const { checks } = await getActivationReadiness(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  const flagged = checks
    .find((check) => check.key === "account-defaults")!
    .items.map((item) => item.id);
  expect(flagged).toContain("laborAbsorptionAccount");
  for (const role of fallbackRoles) {
    expect(flagged).not.toContain(role);
  }
});
