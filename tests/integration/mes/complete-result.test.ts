// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What Log completed (`completeOperationQuantity`) answers on an untracked and
// a batch operation. Without the partial ID tags flag every answer is the one
// the screens have always read: logged rows, a redirect, or an empty body with
// a toast. With it (`returnResult`), the dialog that stays open to save its
// tags gets the result instead. `post` stands in for the
// ERP's posting endpoint, and the stubbed fetch for the strict backflush check
// and the finish's postings.

import { getSessionFlash } from "@carbon/auth/session.server";
import { shouldRevalidate as assemblyPage } from "@mes/routes/x+/assembly.$operationId";
import { shouldRevalidate as operationPage } from "@mes/routes/x+/operation.$operationId";
import { completeOperationQuantity } from "@mes/services/complete.server";
import { path } from "@mes/utils/path";
import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";

type Client = Parameters<typeof completeOperationQuantity>[0]["client"];
type Tracking = "untracked" | "batch";

beforeAll(() => {
  interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const form = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return new Request("http://mes.test/x", { method: "POST", body });
};
/** A redirect's target; null for an answer that is not a redirect. */
const location = (response: unknown) =>
  response instanceof Response ? response.headers.get("Location") : null;
const body = (answer: unknown) => (answer as { data: unknown }).data;

/** The toast a response's flash cookie carries. */
async function toast(response: unknown) {
  const init = (response as { init?: { headers?: Record<string, string> } })
    .init;
  const cookie = init?.headers?.["Set-Cookie"]?.split(";")[0] ?? "";
  const flash = await getSessionFlash(
    new Request("http://mes.test", { headers: { Cookie: cookie } })
  );
  return flash?.result.message;
}

/** A job of 5 assemblies; its one operation finishes at 5. A batch job's
 *  assembly is batch-tracked and has one open lot, as after its first log.
 *  `finishBlocked` puts an unfinished step before the operation, under a
 *  step order that blocks: its finish is refused. */
async function createOperation(
  f: Company,
  tracking: Tracking,
  { finishBlocked = false } = {}
) {
  const job = await createJob(f, tracking, 5);
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  const lotId = `${f.prefix}-lot`;
  await seedBatch(f, async (trx) => {
    const operation = await trx
      .updateTable("jobOperation")
      .set({ operationQuantity: 5, targetQuantity: 5 })
      .where("id", "=", job.operationId)
      .returning("processId")
      .executeTakeFirstOrThrow();
    if (finishBlocked) {
      await trx
        .updateTable("companySettings")
        .set({ stepOrderPolicy: "Block" })
        .where("id", "=", f.companyId)
        .execute();
      const prior = await trx
        .insertInto("jobOperation")
        .values({
          jobId: job.jobId,
          jobMakeMethodId: makeMethod.id,
          processId: operation.processId,
          description: "Prepare",
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperationDependency")
        .values({
          jobId: job.jobId,
          operationId: job.operationId,
          dependsOnId: prior.id,
          companyId: f.companyId
        })
        .execute();
    }
    if (tracking === "untracked") return;
    await trx
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "=", f.assemblyId)
      .execute();
    await trx
      .updateTable("job")
      .set({ status: "In Progress" })
      .where("id", "=", job.jobId)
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
    await trx
      .insertInto("trackedEntity")
      .values({
        id: lotId,
        readableId: "LOT-001",
        quantity: 5,
        status: "Available",
        sourceDocument: "Job",
        sourceDocumentId: job.jobId,
        sourceDocumentReadableId: `J-${tracking}`,
        itemId: f.assemblyId,
        attributes: { Job: job.jobId, "Job Make Method": makeMethod.id },
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    operationId: job.operationId,
    /** What the screen's form sends for its tracking. */
    tracking:
      tracking === "batch"
        ? { trackingType: "Batch", trackedEntityId: lotId }
        : ({} as Record<string, string>)
  };
}

async function setUp(
  client: Client,
  company: Company,
  tracking: Tracking,
  {
    issueError,
    batchError,
    finishBlocked
  }: {
    /** The ERP refuses the operation's material issue with this message. */
    issueError?: string;
    /** The ERP refuses the batch completion's posting with this message. */
    batchError?: string;
    /** The operation's finish is refused (`createOperation`). */
    finishBlocked?: boolean;
  } = {}
) {
  const posts: { name: string; input: Record<string, unknown> }[] = [];
  const post = async (
    name: string,
    _caller: unknown,
    input: Record<string, unknown>
  ) => {
    posts.push({ name, input });
    if (issueError && input.type === "jobOperation") {
      return { data: null, error: { message: issueError } };
    }
    if (batchError && input.type === "jobOperationBatchComplete") {
      return { data: null, error: { message: batchError } };
    }
    return { data: {}, error: null };
  };
  const operation = await createOperation(company, tracking, {
    finishBlocked
  });
  return {
    ...operation,
    /** What the ERP was asked to post. */
    posts,
    complete: (fields: Record<string, string>) =>
      completeOperationQuantity(
        {
          client,
          serviceRole: client,
          db: () => company.db,
          post: post as never
        },
        {
          companyId: company.companyId,
          userId: USER,
          request: form({
            jobOperationId: operation.operationId,
            ...operation.tracking,
            ...fields
          })
        }
      )
  };
}

const ON = { returnResult: "true" };

test("without the flag, an untracked log that does not finish answers the logged rows", async ({
  client,
  company
}) => {
  const { operationId, complete } = await setUp(client, company, "untracked");

  const answer = await complete({ quantity: "1" });

  expect(location(answer)).toBeNull();
  expect(body(answer)).toEqual([
    expect.objectContaining({ jobOperationId: operationId, type: "Production" })
  ]);
  expect(await toast(answer)).toBe("Successfully completed part");
});

test("without the flag, an untracked log that finishes redirects to the MES root", async ({
  client,
  company
}) => {
  const { complete } = await setUp(client, company, "untracked");

  const answer = await complete({ quantity: "5" });

  // The root sends the person on to the first queue they may open.
  expect(location(answer)).toBe(path.to.authenticatedRoot);
});

test("without the flag, a batch log that does not finish redirects to the operation", async ({
  client,
  company
}) => {
  const { operationId, posts, complete } = await setUp(
    client,
    company,
    "batch"
  );

  const answer = await complete({ quantity: "1" });

  expect(location(answer)).toBe(`/x/operation/${operationId}`);
  // The flag shapes the answer only: the posting never carries it.
  expect(posts.map(({ name, input }) => [name, input.type])).toEqual([
    ["issue", "jobOperationBatchComplete"]
  ]);
  expect(posts[0]?.input).not.toHaveProperty("returnResult");
});

test("without the flag, a refused log answers an empty body with its toast", async ({
  client,
  company
}) => {
  const { complete } = await setUp(client, company, "untracked");

  const answer = await complete({
    quantity: "1",
    jobOperationId: "no-such-operation"
  });

  expect(location(answer)).toBeNull();
  expect(body(answer)).toEqual({});
  expect(await toast(answer)).toBe("Job operation not found");
});

// The screens read an empty body as a refused log, as they always have.
test("without the flag, a log whose material issue fails answers an empty body with its toast", async ({
  client,
  company
}) => {
  const { complete } = await setUp(client, company, "untracked", {
    issueError: "No stock to issue"
  });

  const answer = await complete({ quantity: "1" });

  expect(location(answer)).toBeNull();
  expect(body(answer)).toEqual({});
  expect(await toast(answer)).toBe("Units completed, but No stock to issue");
});

test.for(["untracked", "batch"] as const)(
  "with the flag, a log that does not finish stays on the operation (%s)",
  async (tracking, { client, company }) => {
    const { complete } = await setUp(client, company, tracking);

    const answer = await complete({ ...ON, quantity: "1" });

    expect(location(answer)).toBeNull();
    expect(body(answer)).toEqual({
      completed: true,
      redirectTo: null,
      warning: null
    });
  }
);

test.for(["untracked", "batch"] as const)(
  "with the flag, a log that finishes names the page to open next (%s)",
  async (tracking, { client, company }) => {
    const { complete } = await setUp(client, company, tracking);

    const answer = await complete({ ...ON, quantity: "5", from: "/x/active" });

    expect(location(answer)).toBeNull();
    expect(body(answer)).toEqual({
      completed: true,
      redirectTo: "/x/active",
      warning: null
    });
    expect(await toast(answer)).toBe("Operation finished successfully");
  }
);

// Finishing the last operation completes the job, and a reload of either page
// then redirects away (the floor rule) before the dialog saves its tags.
test("with the flag, a log that finishes keeps the operation and assembly pages until the tags are saved", async ({
  client,
  company
}) => {
  const { complete } = await setUp(client, company, "untracked");
  const answer = await complete({ ...ON, quantity: "5", from: "/x/active" });

  // An action's reload stays on the page that sent it.
  const page = new URL("http://mes.test/x/operation/op");
  const reloads = (formAction: string, actionResult: unknown) =>
    [operationPage, assemblyPage].map((shouldRevalidate) =>
      shouldRevalidate({
        formAction,
        actionResult,
        currentUrl: page,
        nextUrl: page,
        defaultShouldRevalidate: true
      } as Parameters<typeof shouldRevalidate>[0])
    );

  expect(reloads(path.to.complete, body(answer))).toEqual([false, false]);
  expect(
    reloads(path.to.partialIdTagsNew, { success: true, tags: [] })
  ).toEqual([false, false]);
});

// The quantity is recorded before the material issue runs. Read as a refused
// log, the dialog would offer to log it again and count the parts twice.
// The record reaches the target, and the database sets the operation Done
// before the material issue runs: the dialog names the next page, or a reload
// would leave before the operator reads the warning.
test.for([
  { quantity: "1", redirectTo: null },
  { quantity: "5", redirectTo: "/x/active" }
])(
  "with the flag, a log whose material issue fails answers logged, with the failure as its warning (quantity $quantity)",
  async ({ quantity, redirectTo }, { client, company }) => {
    const { operationId, complete } = await setUp(
      client,
      company,
      "untracked",
      { issueError: "No stock to issue" }
    );

    const answer = await complete({ ...ON, quantity, from: "/x/active" });

    expect(body(answer)).toEqual({
      completed: true,
      redirectTo,
      warning: "Units completed, but No stock to issue"
    });
    const recorded = await company.db
      .selectFrom("productionQuantity")
      .select("quantity")
      .where("jobOperationId", "=", operationId)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(recorded.map((row) => Number(row.quantity))).toEqual([
      Number(quantity)
    ]);
  }
);

// Nothing is recorded when the ERP refuses the posting: read as logged, the
// dialog would save and print tags for a quantity never logged.
test("with the flag, a batch log whose posting is refused answers success false", async ({
  client,
  company
}) => {
  const { operationId, complete } = await setUp(client, company, "batch", {
    batchError: "Lot is on hold"
  });

  const answer = await complete({ ...ON, quantity: "5", from: "/x/active" });

  expect(location(answer)).toBeNull();
  expect(body(answer)).toMatchObject({
    success: false,
    message: "Lot is on hold"
  });
  expect(body(answer)).not.toHaveProperty("completed");
  const operation = await company.db
    .selectFrom("jobOperation")
    .select("status")
    .where("id", "=", operationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(operation.status).not.toBe("Done");
});

// The ERP posts a batch log's quantity before the finish runs. An untracked
// log's finish cannot be refused this way: its record is refused out of order
// first, and once recorded the database marks the operation Done.
test("with the flag, a batch log whose finish is refused answers logged, with the refusal as its warning", async ({
  client,
  company
}) => {
  const { posts, complete } = await setUp(client, company, "batch", {
    finishBlocked: true
  });

  const answer = await complete({ ...ON, quantity: "5", from: "/x/active" });

  expect(location(answer)).toBeNull();
  expect(body(answer)).toEqual({
    completed: true,
    redirectTo: null,
    warning: 'Finish "Prepare" first'
  });
  expect(posts.map(({ input }) => input.type)).toEqual([
    "jobOperationBatchComplete"
  ]);
});

test("with the flag, a refused log answers success false with its message", async ({
  client,
  company
}) => {
  const { complete } = await setUp(client, company, "untracked");

  const answer = await complete({
    ...ON,
    quantity: "1",
    jobOperationId: "no-such-operation"
  });

  expect(location(answer)).toBeNull();
  expect(body(answer)).toEqual({
    success: false,
    message: "Job operation not found"
  });
  expect(await toast(answer)).toBe("Job operation not found");
});
