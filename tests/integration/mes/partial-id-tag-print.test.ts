// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the print queue prints for a partial ID tag (`resolvePartialIdTagData`):
// one label per tag, and none for a void tag, so its reprint fails in the
// queue rather than print a tag that no longer counts. And who printed it
// (`partialIdTagPrint`), recorded by the task's work for one document
// (`processDocumentType`) once the label goes to a printer.

import type { KyselyDatabase } from "@carbon/database/client";
import { processDocumentType } from "@packages/jobs/src/inngest/functions/tasks/print-job/index";
import { resolvePartialIdTagData } from "@packages/jobs/src/inngest/functions/tasks/print-job/resolvers";
import { type Company, createJob, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import type { Insertable } from "kysely";

/** A tag of 500 of the job's assembly, container 1 of 2; the insert trigger
 *  numbers it. */
async function insertTag(
  f: Company,
  over: Partial<Insertable<KyselyDatabase["partialIdTag"]>> = {}
) {
  const { jobId } = await createJob(f, "tags", 1000);
  return f.db
    .insertInto("partialIdTag")
    .values({
      jobId,
      itemId: f.assemblyId,
      quantity: 500,
      unitOfMeasureCode: "EA",
      containerNumber: 1,
      containerCount: 2,
      companyId: f.companyId,
      createdBy: USER,
      ...over
    })
    .returning(["id", "partialIdTagId"])
    .executeTakeFirstOrThrow();
}

test("an Active tag resolves to one label under its PT number", async ({
  client,
  company
}) => {
  const tag = await insertTag(company);

  const resolved = await resolvePartialIdTagData(
    client,
    tag.id,
    company.companyId
  );

  expect({
    labels: resolved.items.map((item) => item.id),
    readableId: resolved.readableId
  }).toEqual({ labels: [tag.id], readableId: tag.partialIdTagId });
});

test("a void tag does not resolve, so its reprint fails", async ({
  client,
  company
}) => {
  const tag = await insertTag(company, {
    status: "Void",
    voidedBy: USER,
    voidedAt: "2026-12-18T20:00:00Z"
  });

  await expect(
    resolvePartialIdTagData(client, tag.id, company.companyId)
  ).rejects.toThrow(/void/);
});

/** The print task's work for one tag, for `printerUrl` ("" when no printer). */
const printTag = (
  client: Parameters<typeof processDocumentType>[0],
  f: Company,
  tagId: string,
  printerUrl: string
) =>
  processDocumentType(client, {
    documentTypeId: "partialIdTag",
    hasBuiltInRenderer: true,
    sourceDocument: "PartialIdTag",
    sourceDocumentId: tagId,
    companyId: f.companyId,
    userId: USER,
    printerUrl,
    printerName: printerUrl ? "Laser 4x6" : null,
    format: "zpl",
    mediaSizeId: "label4x6",
    dpi: 203,
    templates: new Map(),
    origin: "manual"
  });

const printsOf = (f: Company, tagId: string) =>
  f.db
    .selectFrom("partialIdTagPrint")
    .select(["output", "printerName", "printJobId", "createdBy"])
    .where("partialIdTagId", "=", tagId)
    .where("companyId", "=", f.companyId)
    .execute();

test("a tag sent to a printer records who sent it, the printer and its print job", async ({
  client,
  company
}) => {
  const tag = await insertTag(company);

  const { deliverJobIds } = await printTag(
    client,
    company,
    tag.id,
    "http://printer.test"
  );

  expect(deliverJobIds).toHaveLength(1);
  expect(await printsOf(company, tag.id)).toEqual([
    {
      output: "Printer",
      printerName: "Laser 4x6",
      printJobId: deliverJobIds[0],
      createdBy: USER
    }
  ]);
});

// Nothing reached a printer: the label rendered for none, or a void tag
// never rendered.
test.for([
  { case: "no printer", over: {}, printerUrl: "" },
  {
    case: "a void tag",
    over: {
      status: "Void" as const,
      voidedBy: USER,
      voidedAt: "2026-12-18T20:00:00Z"
    },
    printerUrl: "http://printer.test"
  }
])(
  "records no print when nothing goes to a printer ($case)",
  async ({ over, printerUrl }, { client, company }) => {
    const tag = await insertTag(company, over);

    await printTag(client, company, tag.id, printerUrl);

    expect(await printsOf(company, tag.id)).toEqual([]);
  }
);
