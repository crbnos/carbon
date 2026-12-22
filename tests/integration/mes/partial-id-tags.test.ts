// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MES partial ID tag routes: the tag route saves one tag per
// line of a log and queues their prints (`savePartialIdTags`); a tag is voided
// as the service role (`voidPartialIdTag`); its QR code opens its job
// (`getPartialIdTagJobId`). Each test drives the function its route calls.

import type { KyselyDatabase } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { savePartialIdTags } from "@mes/services/partial-id-tags.server";
import {
  getPartialIdTagJobId,
  voidPartialIdTag
} from "@mes/services/partial-id-tags.service";
import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { serialJob } from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";

type Client = Parameters<typeof savePartialIdTags>[0]["client"];
type TrackedEntityRow = Insertable<KyselyDatabase["trackedEntity"]>;

const LINES = [400, 400, 400, 300].map((quantity) => ({ quantity }));

/** The tag route's request, with `body` as its JSON (a string as it is).
 *  An object body gets a save key of its own unless it names one. */
const post = (body: unknown) =>
  new Request("http://mes.test/x/partial-id-tags/new", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body:
      typeof body === "string"
        ? body
        : JSON.stringify({ saveKey: crypto.randomUUID(), ...(body as object) })
  });

const save = (client: Client, f: Company, body: unknown) =>
  savePartialIdTags(
    { client, serviceRole: client },
    {
      request: post(body),
      companyId: f.companyId,
      userId: USER
    }
  );

/** An answer's status and body: a refusal is `data(body, { status })`. */
function read(answer: unknown): { status: number; body: unknown } {
  if (answer && typeof answer === "object" && "init" in answer) {
    const { data, init } = answer as {
      data: unknown;
      init: ResponseInit | null;
    };
    return { status: init?.status ?? 200, body: data };
  }
  return { status: 200, body: answer };
}

const tagsOf = (f: Company) =>
  f.db
    .selectFrom("partialIdTag")
    .selectAll()
    .where("companyId", "=", f.companyId)
    .orderBy("createdAt")
    .orderBy("containerNumber")
    .execute();

/** The job's top-level make method. */
const topMakeMethod = (f: Company, jobId: string) =>
  f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();

/** A job of 1,500 assemblies; its assembly is batch-tracked when `batch`.
 *  `key` tells two jobs of one company apart. */
async function tagJob(f: Company, { batch = false, key = "tags" } = {}) {
  const job = await createJob(f, key, 1500);
  const makeMethod = await topMakeMethod(f, job.jobId);
  if (batch) {
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("item")
        .set({ itemTrackingType: "Batch" })
        .where("id", "=", f.assemblyId)
        .execute();
      await trx
        .updateTable("jobMakeMethod")
        .set({ requiresBatchTracking: true })
        .where("id", "=", makeMethod.id)
        .execute();
      await trx
        .deleteFrom("trackedEntity")
        .where("companyId", "=", f.companyId)
        .where(sql<boolean>`attributes->>'Job Make Method' = ${makeMethod.id}`)
        .execute();
    });
  }
  return { ...job, makeMethodId: makeMethod.id };
}

/** A lot of the assembly; open and of `makeMethodId` unless `over` says. */
async function addLot(
  f: Company,
  key: string,
  jobId: string,
  makeMethodId: string,
  over: Partial<TrackedEntityRow> = {}
) {
  const id = `${f.prefix}-${key}`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values({
        id,
        readableId: key.toUpperCase(),
        quantity: 1500,
        status: "Available",
        sourceDocument: "Job",
        sourceDocumentId: jobId,
        itemId: f.assemblyId,
        attributes: { Job: jobId, "Job Make Method": makeMethodId },
        companyId: f.companyId,
        createdBy: USER,
        ...over
      })
      .execute()
  );
  return id;
}

