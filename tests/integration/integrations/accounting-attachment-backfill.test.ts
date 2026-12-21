// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Which documents "Send files for earlier documents" sends files for: the
// invoices and bills in the ledger from the company's chosen day. The query is
// the whole decision, so it runs against the database.

import { listLedgerDocumentIds } from "@packages/jobs/src/inngest/functions/integrations/accounting-attachment-backfill";
import { type Company, seedBatch } from "@tests/helpers/company";
import {
  draftServiceInvoice,
  draftSuppliesInvoice
} from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";

const FROM = "2026-12-01";

async function mapToXero(
  f: Company,
  entityType: "invoice" | "bill",
  entityId: string,
  externalId: string | null = `xero-${entityId}`
) {
  await seedBatch(f, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType,
        entityId,
        externalId,
        integration: "xero",
        companyId: f.companyId
      })
      .execute()
  );
}

function list(f: Company, documentEntityType: "invoice" | "bill") {
  return listLedgerDocumentIds(f.db, {
    companyId: f.companyId,
    integration: "xero",
    documentEntityType,
    from: FROM
  });
}

test("lists the invoices in the ledger from the chosen day, oldest first, without voided or unlinked ones", async ({
  company
}) => {
  const dayBefore = await draftServiceInvoice(
    company,
    { dateIssued: "2026-11-30" },
    "-a"
  );
  const firstDay = await draftServiceInvoice(
    company,
    { dateIssued: FROM },
    "-b"
  );
  const later = await draftServiceInvoice(
    company,
    { dateIssued: "2026-12-05" },
    "-c"
  );
  const voided = await draftServiceInvoice(
    company,
    { dateIssued: "2026-12-03" },
    "-d"
  );
  const unlinked = await draftServiceInvoice(
    company,
    { dateIssued: "2026-12-02" },
    "-e"
  );
  await draftServiceInvoice(company, { dateIssued: "2026-12-04" }, "-f");
  for (const id of [dayBefore, firstDay, later, voided]) {
    await mapToXero(company, "invoice", id);
  }
  await mapToXero(company, "invoice", unlinked, null);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ status: "Voided" })
      .where("id", "=", voided)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  expect(await list(company, "invoice")).toEqual([firstDay, later]);
});

test("lists the bills in the ledger from the chosen day, without voided ones", async ({
  company
}) => {
  const dayBefore = await draftSuppliesInvoice(
    company,
    { dateIssued: "2026-11-30" },
    "-a"
  );
  const inRange = await draftSuppliesInvoice(
    company,
    { dateIssued: "2026-12-02" },
    "-b"
  );
  const voided = await draftSuppliesInvoice(
    company,
    { dateIssued: "2026-12-03" },
    "-c"
  );
  for (const id of [dayBefore, inRange, voided]) {
    await mapToXero(company, "bill", id);
  }
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoice")
      .set({ status: "Voided" })
      .where("id", "=", voided)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  expect(await list(company, "bill")).toEqual([inRange]);
});

test("never lists another company's documents", async ({
  company,
  otherCompany
}) => {
  const theirs = await draftServiceInvoice(otherCompany, {
    dateIssued: "2026-12-02"
  });
  await mapToXero(otherCompany, "invoice", theirs);

  expect(await list(company, "invoice")).toEqual([]);
  expect(await list(otherCompany, "invoice")).toEqual([theirs]);
});
