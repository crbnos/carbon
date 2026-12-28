// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { clientRefusing } from "@tests/helpers/callers";
import { seedBatch } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { getPeriodExternalGlSyncReadiness } from "~/modules/accounting/accounting.service";

const clear = { failing: false, count: 0, postingSyncEnabled: true };
const held = { failing: true, count: 1, postingSyncEnabled: true };

async function period(db: Db) {
  const company = await createInvoicedCompany(db);
  const { companyId, invoiceId } = company;
  const journal = await db
    .selectFrom("journal")
    .select(["id", "accountingPeriodId"])
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();

  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "quickbooks",
        companyId,
        active: true,
        metadata: { settings: { syncEnabled: true } },
        updatedBy: "system"
      })
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ postingDate: "2026-09-30" })
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
  });

  const record = (
    ...operations: {
      entityId: string;
      entityType: string;
      status: "Completed" | "Excluded" | "Failed" | "Warning";
      companyId?: string;
      integration?: string;
      direction?: string;
    }[]
  ) =>
    db
      .insertInto("accountingSyncOperation")
      .values(
        operations.map((operation, index) => ({
          companyId,
          integration: "quickbooks",
          direction: "push-to-accounting",
          trigger: "reconcile",
          idempotencyKey: testId(),
          createdBy: "system",
          createdAt: `2026-10-01T00:00:${String(index).padStart(2, "0")}.000Z`,
          ...operation
        }))
      )
      .execute();

  // The provider receives the invoice as a document and excludes its journal.
  await record({
    entityType: "journalEntry",
    entityId: journal.id,
    status: "Excluded"
  });
  const check = (
    client: Parameters<typeof getPeriodExternalGlSyncReadiness>[0],
    end = "2026-09-30"
  ) => getPeriodExternalGlSyncReadiness(client, companyId, "2026-09-01", end);
  return { ...company, journal, record, check };
}

test("a refused invoice holds the close from its posting date even when its journal is excluded", async ({
  client,
  db
}) => {
  const { check, invoiceId, record } = await period(db);
  const invoice = { entityType: "invoice", entityId: invoiceId };
  await record(
    { ...invoice, status: "Completed" },
    { ...invoice, status: "Warning" },
    { ...invoice, entityType: "bill", status: "Completed" },
    { ...invoice, integration: "xero", status: "Completed" }
  );
  expect(await check(client, "2026-09-29")).toEqual(clear);
  expect(await check(client)).toEqual(held);
});

test("a successful retry clears the invoice refusal despite unrelated failures", async ({
  client,
  db,
  otherCompany
}) => {
  const { check, invoiceId, record } = await period(db);
  const invoice = { entityType: "invoice", entityId: invoiceId };
  await record(
    { ...invoice, status: "Failed" },
    { ...invoice, status: "Completed" },
    { ...invoice, integration: "xero", status: "Failed" },
    { ...invoice, companyId: otherCompany.companyId, status: "Warning" }
  );
  expect(await check(client)).toEqual(clear);
});