test("saves one tag per line, numbered in order, 1 of N to N of N", async ({
  client,
  company
}) => {
  const job = await tagJob(company);

  const answer = read(
    await save(client, company, {
      jobOperationId: job.operationId,
      lines: LINES
    })
  );

  expect(answer.status).toBe(200);
  const rows = await tagsOf(company);
  expect(
    rows.map((row) => ({
      jobId: row.jobId,
      jobOperationId: row.jobOperationId,
      itemId: row.itemId,
      trackedEntityId: row.trackedEntityId,
      quantity: Number(row.quantity),
      containerNumber: row.containerNumber,
      containerCount: row.containerCount,
      status: row.status,
      createdBy: row.createdBy
    }))
  ).toEqual(
    [400, 400, 400, 300].map((quantity, index) => ({
      jobId: job.jobId,
      jobOperationId: job.operationId,
      itemId: company.assemblyId,
      trackedEntityId: null,
      quantity,
      containerNumber: index + 1,
      containerCount: 4,
      status: "Active",
      createdBy: USER
    }))
  );
  const first = Number(rows[0]?.partialIdTagId?.slice(2));
  expect(rows.map((row) => row.partialIdTagId)).toEqual(
    [0, 1, 2, 3].map((n) => `PT${String(first + n).padStart(6, "0")}`)
  );
  expect(answer.body).toEqual({
    success: true,
    tags: rows.map(({ id, partialIdTagId }) => ({ id, partialIdTagId })),
    printFailed: false
  });
});

// A sub-assembly operation tags its own part, which is not the job's.
test("names the operation's part on a sub-assembly operation", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const childMethodId = `${company.prefix}-method-bracket`;
  const operation = await seedBatch(company, async (trx) => {
    const material = await trx
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: job.makeMethodId,
        itemId: company.partId,
        itemType: "Part",
        methodType: "Make to Order",
        description: "Bracket",
        quantity: 1,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobMakeMethod")
      .values({
        id: childMethodId,
        jobId: job.jobId,
        itemId: company.partId,
        parentMaterialId: material.id,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    return trx
      .insertInto("jobOperation")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: childMethodId,
        processId: `${company.prefix}-process-tags`,
        description: "Bend",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });

  const answer = read(
    await save(client, company, {
      jobOperationId: operation.id,
      lines: [{ quantity: 2 }, { quantity: 1 }]
    })
  );

  expect(answer.status).toBe(200);
  expect(
    (await tagsOf(company)).map(({ itemId, jobId }) => ({ itemId, jobId }))
  ).toEqual([
    { itemId: company.partId, jobId: job.jobId },
    { itemId: company.partId, jobId: job.jobId }
  ]);
});

// Try again resends a save whose answer was lost: a second set would count
// the containers twice under new numbers. The resend cannot know whether the
// first save's prints were queued, so it says neither.
test("a resent save answers the tags it saved, saves and queues none again, and does not know whether they printed", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const body = {
    saveKey: crypto.randomUUID(),
    jobOperationId: job.operationId,
    printerRouteId: "printer-route",
    lines: LINES
  };
  const printJobs = () =>
    receivedEvents({ companyId: company.companyId }).filter(
      (event) => event.name === "carbon/print-job"
    );

  const first = read(await save(client, company, body));
  const queued = printJobs().length;
  const resent = read(await save(client, company, body));

  expect(first.body).toMatchObject({ success: true, printFailed: false });
  expect(resent).toEqual({
    status: 200,
    body: { ...(first.body as object), printFailed: null }
  });
  expect([queued, printJobs().length]).toEqual([4, 4]);
  expect(await tagsOf(company)).toHaveLength(4);
});

test("refuses a save key another log used, and saves nothing", async ({
  client,
  company
}) => {
  const first = await tagJob(company);
  const second = await tagJob(company, { key: "other" });
  const saveKey = crypto.randomUUID();
  await save(client, company, {
    saveKey,
    jobOperationId: first.operationId,
    lines: LINES
  });

  const answer = read(
    await save(client, company, {
      saveKey,
      jobOperationId: second.operationId,
      lines: LINES
    })
  );

  expect(answer.status).toBe(422);
  expect((await tagsOf(company)).map((tag) => tag.jobOperationId)).toEqual(
    Array(4).fill(first.operationId)
  );
});

