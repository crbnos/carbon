// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The label of a partial ID tag (`loadPartialIdTagLabels`), read alike for the
// print task and the MES download routes: the job's facts as they are now, the
// tag's own facts as they were saved. And the download itself
// (`makePartialIdTagDownload`): read, made, then recorded.

import type { KyselyDatabase } from "@carbon/database/client";
import { loader as downloadZpl } from "@mes/routes/file+/partial-id-tag+/labels[.]zpl";
import { makePartialIdTagDownload } from "@mes/services/partial-id-tags.server";
import { loadPartialIdTagLabels } from "@packages/lib/src/partial-id-tag-label.server";
import {
  type Company,
  createEmployee,
  createJob,
  locationOf,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import type { Insertable } from "kysely";

type TagRow = Insertable<KyselyDatabase["partialIdTag"]>;

/** A tag of 500 of the job's assembly, container 2 of 4; the insert trigger
 *  numbers it. */
async function insertTag(
  f: Company,
  jobId: string,
  over: Partial<TagRow> = {}
) {
  return f.db
    .insertInto("partialIdTag")
    .values({
      jobId,
      itemId: f.assemblyId,
      quantity: 500,
      unitOfMeasureCode: "EA",
      containerNumber: 2,
      containerCount: 4,
      companyId: f.companyId,
      createdBy: USER,
      ...over
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

const labelsOf = (
  client: Parameters<typeof loadPartialIdTagLabels>[0],
  f: Company,
  ids: string[]
) => loadPartialIdTagLabels(client, { companyId: f.companyId, ids });

test("prints the job's customer, part and quantity with the tag's own facts", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ customerId: company.customerId })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const author = await createEmployee(company);
  const tag = await insertTag(company, job.jobId, {
    remarks: "Deburred, bagged",
    createdBy: author
  });

  const labels = await labelsOf(client, company, [tag.id]);

  expect(
    labels.map(
      ({ partialIdTagId: _number, createdAtText: _stamp, ...label }) => label
    )
  ).toEqual([
    {
      id: tag.id,
      customerName: `${company.prefix} customer`,
      itemReadableId: `${company.prefix}-ASSY`,
      itemDescription: "Assembly",
      jobReadableId: "J-tags",
      // A document quantity has no thousands separator.
      jobQuantity: "2000 EA",
      quantity: "500",
      unitOfMeasureCode: "EA",
      batchNumber: null,
      containerNumber: 2,
      containerCount: 4,
      remarks: "Deburred, bagged",
      createdByName: "Test Employee",
      status: "Active"
    }
  ]);
});

test("leaves the customer empty when the job has none", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const tag = await insertTag(company, job.jobId);

  const labels = await labelsOf(client, company, [tag.id]);

  expect(labels.map((label) => label.customerName)).toEqual([null]);
});

// A sub-assembly operation tags its own part, which is not the job's.
test("prints the tag's own part, not the job's", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const tag = await insertTag(company, job.jobId, { itemId: company.partId });

  const labels = await labelsOf(client, company, [tag.id]);

  expect(
    labels.map(({ itemReadableId, itemDescription }) => ({
      itemReadableId,
      itemDescription
    }))
  ).toEqual([
    { itemReadableId: `${company.prefix}-PART`, itemDescription: "Bracket" }
  ]);
});

test("prints the batch number of a batch tag", async ({ client, company }) => {
  const job = await createJob(company, "tags", 2000);
  const lotId = `${company.prefix}-lot`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values({
        id: lotId,
        readableId: "B-0042",
        quantity: 500,
        sourceDocument: "Item",
        sourceDocumentId: company.assemblyId,
        itemId: company.assemblyId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const tag = await insertTag(company, job.jobId, { trackedEntityId: lotId });

  const labels = await labelsOf(client, company, [tag.id]);

  expect(labels.map((label) => label.batchNumber)).toEqual(["B-0042"]);
});

// An operator reads the stamp against the clock on the floor, not the
// company's or the server's.
test("stamps the time in the job location's time zone", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const chicagoId = `${company.prefix}-chicago`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("location")
      .values({
        ...locationOf(company, chicagoId, "Chicago"),
        timezone: "America/Chicago"
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ locationId: chicagoId })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const tag = await insertTag(company, job.jobId, {
    createdAt: "2026-12-18T19:05:00Z"
  });

  const labels = await labelsOf(client, company, [tag.id]);

  expect(labels.map((label) => label.createdAtText)).toEqual([
    expect.stringMatching(/ 13:05$/)
  ]);
});

test("reads a void tag as void", async ({ client, company }) => {
  const job = await createJob(company, "tags", 2000);
  const tag = await insertTag(company, job.jobId, {
    status: "Void",
    voidedBy: USER,
    voidedAt: "2026-12-18T20:00:00Z"
  });

  const labels = await labelsOf(client, company, [tag.id]);

  expect(labels.map((label) => label.status)).toEqual(["Void"]);
});

// A download asks for up to 200 tags, so the ids go to the database in
// groups of 100; the order is the loader's, across the groups.
test("reads more than 100 tags, the saves oldest first and each in container order", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const saved = (createdAt: string, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      jobId: job.jobId,
      itemId: company.assemblyId,
      quantity: 1,
      unitOfMeasureCode: "EA",
      containerNumber: index + 1,
      containerCount: count,
      companyId: company.companyId,
      createdBy: USER,
      createdAt
    }));
  const later = saved("2026-12-18T20:00:00Z", 75);
  const earlier = saved("2026-12-18T19:00:00Z", 75);
  const rows = await company.db
    .insertInto("partialIdTag")
    .values([...later, ...earlier])
    .returning("id")
    .execute();
  const laterIds = rows.slice(0, 75).map((row) => row.id);
  const earlierIds = rows.slice(75).map((row) => row.id);

  // Asked for the later save's last container first.
  const labels = await labelsOf(
    client,
    company,
    [...rows.map((row) => row.id)].reverse()
  );

  expect(labels.map((label) => label.id)).toEqual([...earlierIds, ...laterIds]);
});

