// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Closing a period with an accounting integration connected: a refused
// invoice is missing from the external ledger, and its journal is Excluded
// as document-backed, so a check that read journals alone passed the close.

import { seed } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { getPeriodExternalGlSyncReadiness } from "~/modules/accounting/accounting.service";

async function connectQuickBooks(db: Db, companyId: string, invoiceId: string) {
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "quickbooks",
        companyId,
        active: true,
        metadata: JSON.stringify({ settings: { syncEnabled: true } })
      })
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ postingDate: "2026-09-05" })
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .execute();
    // Every journal of the period is accounted for, so only the invoice
    // can hold the check.
    const journals = await trx
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", companyId)
      .execute();
    if (journals.length > 0) {
      await trx
        .insertInto("accountingSyncOperation")
        .values(
          journals.map((journal) => ({
            companyId,
            integration: "quickbooks",
            entityType: "journalEntry",
            entityId: journal.id,
            direction: "push-to-accounting",
            trigger: "reconcile",
            status: "Excluded" as const,
            idempotencyKey: `${journal.id}-excluded`,
            createdBy: "system"
          }))
        )
        .execute();
    }
  });
}

async function syncInvoice(
  db: Db,
  args: {
    companyId: string;
    invoiceId: string;
    statuses: ("Completed" | "Warning" | "Failed")[];
  }
) {
  for (const [index, status] of args.statuses.entries()) {
    await db
      .insertInto("accountingSyncOperation")
      .values({
        companyId: args.companyId,
        integration: "quickbooks",
        entityType: "invoice",
        entityId: args.invoiceId,
        direction: "push-to-accounting",
        trigger: "reconcile",
        status,
        idempotencyKey: `${args.invoiceId}-${index}`,
        createdBy: "system",
        createdAt: `2026-09-0${index + 1}T00:00:00.000Z`
      })
      .execute();
  }
}

test("an invoice whose latest sync operation is a Warning holds the close", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  await connectQuickBooks(db, company.companyId, company.invoiceId);
  await syncInvoice(db, {
    companyId: company.companyId,
    invoiceId: company.invoiceId,
    statuses: ["Completed", "Warning"]
  });

  expect(
    await getPeriodExternalGlSyncReadiness(
      client,
      company.companyId,
      "2026-09-01",
      "2026-09-30"
    )
  ).toEqual({ failing: true, count: 1, postingSyncEnabled: true });
});

test("an invoice synced after an earlier refusal does not hold the close", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  await connectQuickBooks(db, company.companyId, company.invoiceId);
  await syncInvoice(db, {
    companyId: company.companyId,
    invoiceId: company.invoiceId,
    statuses: ["Failed", "Completed"]
  });

  expect(
    await getPeriodExternalGlSyncReadiness(
      client,
      company.companyId,
      "2026-09-01",
      "2026-09-30"
    )
  ).toEqual({ failing: false, count: 0, postingSyncEnabled: true });
});

// A payment changed in the accounting provider after Carbon recorded it is
// refused on the pull, under the provider's id: the ledgers disagree on it.
test("a pulled payment refused under the provider's id holds the close", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  await connectQuickBooks(db, company.companyId, company.invoiceId);
  await syncInvoice(db, {
    companyId: company.companyId,
    invoiceId: company.invoiceId,
    statuses: ["Completed"]
  });
  const paymentId = await company.payment({ status: "Posted" });
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        companyId: company.companyId,
        integration: "quickbooks",
        entityType: "payment",
        entityId: paymentId,
        externalId: "inv-9:pay-9"
      })
      .execute();
    await trx
      .insertInto("accountingSyncOperation")
      .values({
        companyId: company.companyId,
        integration: "quickbooks",
        entityType: "payment",
        entityId: "inv-9:pay-9",
        direction: "pull-from-accounting",
        trigger: "reconcile",
        status: "Warning",
        errorCode: "PROVIDER_CHANGED",
        idempotencyKey: `${paymentId}-pull`,
        createdBy: "system"
      })
      .execute();
  });

  expect(
    await getPeriodExternalGlSyncReadiness(
      client,
      company.companyId,
      "2026-09-01",
      "2026-09-30"
    )
  ).toEqual({ failing: true, count: 1, postingSyncEnabled: true });
});

test("a pulled payment refused, then pulled again, does not hold the close", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  await connectQuickBooks(db, company.companyId, company.invoiceId);
  await syncInvoice(db, {
    companyId: company.companyId,
    invoiceId: company.invoiceId,
    statuses: ["Completed"]
  });
  const paymentId = await company.payment({ status: "Posted" });
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        companyId: company.companyId,
        integration: "quickbooks",
        entityType: "payment",
        entityId: paymentId,
        externalId: "inv-9:pay-9"
      })
      .execute();
    await trx
      .insertInto("accountingSyncOperation")
      .values(
        (["Warning", "Completed"] as const).map((status, index) => ({
          companyId: company.companyId,
          integration: "quickbooks",
          entityType: "payment",
          entityId: "inv-9:pay-9",
          direction: "pull-from-accounting",
          trigger: "reconcile",
          status,
          idempotencyKey: `${paymentId}-pull-${index}`,
          createdBy: "system",
          createdAt: `2026-09-0${index + 1}T00:00:00.000Z`
        }))
      )
      .execute();
  });

  expect(
    await getPeriodExternalGlSyncReadiness(
      client,
      company.companyId,
      "2026-09-01",
      "2026-09-30"
    )
  ).toEqual({ failing: false, count: 0, postingSyncEnabled: true });
});