test("queues one print job per tag on the chosen printer", async ({
  client,
  company
}) => {
  const job = await tagJob(company);

  await save(client, company, {
    jobOperationId: job.operationId,
    printerRouteId: "printer-route",
    lines: LINES
  });

  const rows = await tagsOf(company);
  expect(
    receivedEvents({ companyId: company.companyId }).filter(
      (event) => event.name === "carbon/print-job"
    )
  ).toEqual(
    rows.map((row) => ({
      name: "carbon/print-job",
      data: {
        sourceDocument: "PartialIdTag",
        sourceDocumentId: row.id,
        companyId: company.companyId,
        userId: USER,
        locationId: company.locationId,
        printerRouteId: "printer-route"
      }
    }))
  );
});

test("queues no print job without a printer", async ({ client, company }) => {
  const job = await tagJob(company);

  await save(client, company, {
    jobOperationId: job.operationId,
    lines: LINES
  });

  expect(await tagsOf(company)).toHaveLength(4);
  expect(
    receivedEvents({ companyId: company.companyId }).filter(
      (event) => event.name === "carbon/print-job"
    )
  ).toEqual([]);
});

test("keeps the tags when the print queue refuses", async ({
  client,
  company
}) => {
  const job = await tagJob(company);

  const answer = read(
    await refusingEvents({ companyId: company.companyId }, () =>
      save(client, company, {
        jobOperationId: job.operationId,
        printerRouteId: "printer-route",
        lines: LINES
      })
    )
  );

  expect(answer).toMatchObject({
    status: 200,
    body: { success: true, printFailed: true }
  });
  expect(await tagsOf(company)).toHaveLength(4);
});

test("records the lot a batch log names", async ({ client, company }) => {
  const job = await tagJob(company, { batch: true });
  const lotId = await addLot(company, "lot", job.jobId, job.makeMethodId);

  const answer = read(
    await save(client, company, {
      jobOperationId: job.operationId,
      trackedEntityId: lotId,
      lines: LINES
    })
  );

  expect(answer.status).toBe(200);
  expect((await tagsOf(company)).map((row) => row.trackedEntityId)).toEqual([
    lotId,
    lotId,
    lotId,
    lotId
  ]);
});

test.for([
  { lot: "of another make method", over: {}, otherMethod: true },
  {
    lot: "Consumed",
    over: { status: "Consumed" as const },
    otherMethod: false
  },
  { lot: "Scrapped", over: { status: "Scrapped" as const }, otherMethod: false }
])(
  "refuses a lot that is not open on this operation, and saves nothing ($lot)",
  async ({ over, otherMethod }, { client, company }) => {
    const job = await tagJob(company, { batch: true });
    const lotId = await addLot(
      company,
      "lot",
      job.jobId,
      otherMethod ? `${company.prefix}-another-method` : job.makeMethodId,
      over
    );

    const answer = read(
      await save(client, company, {
        jobOperationId: job.operationId,
        trackedEntityId: lotId,
        lines: LINES
      })
    );

    expect(answer).toEqual({
      status: 422,
      body: { success: false, message: "The lot is not open on this operation" }
    });
    expect(await tagsOf(company)).toEqual([]);
  }
);

test("refuses a lot on a part that is not batch-tracked, and saves nothing", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const lotId = await addLot(company, "lot", job.jobId, job.makeMethodId);

  const answer = read(
    await save(client, company, {
      jobOperationId: job.operationId,
      trackedEntityId: lotId,
      lines: LINES
    })
  );

  expect(answer).toEqual({
    status: 422,
    body: { success: false, message: "Only a batch-tracked part names a lot" }
  });
  expect(await tagsOf(company)).toEqual([]);
});

// A batch part's tag names its lot; one without it says nothing of what the
// container holds.
test("refuses a batch-tracked part without a lot, and saves nothing", async ({
  client,
  company
}) => {
  const job = await tagJob(company, { batch: true });

  const answer = read(
    await save(client, company, {
      jobOperationId: job.operationId,
      lines: LINES
    })
  );

  expect(answer).toEqual({
    status: 422,
    body: { success: false, message: "Name the batch lot to tag" }
  });
  expect(await tagsOf(company)).toEqual([]);
});

