// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A company reconnects its accounting integration to another ledger company.
// Ledgers reuse record ids across companies, so every link the old company
// left would write over an unrelated record in the new one. Starting fresh
// clears that integration's links, open operations and tie-out, and nothing
// of another integration's or another company's.

import { clearOrganizationLinks } from "@carbon/ee/accounting";
import { type Db } from "@tests/helpers/database";
import {
  createInvoicedCompany,
  type InvoicedCompany
} from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";

async function leaveSyncState(db: Db, f: InvoicedCompany, integration: string) {
  const prefix = f.companyId.slice(0, -"-company".length);
  await db
    .insertInto("externalIntegrationMapping")
    .values([
      {
        entityType: "customer",
        entityId: f.customerId,
        integration,
        externalId: "58",
        companyId: f.companyId
      },
      {
        entityType: "account",
        entityId: f.account("sales"),
        integration,
        externalId: "79",
        companyId: f.companyId
      }
    ])
    .execute();
  await db
    .insertInto("accountingSyncOperation")
    .values(
      (["Pending", "Warning", "Failed", "Completed"] as const).map(
        (status) => ({
          companyId: f.companyId,
          integration,
          entityType: "invoice",
          entityId: f.invoiceId,
          direction: "push-to-accounting",
          trigger: "reconcile",
          status,
          idempotencyKey: `${prefix}-${integration}-${status}`,
          createdBy: "system"
        })
      )
    )
    .execute();
  await db
    .insertInto("accountingSyncTieOut")
    .values({
      companyId: f.companyId,
      integration,
      accountId: f.account("sales"),
      accountingPeriodId: `${prefix}-period`,
      carbonPostedAmount: 100,
      syncedAmount: 100,
      providerAmount: 90560,
      createdBy: "system"
    })
    .execute();
}

async function syncState(db: Db, companyId: string) {
  const [links, operations, tieOut] = await Promise.all([
    db
      .selectFrom("externalIntegrationMapping")
      .select(["integration", "entityType"])
      .where("companyId", "=", companyId)
      .orderBy("integration")
      .orderBy("entityType")
      .execute(),
    db
      .selectFrom("accountingSyncOperation")
      .select(["integration", "status", "errorMessage"])
      .where("companyId", "=", companyId)
      .orderBy("integration")
      .orderBy("idempotencyKey")
      .execute(),
    db
      .selectFrom("accountingSyncTieOut")
      .select("integration")
      .where("companyId", "=", companyId)
      .execute()
  ]);
  return { links, operations, tieOut };
}

test("starting fresh clears one integration's links, open operations and tie-out, and only that integration's in that company", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const other = await createInvoicedCompany(db);
  await leaveSyncState(db, company, "quickbooks");
  await leaveSyncState(db, company, "xero");
  await leaveSyncState(db, other, "quickbooks");
  const otherBefore = await syncState(db, other.companyId);

  const cleared = await clearOrganizationLinks(db, {
    companyId: company.companyId,
    integration: "quickbooks",
    userId: "system"
  });

  expect(cleared).toEqual({ links: 2, operations: 3, tieOutCells: 1 });
  const skipped = {
    integration: "quickbooks",
    status: "Skipped",
    errorMessage:
      "Skipped: the integration was linked to another ledger organization."
  };
  const xeroOperations = ["Completed", "Failed", "Pending", "Warning"].map(
    (status) => ({ integration: "xero", status, errorMessage: null })
  );
  expect(await syncState(db, company.companyId)).toEqual({
    links: [
      { integration: "xero", entityType: "account" },
      { integration: "xero", entityType: "customer" }
    ],
    operations: [
      // A finished operation keeps its outcome: only open ones are skipped.
      { integration: "quickbooks", status: "Completed", errorMessage: null },
      skipped,
      skipped,
      skipped,
      ...xeroOperations
    ],
    tieOut: [{ integration: "xero" }]
  });
  expect(await syncState(db, other.companyId)).toEqual(otherBefore);
});
