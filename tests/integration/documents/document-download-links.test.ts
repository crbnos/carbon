// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The links an API caller gets to a document and to a file on a record's
// Files tab, against the stack's PostgREST and storage. A file is in storage
// when its storage.objects row is; no bytes are uploaded.

import { getCompanyPrivateBucket } from "@carbon/files";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { getTestAnonClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { getDocumentDownloadUrl } from "~/modules/documents/documents.server";
import {
  createItemDocumentUploadUrl,
  getItemDocumentDownloadUrl
} from "~/modules/items/items.server";
import {
  createJobDocumentUploadUrl,
  getJobDocumentDownloadUrl
} from "~/modules/production/production.server";
import {
  createSupplierInteractionDocumentUploadUrl,
  createSupplierInteractionLineDocumentUploadUrl,
  getSupplierInteractionDocumentDownloadUrl,
  getSupplierInteractionLineDocumentDownloadUrl
} from "~/modules/purchasing/purchasing.server";
import {
  createOpportunityDocumentUploadUrl,
  createOpportunityLineDocumentUploadUrl,
  getOpportunityDocumentDownloadUrl,
  getOpportunityLineDocumentDownloadUrl
} from "~/modules/sales/sales.server";

const DOCUMENTS = { documents: ["view" as const] };

const addDocument = (f: Company) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("document")
      .values({
        name: "Drawing.pdf",
        path: `${f.companyId}/drawing.pdf`,
        size: 1,
        type: "PDF",
        readGroups: [USER],
        writeGroups: [USER],
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).then((row) => row.id);

/** The company's bucket, and a writer of the objects it holds. */
async function bucketOf(f: Company) {
  const bucket = getCompanyPrivateBucket(f.companyId);
  await sql`INSERT INTO storage.buckets (id, name) VALUES (${bucket}, ${bucket}) ON CONFLICT DO NOTHING`.execute(
    f.db
  );
  return (name: string) =>
    sql`INSERT INTO storage.objects (bucket_id, name) VALUES (${bucket}, ${name})`.execute(
      f.db
    );
}

describe("a document's link", () => {
  test("is not made for a document the caller's row-level security hides", async ({
    as,
    company
  }) => {
    const documentId = await addDocument(company);

    expect(
      await getDocumentDownloadUrl(
        as.employee(DOCUMENTS, { caller: getTestAnonClient() }),
        { documentId }
      )
    ).toBeRefused({ category: "notFound" });
  });

  test("is not made for another company's document, though the caller's client reads it", async ({
    as,
    otherCompany
  }) => {
    const documentId = await addDocument(otherCompany);

    expect(
      await getDocumentDownloadUrl(as.employee(DOCUMENTS), { documentId })
    ).toBeRefused({ category: "notFound" });
  });
});

describe("a record's file link", () => {
  test("signs, for an hour, the key the upload URL gave the same name", async ({
    as,
    company
  }) => {
    const store = await bucketOf(company);
    const input = { itemId: company.partId, name: "Bracket rev B.pdf" };

    const { path } = (
      await createItemDocumentUploadUrl(as.system(), input)
    ).unwrap() as { path: string };
    await store(path);
    const link = (
      await getItemDocumentDownloadUrl(as.system(), input)
    ).unwrap() as { path: string; signedUrl: string; expiresIn: number };

    expect(path).toBe(
      `${company.companyId}/parts/${company.partId}/Bracket rev B.pdf`
    );
    expect({
      ...link,
      download: new URL(link.signedUrl).searchParams.get("download")
    }).toEqual({
      path,
      signedUrl: expect.any(String),
      expiresIn: 3600,
      download: "Bracket rev B.pdf"
    });
  });

  // A download that signs another folder than its upload wrote finds no file.
  test.for([
    [
      "an item's",
      createItemDocumentUploadUrl,
      getItemDocumentDownloadUrl,
      "itemId"
    ],
    ["a job's", createJobDocumentUploadUrl, getJobDocumentDownloadUrl, "jobId"],
    [
      "an opportunity's",
      createOpportunityDocumentUploadUrl,
      getOpportunityDocumentDownloadUrl,
      "opportunityId"
    ],
    [
      "an opportunity line's",
      createOpportunityLineDocumentUploadUrl,
      getOpportunityLineDocumentDownloadUrl,
      "lineId"
    ],
    [
      "a supplier interaction's",
      createSupplierInteractionDocumentUploadUrl,
      getSupplierInteractionDocumentDownloadUrl,
      "interactionId"
    ],
    [
      "a supplier interaction line's",
      createSupplierInteractionLineDocumentUploadUrl,
      getSupplierInteractionLineDocumentDownloadUrl,
      "lineId"
    ]
  ] as const)(
    "%s signs the key its upload URL wrote",
    async ([, upload, download, field], { as, company }) => {
      const store = await bucketOf(company);
      // An item's gate reads the item; the other records are folders only.
      const input = { [field]: company.partId, name: "Spec sheet.pdf" };
      const call = (op: unknown) =>
        (
          op as (ctx: unknown, input: unknown) => Promise<{ unwrap(): unknown }>
        )(as.system(), input);

      const { path } = (await call(upload)).unwrap() as { path: string };
      await store(path);

      expect(((await call(download)).unwrap() as { path: string }).path).toBe(
        path
      );
    }
  );

  test("is not made for a file that is not there", async ({ as, company }) => {
    await bucketOf(company);

    expect(
      await getJobDocumentDownloadUrl(
        as.employee({ "production.jobs": ["view"] }),
        { jobId: `${company.prefix}-job`, name: "missing.pdf" }
      )
    ).toBeRefused({ category: "notFound" });
  });
});
