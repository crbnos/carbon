// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A service job's one edit of its estimate PDF: printed on top of the company's
// Service Estimate template, and deleted with the job.

import type { DocumentTemplate } from "@packages/documents/src/template";
import { getPrintedDocument } from "@packages/lib/src/document-edit.server";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { saveDocumentEditRow } from "~/modules/settings/settings.service";

async function serviceJob(f: Company, key: string) {
  return seedBatch(f, (trx) =>
    trx
      .insertInto("serviceJob")
      .values({
        serviceJobId: `SJ-${f.prefix}-${key}`,
        status: "Open",
        coverage: "Billable",
        billingMethod: "Time and Materials",
        customerId: f.customerId,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).then((row) => row.id);
}

const saveEdit = (f: Company, jobId: string) =>
  saveDocumentEditRow(f.db, {
    companyId: f.companyId,
    documentType: "serviceJobEstimate",
    documentId: jobId,
    edit: { blocks: {}, settings: { text: { title: "Repair estimate" } } },
    userId: USER
  });

async function editOf(f: Company, jobId: string) {
  return f.db
    .selectFrom("documentEdit")
    .select(["blocks", "settings"])
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "serviceJobEstimate")
    .where("documentId", "=", jobId)
    .executeTakeFirst();
}

/** The estimate's heading and the Customer heading of its parties block. */
const headingsOf = (template: DocumentTemplate) => ({
  title: template.settings.text?.title,
  customer: template.blocks.find((b) => b.id === "parties")?.text?.customer
});

test("a service job's estimate prints the company template with the job's edit", async ({
  company: f,
  client
}) => {
  const jobId = await serviceJob(f, "estimate-printed");
  expect(await saveEdit(f, jobId)).toBe("saved");

  // The company renames the heading and the Customer heading; the job's edit
  // keeps its own heading and follows the company's Customer heading.
  const blocks = ["header", "parties", "lineItems", "summary", "notes"].map(
    (id) => ({
      id,
      type: id,
      visible: true,
      ...(id === "parties" ? { text: { customer: "Client" } } : {})
    })
  );
  await seedBatch(f, (trx) =>
    trx
      .insertInto("documentTemplate")
      .values({
        companyId: f.companyId,
        documentType: "serviceJobEstimate",
        blocks: JSON.stringify(blocks),
        settings: JSON.stringify({ text: { title: "Quotation" } }),
        createdBy: USER
      })
      .execute()
  );

  const { template } = await getPrintedDocument(client, {
    companyId: f.companyId,
    documentType: "serviceJobEstimate",
    documentId: jobId
  });
  expect(headingsOf(template)).toEqual({
    title: "Repair estimate",
    customer: "Client"
  });
});

test("deleting a service job deletes its estimate edit", async ({
  company: f
}) => {
  const jobId = await serviceJob(f, "estimate-delete");
  expect(await saveEdit(f, jobId)).toBe("saved");

  await seedBatch(f, (trx) =>
    trx
      .deleteFrom("serviceJob")
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

  expect(await editOf(f, jobId)).toBeUndefined();
});
