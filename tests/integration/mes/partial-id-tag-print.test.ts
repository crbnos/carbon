// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the print queue prints for a partial ID tag (`resolvePartialIdTagData`):
// one label per tag, and none for a void tag, refused by its number, so its
// reprint fails in the queue rather than print a tag that no longer counts.
// And who printed it (`partialIdTagPrint`): the task's work for one document
// (`processDocumentType`) records nothing; delivery (`deliverPrintJob`) checks
// the tag again, sends a job once, and the print is recorded once the printer
// takes the job.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  deliverPrintJob,
  recordDeliveredTagPrint
} from "@packages/jobs/src/inngest/functions/tasks/print-job-deliver";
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

test("a void tag resolves to no label, refused by its number", async ({
  client,
  company
}) => {
  const tag = await insertTag(company, {
    status: "Void",
    voidedBy: USER,
    voidedAt: "2026-12-18T20:00:00Z"
  });

  expect(
    await resolvePartialIdTagData(client, tag.id, company.companyId)
  ).toEqual({
    items: [],
    readableId: tag.partialIdTagId,
    refusal: `Partial ID tag ${tag.partialIdTagId} is void`
  });
});

const PRINTER_URL = "https://pbx.example/print";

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
    format: "zpl",
    mediaSizeId: "label4x6",
    dpi: 203,
    templates: new Map(),
    origin: "manual"
  });

/** A printer named "Laser 4x6" at `PRINTER_URL`. */
const addPrinter = (f: Company) =>
  f.db
    .insertInto("printerRoute")
    .values({
      id: `${f.prefix}-laser`,
      companyId: f.companyId,
      name: "Laser 4x6",
      format: "zpl",
      mediaSizeId: "label4x6",
      printerUrl: PRINTER_URL
    })
    .execute();

/** A ProxyBox stand-in that takes every job, or fails each with `failure`. */
function printer(failure?: Error) {
  const sent: string[] = [];
  const send: NonNullable<Parameters<typeof deliverPrintJob>[2]> = async ({
    url
  }) => {
    sent.push(url);
    if (failure) throw failure;
    return { success: true };
  };
  return { sent, send };
}

/** The delivery function's two steps: send the job, then record a tag's print. */
async function deliver(
  client: Parameters<typeof deliverPrintJob>[0],
  f: Company,
  printJobId: string,
  send: NonNullable<Parameters<typeof deliverPrintJob>[2]>
) {
  const { tagPrint } = await deliverPrintJob(
    client,
    { printJobId, companyId: f.companyId },
    send
  );
  if (tagPrint) await recordDeliveredTagPrint(client, tagPrint);
}

const printsOf = (f: Company, tagId: string) =>
  f.db
    .selectFrom("partialIdTagPrint")
    .select(["output", "printerName", "printJobId", "createdBy"])
    .where("partialIdTagId", "=", tagId)
    .where("companyId", "=", f.companyId)
    .execute();