test("a refused bill and credits for both parties hold the close even without journal rows", async ({
  client,
  db
}) => {
  const company = await period(db);
  const { companyId, customerId, record } = company;
  const supplierId = testId();
  const supplierInteractionId = testId();
  const bill = testId();
  const customerCredit = testId();
  const supplierCredit = testId();
  const posted = {
    companyId,
    postingDate: "2026-10-01",
    currencyCode: "EUR",
    createdBy: "system"
  };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("supplier")
      .values({ id: supplierId, name: supplierId, companyId })
      .execute();
    await trx
      .insertInto("supplierInteraction")
      .values({ id: supplierInteractionId, supplierId, companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        ...posted,
        id: bill,
        invoiceId: bill,
        supplierId,
        supplierInteractionId,
        status: "Open"
      })
      .execute();
    const memo = {
      ...posted,
      status: "Posted" as const,
      direction: "Credit" as const,
      memoDate: posted.postingDate,
      amount: 10
    };
    await trx
      .insertInto("memo")
      .values([
        { ...memo, id: customerCredit, memoId: customerCredit, customerId },
        { ...memo, id: supplierCredit, memoId: supplierCredit, supplierId }
      ])
      .execute();
  });
  await record(
    { entityType: "bill", entityId: bill, status: "Failed" },
    { entityType: "creditMemo", entityId: customerCredit, status: "Warning" },
    {
      entityType: "supplierCredit",
      entityId: supplierCredit,
      status: "Failed"
    },
    { entityType: "creditMemo", entityId: supplierCredit, status: "Completed" }
  );
  expect(
    await getPeriodExternalGlSyncReadiness(
      client,
      companyId,
      "2026-10-01",
      "2026-10-31"
    )
  ).toEqual({
    ...held,
    count: 3
  });
});

test("the enabled ledger needs the reversal under the original journal id and excludes comparative history", async ({
  client,
  db
}) => {
  const company = await period(db);
  const { companyId, journal, record, check } = company;
  const entry = {
    companyId,
    accountingPeriodId: journal.accountingPeriodId,
    postingDate: "2026-09-30",
    status: "Posted" as const,
    createdBy: "system"
  };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("journal")
      .values([
        { ...entry, journalEntryId: testId(), sourceType: "Historical" },
        {
          ...entry,
          journalEntryId: testId(),
          sourceType: "Sales Invoice",
          reversalOfId: journal.id
        }
      ])
      .execute();
  });
  const reversal = {
    entityType: "journalEntry",
    entityId: `${journal.id}:reversal`,
    status: "Completed" as const
  };
  await record({ ...reversal, integration: "xero" });
  expect(await check(client)).toEqual(held);
  await record(reversal);
  expect(await check(client)).toEqual(clear);
});

test("the close counts a refused posted payment once and ignores a draft on the same day", async ({
  client,
  db
}) => {
  const company = await period(db);
  const posted = await company.payment({ status: "Posted" });
  const draft = await company.payment({ status: "Draft", noApplication: true });
  await company.record(
    { entityType: "payment", entityId: draft, status: "Warning" },
    { entityType: "payment", entityId: posted, status: "Failed" }
  );
  expect(await company.check(client)).toEqual(held);
});

test.for([
  ["a refusal holds the close", false, held],
  ["a successful retry clears the refusal", true, clear]
] as const)(
  "for a provider payment linked to a settlement, %s",
  async ([, retried, expected], { client, db }) => {
    const company = await period(db);
    const { companyId, invoiceId, record } = company;
    const paymentId = await company.payment({ status: "Posted" });
    const externalId = `${testId()}:payment`;
    await db
      .insertInto("externalIntegrationMapping")
      .values({
        companyId,
        integration: "quickbooks",
        entityType: "payment",
        entityId: `${paymentId}:${invoiceId}`,
        externalId
      })
      .execute();
    const pull = {
      direction: "pull-from-accounting",
      entityType: "payment",
      entityId: externalId
    };
    await record(
      { ...pull, status: "Warning" },
      ...(retried ? [{ ...pull, status: "Completed" as const }] : []),
      { entityType: "payment", entityId: paymentId, status: "Completed" }
    );
    expect(await company.check(client)).toEqual(expected);
    if (retried) {
      const refusing = clientRefusing(
        ({ path }) => path === "externalIntegrationMapping"
      );
      expect(await company.check(refusing)).toEqual(held);
    }
  }
);

test.for([
  "companyIntegration",
  "journal",
  "salesInvoice",
  "accountingSyncOperation"
])(
  "the close stays blocked if Carbon cannot read %s",
  async (table, { db }) => {
    const { check } = await period(db);
    const client = clientRefusing(({ path }) => path === table);
    expect(await check(client)).toEqual(held);
  }
);
