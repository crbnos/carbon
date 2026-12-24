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
  getUntaggedLogs,
  voidPartialIdTag
} from "@mes/services/partial-id-tags.service";
import { MAX_UNTAGGED_LOGS } from "@mes/utils/partialIdTags";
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
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";

type Client = Parameters<typeof savePartialIdTags>[0]["client"];
type TrackedEntityRow = Insertable<KyselyDatabase["trackedEntity"]>;
type ProductionQuantityRow = Insertable<KyselyDatabase["productionQuantity"]>;

const LINES = [400, 400, 400, 300].map((quantity) => ({ quantity }));

/** A log on the operation, as Log Completed records it: a Production
 *  quantity by the operator, unless `over` says otherwise. */
const logOf = (
  f: Company,
  jobOperationId: string,
  quantity: number,
  over: Partial<ProductionQuantityRow> = {}
) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("productionQuantity")
      .values({
        jobOperationId,
        type: "Production",
        quantity,
        companyId: f.companyId,
        createdBy: USER,
        ...over
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).then((row) => row.id);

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

/**
 * An object body that names no log gets a log of its own: the operator's
 * Production quantity of the lines' total on its operation. One whose lines
 * total nothing names a log that does not exist, so the body's own fault
 * answers.
 */
async function withLog(f: Company, body: unknown) {
  if (body === null || typeof body !== "object") return body;
  const sent = body as {
    productionQuantityId?: string;
    jobOperationId?: string;
    lines?: { quantity: number }[];
  };
  if (sent.productionQuantityId !== undefined || !sent.jobOperationId) {
    return body;
  }
  const total = (sent.lines ?? []).reduce(
    (sum, line) => sum + line.quantity,
    0
  );
  return {
    ...sent,
    productionQuantityId:
      total > 0 ? await logOf(f, sent.jobOperationId, total) : "no-such-log"
  };
}

const save = async (
  client: Client,
  f: Company,
  body: unknown,
  { serviceRole = client }: { serviceRole?: Client } = {}
) =>
  savePartialIdTags(
    { client, serviceRole },
    {
      request: post(await withLog(f, body)),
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

// The tags are inserted as the service role, which the numbering trigger runs as.
test("saves one tag per line of the log, numbered in order, 1 of N to N of N", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const productionQuantityId = await logOf(company, job.operationId, 1500);

  const answer = read(
    await save(client, company, {
      productionQuantityId,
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
      productionQuantityId: row.productionQuantityId,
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
      productionQuantityId,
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
    productionQuantityId: await logOf(company, job.operationId, 1500),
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

/**
 * The client's `nth` read of the partialIdTag table answers only once `first`
 * has run: a request that read before another save committed, and reads on
 * after it.
 */
function holdTagRead(
  client: Client,
  nth: number,
  first: () => Promise<unknown>
): Client {
  let reads = 0;
  const bound = (target: object, key: PropertyKey) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const held = <T extends object>(builder: T): T =>
    new Proxy(builder, {
      get(target, key) {
        if (key === "then") {
          return (
            resolve: (value: unknown) => unknown,
            reject: (reason: unknown) => unknown
          ) =>
            first()
              .then(() => target)
              .then(resolve, reject);
        }
        const value = bound(target, key);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const next = value(...args);
          return next && typeof next === "object" ? held(next) : next;
        };
      }
    });
  return new Proxy(client, {
    get(target, key) {
      if (key !== "from") return bound(target, key);
      return (table: string) => {
        const query = target.from(table as "partialIdTag");
        if (table !== "partialIdTag") return query;
        reads += 1;
        return reads === nth ? held(query) : query;
      };
    }
  });
}

// "Tag this log" resends from a second place: a resend whose first read came
// before the first save committed finds the log tagged by then, and answers
// the first save's tags rather than refusing them.
test("a resend that finds its log tagged by its own first save answers that save's tags", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const body = {
    saveKey: crypto.randomUUID(),
    productionQuantityId: await logOf(company, job.operationId, 1500),
    jobOperationId: job.operationId,
    lines: LINES
  };
  let first: Promise<unknown> | undefined;
  // The resend's second tag read (the log's tag count) waits for the first save.
  const serviceRole = holdTagRead(client, 2, () => {
    first ??= save(client, company, body);
    return first;
  });

  const resent = read(await save(client, company, body, { serviceRole }));

  const rows = await tagsOf(company);
  expect(rows).toHaveLength(4);
  expect(read(await first).status).toBe(200);
  expect(resent).toEqual({
    status: 200,
    body: {
      success: true,
      tags: rows.map(({ id, partialIdTagId }) => ({ id, partialIdTagId })),
      printFailed: null
    }
  });
});

// The tags are evidence of a logged quantity: the route reads the log the
// dialog just recorded, never a total the request states.
test.for([
  {
    log: "of another total",
    message: "The tags do not add up to the logged quantity",
    status: 422,
    make: (f: Company, job: { operationId: string }) =>
      logOf(f, job.operationId, 1000)
  },
  {
    log: "of another operation",
    message: "The log is another operation's",
    status: 422,
    make: async (f: Company) =>
      logOf(f, (await tagJob(f, { key: "other" })).operationId, 1500)
  },
  {
    log: "of another operator",
    message: "The log is another operator's",
    status: 422,
    make: async (f: Company, job: { operationId: string }) => {
      const other = crypto.randomUUID();
      await seedBatch(f, (trx) =>
        trx
          .insertInto("user")
          .values({ id: other, email: `${other}@example.com` })
          .execute()
      );
      return logOf(f, job.operationId, 1500, { createdBy: other });
    }
  },
  {
    log: "of scrap",
    message: "Only a completed quantity is tagged",
    status: 422,
    make: (f: Company, job: { operationId: string }) =>
      logOf(f, job.operationId, 1500, { type: "Scrap" })
  },
  {
    log: "of rework",
    message: "Only a completed quantity is tagged",
    status: 422,
    make: (f: Company, job: { operationId: string }) =>
      logOf(f, job.operationId, 1500, { type: "Rework" })
  },
  {
    log: "that does not exist",
    message: "Log not found",
    status: 404,
    make: async () => "no-such-log"
  },
  {
    log: "of another company",
    message: "Log not found",
    status: 404,
    make: async (f: Company & { other: Company }) =>
      logOf(
        f.other,
        (await tagJob(f.other, { key: "theirs" })).operationId,
        1500
      )
  }
])(
  "refuses a log $log, and saves nothing",
  async ({ make, message, status }, { client, company, otherCompany }) => {
    const job = await tagJob(company);
    const productionQuantityId = await make(
      { ...company, other: otherCompany },
      job
    );

    const answer = read(
      await save(client, company, {
        productionQuantityId,
        jobOperationId: job.operationId,
        lines: LINES
      })
    );

    expect(answer).toEqual({ status, body: { success: false, message } });
    expect(await tagsOf(company)).toEqual([]);
  }
);

// The total is compared at the quantities' precision: 0.1 + 0.2 + 0.7 is
// 0.9999999999999999 in floating point, and a log of 1 holds it.
test("saves lines whose total is the logged quantity at the quantities' precision", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const productionQuantityId = await logOf(company, job.operationId, 1);

  const answer = read(
    await save(client, company, {
      productionQuantityId,
      jobOperationId: job.operationId,
      lines: [0.1, 0.2, 0.7].map((quantity) => ({ quantity }))
    })
  );

  expect(answer.status).toBe(200);
  expect(await tagsOf(company)).toHaveLength(3);
});

// One log, one set of tags: a second set would count its containers twice.
test("refuses a second set of tags for one log, and keeps the first", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const productionQuantityId = await logOf(company, job.operationId, 1500);
  const body = {
    productionQuantityId,
    jobOperationId: job.operationId,
    lines: LINES
  };
  await save(client, company, body);

  const second = read(
    await save(client, company, { ...body, lines: [{ quantity: 1500 }] })
  );

  expect(second).toEqual({
    status: 422,
    body: { success: false, message: "This log is tagged already" }
  });
  expect((await tagsOf(company)).map((tag) => tag.containerCount)).toEqual(
    Array(4).fill(4)
  );
});

/**
 * The client's tag insert waits until `parties` saves reach it, so each has
 * passed every read before either inserts: the database alone decides which
 * one saves.
 */
function racingInserts(client: Client, parties: number): Client {
  let arrived = 0;
  let release: (() => void) | undefined;
  const all = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrive = () => {
    arrived += 1;
    if (arrived === parties) release?.();
    return all;
  };
  const bound = (target: object, key: PropertyKey) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  return new Proxy(client, {
    get(target, key) {
      if (key !== "from") return bound(target, key);
      return (table: string) => {
        const query = target.from(table as "partialIdTag");
        if (table !== "partialIdTag") return query;
        return new Proxy(query, {
          get(builder, method) {
            if (method !== "insert") return bound(builder, method);
            return (...args: Parameters<typeof builder.insert>) => {
              const insert = builder.insert(...args);
              return new Proxy(insert, {
                get(written, next) {
                  if (next !== "select") return bound(written, next);
                  return (...columns: Parameters<typeof written.select>) => {
                    const selected = written.select(...columns);
                    return {
                      then: (
                        resolve: (value: unknown) => unknown,
                        reject: (reason: unknown) => unknown
                      ) =>
                        arrive()
                          .then(() => selected)
                          .then(resolve, reject)
                    };
                  };
                }
              });
            };
          }
        });
      };
    }
  });
}

// A lost answer's resend can arrive while the first save is still running:
// the save key's unique index refuses the second insert, and it answers the
// first save's tags.
test("two saves of one log under one save key, sent together, save one set and both answer it", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const body = {
    saveKey: crypto.randomUUID(),
    productionQuantityId: await logOf(company, job.operationId, 1500),
    jobOperationId: job.operationId,
    lines: LINES
  };
  const serviceRole = racingInserts(client, 2);

  const answers = (
    await Promise.all([
      save(client, company, body, { serviceRole }),
      save(client, company, body, { serviceRole })
    ])
  ).map(read);

  const rows = await tagsOf(company);
  const tags = rows.map(({ id, partialIdTagId }) => ({ id, partialIdTagId }));
  expect(rows).toHaveLength(4);
  expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
  expect(
    answers.map((answer) => (answer.body as { tags: unknown }).tags)
  ).toEqual([tags, tags]);
});

// One save key is one log's: a second log sent with it, even at the same
// moment, is refused by the save key's unique index.
test("two logs sent together under one save key save one set, and the other is refused", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const saveKey = crypto.randomUUID();
  const serviceRole = racingInserts(client, 2);
  const bodies = await Promise.all(
    [0, 1].map(async () => ({
      saveKey,
      productionQuantityId: await logOf(company, job.operationId, 1500),
      jobOperationId: job.operationId,
      lines: LINES
    }))
  );

  const answers = (
    await Promise.all(
      bodies.map((body) => save(client, company, body, { serviceRole }))
    )
  ).map(read);

  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 422]);
  expect(
    new Set((await tagsOf(company)).map((tag) => tag.productionQuantityId)).size
  ).toBe(1);
});