const jobOf = (f: Company, printJobId: string) =>
  f.db
    .selectFrom("printJob")
    .select(["status", "error"])
    .where("id", "=", printJobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

const VOID = {
  status: "Void" as const,
  voidedBy: USER,
  voidedAt: "2026-12-18T20:00:00Z"
};

// A print record means the label printed: the task only queues it.
test.for([
  { case: "a printer", over: {}, printerUrl: PRINTER_URL, queued: 1 },
  { case: "no printer", over: {}, printerUrl: "", queued: 0 },
  { case: "a void tag", over: VOID, printerUrl: PRINTER_URL, queued: 0 }
])(
  "the print task records no print ($case)",
  async ({ over, printerUrl, queued }, { client, company }) => {
    const tag = await insertTag(company, over);

    const { deliverJobIds } = await printTag(
      client,
      company,
      tag.id,
      printerUrl
    );

    expect(deliverJobIds).toHaveLength(queued);
    expect(await printsOf(company, tag.id)).toEqual([]);
  }
);

test("a tag's print is recorded once its printer takes the job, with who asked, the printer and the print job", async ({
  client,
  company
}) => {
  await addPrinter(company);
  const tag = await insertTag(company);
  const {
    deliverJobIds: [printJobId]
  } = await printTag(client, company, tag.id, PRINTER_URL);
  const proxyBox = printer();

  const { tagPrint } = await deliverPrintJob(
    client,
    { printJobId, companyId: company.companyId },
    proxyBox.send
  );
  if (!tagPrint) throw new Error("The delivery named no tag print");
  // The record step runs twice when its deliver event arrives twice.
  await recordDeliveredTagPrint(client, tagPrint);
  await recordDeliveredTagPrint(client, tagPrint);

  expect(proxyBox.sent).toEqual([PRINTER_URL]);
  expect(await jobOf(company, printJobId)).toEqual({
    status: "completed",
    error: null
  });
  expect(await printsOf(company, tag.id)).toEqual([
    {
      output: "Printer",
      printerName: "Laser 4x6",
      printJobId,
      createdBy: USER
    }
  ]);
});

// A deliver event that arrives twice must not print the label twice, nor
// count it twice.
test("a tag's job delivered twice is sent once and its print recorded once", async ({
  client,
  company
}) => {
  await addPrinter(company);
  const tag = await insertTag(company);
  const {
    deliverJobIds: [printJobId]
  } = await printTag(client, company, tag.id, PRINTER_URL);
  const proxyBox = printer();

  await deliver(client, company, printJobId, proxyBox.send);
  await deliver(client, company, printJobId, proxyBox.send);

  expect(proxyBox.sent).toHaveLength(1);
  expect(await jobOf(company, printJobId)).toEqual({
    status: "completed",
    error: null
  });
  expect(await printsOf(company, tag.id)).toHaveLength(1);
});

// Another delivery moved it from queued to printing: that one sends it.
test("a tag's job already printing is not sent, and no print is recorded", async ({
  client,
  company
}) => {
  await addPrinter(company);
  const tag = await insertTag(company);
  const {
    deliverJobIds: [printJobId]
  } = await printTag(client, company, tag.id, PRINTER_URL);
  await company.db
    .updateTable("printJob")
    .set({ status: "printing" })
    .where("id", "=", printJobId)
    .where("companyId", "=", company.companyId)
    .execute();
  const proxyBox = printer();

  await deliver(client, company, printJobId, proxyBox.send);

  expect(proxyBox.sent).toEqual([]);
  expect((await jobOf(company, printJobId)).status).toBe("printing");
  expect(await printsOf(company, tag.id)).toEqual([]);
});

// A timed-out label may have printed; it is still not counted.
test.for([
  {
    case: "the printer rejects it",
    failure: new Error("ProxyBox delivery failed: 500 Internal Server Error")
  },
  {
    case: "it times out",
    failure: new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError"
    )
  }
])(
  "a tag's job that fails to deliver records no print ($case)",
  async ({ failure }, { client, company }) => {
    const tag = await insertTag(company);
    const {
      deliverJobIds: [printJobId]
    } = await printTag(client, company, tag.id, PRINTER_URL);

    await expect(
      deliver(client, company, printJobId, printer(failure).send)
    ).rejects.toThrow();

    expect((await jobOf(company, printJobId)).status).toBe("failed");
    expect(await printsOf(company, tag.id)).toEqual([]);
  }
);

// The tag can be voided between the task queuing its job and delivery.
test("a tag voided after its job was queued is never sent, and its job fails", async ({
  client,
  company
}) => {
  const tag = await insertTag(company);
  const {
    deliverJobIds: [printJobId]
  } = await printTag(client, company, tag.id, PRINTER_URL);
  await company.db
    .updateTable("partialIdTag")
    .set(VOID)
    .where("id", "=", tag.id)
    .where("companyId", "=", company.companyId)
    .execute();
  const proxyBox = printer();

  await expect(
    deliver(client, company, printJobId, proxyBox.send)
  ).rejects.toThrow("The partial ID tag is void");

  expect(proxyBox.sent).toEqual([]);
  expect(await jobOf(company, printJobId)).toEqual({
    status: "failed",
    error: "The partial ID tag is void"
  });
  expect(await printsOf(company, tag.id)).toEqual([]);
});

// Deleting a job deletes its tags; their print jobs stay.
test("a tag that no longer exists is never sent, and its job fails", async ({
  client,
  company
}) => {
  const printJobId = `${company.prefix}-deleted-tag`;
  await company.db
    .insertInto("printJob")
    .values({
      id: printJobId,
      companyId: company.companyId,
      status: "queued",
      contentType: "zpl",
      content: "^XA^FDPT000001^FS^XZ",
      printerUrl: PRINTER_URL,
      sourceDocument: "PartialIdTag",
      sourceDocumentId: `${company.prefix}-deleted`,
      description: "PT000001",
      createdBy: USER
    })
    .execute();
  const proxyBox = printer();

  await expect(
    deliver(client, company, printJobId, proxyBox.send)
  ).rejects.toThrow("The partial ID tag no longer exists");

  expect(proxyBox.sent).toEqual([]);
  expect(await jobOf(company, printJobId)).toEqual({
    status: "failed",
    error: "The partial ID tag no longer exists"
  });
});