test("reads no tag of another company", async ({
  client,
  company,
  otherCompany
}) => {
  const job = await createJob(otherCompany, "tags", 2000);
  const tag = await insertTag(otherCompany, job.jobId);

  const labels = await labelsOf(client, company, [tag.id]);

  expect(labels).toEqual([]);
});

/** The ZPL download of `ids`, as an operator of `f` who holds the Jobs page
 *  only; `by` is that operator. */
async function download(f: Company, ids: string[]) {
  const { headers, userId } = await employeeSession(f, [
    { module: "Production", page: "production.jobs", level: "View" }
  ]);
  const url = `http://mes.test/file/partial-id-tag/labels.zpl?ids=${ids.join(",")}`;
  const response = await downloadZpl({
    request: new Request(url, { headers }),
    params: {},
    context: {}
  } as unknown as Parameters<typeof downloadZpl>[0]);
  return Object.assign(response, { by: userId });
}

// Reading a customer takes the Sales module; the print queue reads as the
// service role, so a download must print the same tag.
test("a download prints the job's customer for an operator without Sales access", async ({
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const customerId = `${company.prefix}-acme`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("customer")
      .values({
        id: customerId,
        readableId: "ACME",
        name: "Acme Pallets",
        companyId: company.companyId
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ customerId })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const tag = await insertTag(company, job.jobId);

  const response = await download(company, [tag.id]);

  expect(response.status).toBe(200);
  expect(await response.text()).toContain("^FH^FDAcme Pallets^FS");
});

// A download leaves no print job: the record is the only trace of who has the
// labels. A void tag is never printed again, so it is neither in the file nor
// recorded.
test("a download records who downloaded each Active tag, and leaves a void tag out", async ({
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const active = await insertTag(company, job.jobId);
  const voided = await insertTag(company, job.jobId, {
    containerNumber: 3,
    status: "Void",
    voidedBy: USER,
    voidedAt: "2026-12-18T20:00:00Z"
  });

  const response = await download(company, [active.id, voided.id]);

  expect(response.status).toBe(200);
  expect((await response.text()).match(/\^XA/g)).toHaveLength(1);
  expect(
    await company.db
      .selectFrom("partialIdTagPrint")
      .select(["partialIdTagId", "output", "printerName", "createdBy"])
      .where("companyId", "=", company.companyId)
      .where("partialIdTagId", "in", [active.id, voided.id])
      .execute()
  ).toEqual([
    {
      partialIdTagId: active.id,
      output: "ZPL",
      printerName: null,
      createdBy: response.by
    }
  ]);
});

test("a download answers not found for another company's tag", async ({
  company,
  otherCompany
}) => {
  const job = await createJob(otherCompany, "tags", 2000);
  const tag = await insertTag(otherCompany, job.jobId);

  const response = await download(company, [tag.id]);

  expect(response.status).toBe(404);
});

/** The tags' print records of `f`. */
const printsOf = (f: Company, ids: string[]) =>
  f.db
    .selectFrom("partialIdTagPrint")
    .select(["partialIdTagId", "output"])
    .where("companyId", "=", f.companyId)
    .where("partialIdTagId", "in", ids)
    .execute();

/** `makePartialIdTagDownload` of `ids` as `f`'s operator, with `render`. */
const makeDownload = <File>(
  client: Parameters<typeof makePartialIdTagDownload>[0],
  f: Company,
  ids: string[],
  render: () => Promise<File>
) =>
  makePartialIdTagDownload(client, {
    request: new Request(
      `http://mes.test/file/partial-id-tag/labels.pdf?ids=${ids.join(",")}`
    ),
    caller: "session",
    companyId: f.companyId,
    userId: USER,
    output: "PDF",
    render
  });

// A print record means the file was made.
test("a download records its tags once the file is made", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const tag = await insertTag(company, job.jobId);
  let recordedWhileRendering: unknown[] | undefined;

  const download = await makeDownload(client, company, [tag.id], async () => {
    recordedWhileRendering = await printsOf(company, [tag.id]);
    return "file";
  });

  expect(download).toEqual({ file: "file" });
  expect([recordedWhileRendering, await printsOf(company, [tag.id])]).toEqual([
    [],
    [{ partialIdTagId: tag.id, output: "PDF" }]
  ]);
});

test("a download whose file cannot be made answers 500 and records nothing", async ({
  client,
  company
}) => {
  const job = await createJob(company, "tags", 2000);
  const tag = await insertTag(company, job.jobId);

  const download = await makeDownload(client, company, [tag.id], () =>
    Promise.reject(new Error("render failed"))
  );

  expect("refused" in download && download.refused.status).toBe(500);
  expect(await printsOf(company, [tag.id])).toEqual([]);
});