test("refuses a serial-tracked part, and saves nothing", async ({
  client,
  company
}) => {
  const job = await serialJob(company, 3);

  const answer = read(
    await save(client, company, {
      jobOperationId: job.operationId,
      lines: [{ quantity: 1 }]
    })
  );

  expect(answer).toEqual({
    status: 422,
    body: {
      success: false,
      message: "Partial ID tags are not for serial-tracked parts"
    }
  });
  expect(await tagsOf(company)).toEqual([]);
});

test("answers not found for another company's operation", async ({
  client,
  company,
  otherCompany
}) => {
  const theirs = await tagJob(otherCompany);

  const answer = read(
    await save(client, company, {
      jobOperationId: theirs.operationId,
      lines: LINES
    })
  );

  expect(answer).toEqual({
    status: 404,
    body: { success: false, message: "Operation not found" }
  });
  expect(await tagsOf(company)).toEqual([]);
  expect(await tagsOf(otherCompany)).toEqual([]);
});

test.for([
  { body: "no lines", lines: [] as { quantity: number }[] },
  { body: "quantity 0", lines: [{ quantity: 0 }] },
  {
    body: "201 lines",
    lines: Array.from({ length: 201 }, () => ({ quantity: 1 }))
  },
  { body: "not JSON", lines: null }
])(
  "refuses an invalid body with 400 ($body)",
  async ({ lines }, { client, company }) => {
    const job = await tagJob(company);

    const answer = read(
      await save(
        client,
        company,
        lines === null
          ? "lines: 400, 400"
          : { jobOperationId: job.operationId, lines }
      )
    );

    expect(answer).toEqual({
      status: 400,
      body: { success: false, message: "Invalid partial ID tags" }
    });
    expect(await tagsOf(company)).toEqual([]);
  }
);

/** Saves the four tags of a log and answers the first. */
async function savedTag(client: Client, f: Company) {
  const job = await tagJob(f);
  await save(client, f, { jobOperationId: job.operationId, lines: LINES });
  const [first] = await tagsOf(f);
  if (!first) throw new Error("No tag was saved");
  return { ...job, tag: first };
}

const voidAs = (client: Client, f: Company, id: string) =>
  voidPartialIdTag(client, {
    id,
    companyId: f.companyId,
    userId: USER,
    at: datetime.timestamp()
  });

const tagRow = (f: Company, id: string) =>
  f.db
    .selectFrom("partialIdTag")
    .select(["status", "voidedBy", "voidedAt", "updatedBy"])
    .where("id", "=", id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

test("voids an Active tag and records who and when", async ({
  client,
  company
}) => {
  const { tag } = await savedTag(client, company);

  expect(await voidAs(client, company, tag.id)).toBeOk({ id: tag.id });

  expect(await tagRow(company, tag.id)).toEqual({
    status: "Void",
    voidedBy: USER,
    voidedAt: expect.anything(),
    updatedBy: USER
  });
});

test("refuses a second void", async ({ client, company }) => {
  const { tag } = await savedTag(client, company);
  await voidAs(client, company, tag.id);
  const voided = await tagRow(company, tag.id);

  const second = await voidAs(client, company, tag.id);

  expect(second).toBeRefused({ category: "rule" });
  // The row keeps who voided it and when.
  expect(await tagRow(company, tag.id)).toEqual(voided);
});

test("answers not found for another company's tag, to void or to open", async ({
  client,
  company,
  otherCompany
}) => {
  const { tag } = await savedTag(client, otherCompany);

  expect(await voidAs(client, company, tag.id)).toBeRefused({
    category: "notFound",
    message: "Partial ID tag not found"
  });
  expect(
    await getPartialIdTagJobId(client, {
      id: tag.id,
      companyId: company.companyId
    })
  ).toMatchObject({ data: null, error: null });
  expect((await tagRow(otherCompany, tag.id)).status).toBe("Active");
});

test("opens the tag's job", async ({ client, company }) => {
  const { tag, jobId } = await savedTag(client, company);

  expect(
    await getPartialIdTagJobId(client, {
      id: tag.id,
      companyId: company.companyId
    })
  ).toMatchObject({ data: { jobId }, error: null });
});