// Two stations, or two taps of a stale dialog, tagging one log at once.
test("two sets of tags for one log sent together save one, and the other is refused", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const productionQuantityId = await logOf(company, job.operationId, 1500);
  const serviceRole = racingInserts(client, 2);

  const answers = (
    await Promise.all(
      [LINES, [{ quantity: 1500 }]].map((lines) =>
        save(
          client,
          company,
          { productionQuantityId, jobOperationId: job.operationId, lines },
          { serviceRole }
        )
      )
    )
  ).map(read);

  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 422]);
  expect(answers.find((answer) => answer.status === 422)?.body).toEqual({
    success: false,
    message: "This log is tagged already"
  });
  const rows = await tagsOf(company);
  expect(new Set(rows.map((tag) => tag.saveKey)).size).toBe(1);
});

/** The operation's process needs an ability the operator lacks, under Block. */
const blockAbility = (f: Company, key = "tags") =>
  seedBatch(f, async (trx) => {
    const processId = `${f.prefix}-process-${key}`;
    await trx
      .updateTable("process")
      .set({ requiresAbility: true, abilityPolicy: "Block" })
      .where("id", "=", processId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .insertInto("ability")
      .values({
        id: `${processId}-ability`,
        processId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });

test("refuses an operator without the operation's ability under Block, and saves nothing", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  await blockAbility(company);

  const answer = read(
    await save(client, company, {
      jobOperationId: job.operationId,
      lines: LINES
    })
  );

  expect(answer).toEqual({
    status: 403,
    body: {
      success: false,
      message: expect.stringMatching(/^You need the Assemble tags ability/)
    }
  });
  expect(await tagsOf(company)).toEqual([]);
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
      productionQuantityId: await logOf(otherCompany, theirs.operationId, 1500),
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
  { body: "not JSON", lines: null },
  { body: "no log", lines: LINES, productionQuantityId: "" }
])(
  "refuses an invalid body with 400 ($body)",
  async ({ lines, productionQuantityId }, { client, company }) => {
    const job = await tagJob(company);

    const answer = read(
      await save(
        client,
        company,
        lines === null
          ? "lines: 400, 400"
          : { productionQuantityId, jobOperationId: job.operationId, lines }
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

const untagged = (client: Client, f: Company, jobOperationId: string) =>
  getUntaggedLogs(client, {
    companyId: f.companyId,
    jobOperationId,
    userId: USER
  });

// A log made with the switch off, from the Batch Complete grid, or whose tag
// save was lost, is tagged later from the tag list: it lists only the
// operator's own Production logs on the operation that no tag names.
test("lists the operator's own Production logs on the operation that no tag names, Active or Void", async ({
  client,
  company,
  otherCompany
}) => {
  const job = await tagJob(company);
  const other = await tagJob(company, { key: "other" });
  const theirs = await tagJob(otherCompany, { key: "theirs" });
  const operator = crypto.randomUUID();
  await seedBatch(company, (trx) =>
    trx
      .insertInto("user")
      .values({ id: operator, email: `${operator}@example.com` })
      .execute()
  );
  const open = await logOf(company, job.operationId, 1200, {
    createdAt: "2026-01-01T10:00:00Z"
  });
  const newer = await logOf(company, job.operationId, 300, {
    createdAt: "2026-01-02T10:00:00Z"
  });
  await save(client, company, {
    productionQuantityId: await logOf(company, job.operationId, 1500),
    jobOperationId: job.operationId,
    lines: LINES
  });
  const voidedLog = await logOf(company, job.operationId, 5);
  await save(client, company, {
    productionQuantityId: voidedLog,
    jobOperationId: job.operationId,
    lines: [{ quantity: 5 }]
  });
  const [voided] = (await tagsOf(company)).filter(
    (tag) => tag.productionQuantityId === voidedLog
  );
  await voidAs(client, company, voided!.id);
  await logOf(company, job.operationId, 7, { type: "Scrap" });
  await logOf(company, job.operationId, 8, { type: "Rework" });
  await logOf(company, other.operationId, 9);
  await logOf(company, job.operationId, 10, { createdBy: operator });
  await logOf(otherCompany, theirs.operationId, 11);

  const listed = await untagged(client, company, job.operationId);

  expect(listed.error).toBeNull();
  expect(
    listed.data?.map(({ id, quantity }) => ({ id, quantity: Number(quantity) }))
  ).toEqual([
    { id: newer, quantity: 300 },
    { id: open, quantity: 1200 }
  ]);
  expect((await untagged(client, company, theirs.operationId)).data).toEqual(
    []
  );
});

test("lists at most MAX_UNTAGGED_LOGS untagged logs, the newest", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const ids = await seedBatch(company, (trx) =>
    trx
      .insertInto("productionQuantity")
      .values(
        Array.from({ length: MAX_UNTAGGED_LOGS + 1 }, (_, index) => ({
          jobOperationId: job.operationId,
          type: "Production" as const,
          quantity: index + 1,
          // One minute apart, oldest first (at most 59 rows).
          createdAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00Z`,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute()
  );

  const listed = await untagged(client, company, job.operationId);

  expect(listed.data?.map((log) => log.id)).toEqual(
    ids
      .map((row) => row.id)
      .slice(1)
      .reverse()
  );
});

// The end-to-end path of "Tag this log": a quantity logged without tags.
test("a log made without tags is tagged later, and is no longer listed untagged", async ({
  client,
  company
}) => {
  const job = await tagJob(company);
  const productionQuantityId = await logOf(company, job.operationId, 1500);
  expect(
    (await untagged(client, company, job.operationId)).data?.map(
      (log) => log.id
    )
  ).toEqual([productionQuantityId]);

  const answer = read(
    await save(client, company, {
      productionQuantityId,
      jobOperationId: job.operationId,
      lines: LINES
    })
  );

  expect(answer.status).toBe(200);
  expect(
    (await tagsOf(company)).map((tag) => tag.productionQuantityId)
  ).toEqual(Array(4).fill(productionQuantityId));
  expect((await untagged(client, company, job.operationId)).data).toEqual([]);
});

// The tag list reads as the operator: RLS reads a log and a tag for any
// employee, so the anti-join sees every tag, and the logs are theirs only.
test("lists the untagged logs read as the operator, through row-level security", async ({
  company
}) => {
  const job = await tagJob(company);
  const { client: asOperator, userId } = await employeeSession(company, [
    { module: "Mes", page: null, level: "View" }
  ]);
  const mine = await logOf(company, job.operationId, 1500, {
    createdBy: userId
  });
  const taggedLog = await logOf(company, job.operationId, 1500, {
    createdBy: userId
  });
  await seedBatch(company, (trx) =>
    trx
      .insertInto("partialIdTag")
      .values({
        jobId: job.jobId,
        jobOperationId: job.operationId,
        productionQuantityId: taggedLog,
        itemId: company.assemblyId,
        quantity: 1500,
        containerNumber: 1,
        containerCount: 1,
        companyId: company.companyId,
        createdBy: userId
      })
      .execute()
  );
  await logOf(company, job.operationId, 1500);

  const listed = await getUntaggedLogs(asOperator, {
    companyId: company.companyId,
    jobOperationId: job.operationId,
    userId
  });

  expect(listed.error).toBeNull();
  expect(listed.data?.map((log) => log.id)).toEqual([mine]);
});
