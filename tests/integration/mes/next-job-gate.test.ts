// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// "Workers must take the next job" against the live queue
// (get_active_job_operations_by_location): jobs J-1 and J-2 wait on one work
// center at priority 1 and 2, so J-1 is next. Any job opens; only Start waits.

import { getSessionFlash } from "@carbon/auth/session.server";
import { loader as operationPage } from "@mes/routes/x+/operation.$operationId";
import { productionEventAction } from "@mes/services/production-event.server";
import { nextJobRefusal } from "@packages/lib/src/production/next-job";
import {
  type Company,
  createJob,
  createWorkCenter,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

async function queue(company: Company) {
  const workCenterId = await createWorkCenter(company);
  const jobs = [await createJob(company, "1"), await createJob(company, "2")];
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ requireNextJob: true })
      .where("id", "=", company.companyId)
      .execute();
    for (const [index, job] of jobs.entries()) {
      await trx
        .updateTable("job")
        .set({ status: "Ready" })
        .where("id", "=", job.jobId)
        .where("companyId", "=", company.companyId)
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({ workCenterId, status: "Ready", priority: index + 1 })
        .where("id", "=", job.operationId)
        .where("companyId", "=", company.companyId)
        .execute();
    }
  });
  return {
    workCenterId,
    firstJobId: jobs[0]!.jobId,
    first: jobs[0]!.operationId,
    second: jobs[1]!.operationId
  };
}

const mayNotSetPriorities = () => false;

test("refuses an operation that is not its work center's next job, naming the next one", async ({
  client,
  company
}) => {
  const { second } = await queue(company);
  expect(
    await nextJobRefusal(client, mayNotSetPriorities, {
      companyId: company.companyId,
      jobOperationId: second
    })
  ).toBe(`J-1 is next on ${company.prefix} bench`);
});

test("allows the work center's next job", async ({ client, company }) => {
  const { first } = await queue(company);
  expect(
    await nextJobRefusal(client, mayNotSetPriorities, {
      companyId: company.companyId,
      jobOperationId: first
    })
  ).toBeNull();
});

// The service role reads the queue, and a single-column foreign key lets
// another company's job name this location and work center.
test("another company's job on this location never becomes the next job", async ({
  client,
  company,
  otherCompany
}) => {
  const { workCenterId, first } = await queue(company);
  const stray = await createJob(otherCompany, "9");
  await seedBatch(otherCompany, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Ready", locationId: company.locationId })
      .where("id", "=", stray.jobId)
      .where("companyId", "=", otherCompany.companyId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ workCenterId, status: "Ready", priority: 0 })
      .where("id", "=", stray.operationId)
      .where("companyId", "=", otherCompany.companyId)
      .execute();
  });

  expect(
    await nextJobRefusal(client, mayNotSetPriorities, {
      companyId: company.companyId,
      jobOperationId: first
    })
  ).toBeNull();
});

test("allows a user who may set priorities", async ({ client, company }) => {
  const { second } = await queue(company);
  expect(
    await nextJobRefusal(client, () => true, {
      companyId: company.companyId,
      jobOperationId: second
    })
  ).toBeNull();
});

// Resuming work already begun is never held back by the queue.
test("allows an operation that already has time on it", async ({
  client,
  company
}) => {
  const { second } = await queue(company);
  await seedBatch(company, (trx) =>
    trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: second,
        type: "Labor",
        startTime: "2026-12-08T08:00:00Z",
        endTime: "2026-12-08T09:00:00Z",
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  expect(
    await nextJobRefusal(client, mayNotSetPriorities, {
      companyId: company.companyId,
      jobOperationId: second
    })
  ).toBeNull();
});

/**
 * Opens the operation's page as an operator who may not set priorities:
 * where it leaves them, and the block its Start shows. The page sends the
 * operator on to itself once, with the first unit picked.
 */
async function open(company: Company, operationId: string) {
  const { headers } = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "Edit" }
  ]);
  const page = `/x/operation/${operationId}`;
  let url = new URL(`http://mes.test${page}`);
  for (let hop = 0; hop < 2; hop++) {
    try {
      const data = await callRoute(
        operationPage,
        new Request(url, { headers }),
        {
          params: { operationId }
        }
      );
      return { path: url.pathname, nextJobBlock: data.gates.nextJob };
    } catch (thrown) {
      if (!(thrown instanceof Response)) throw thrown;
      url = new URL(thrown.headers.get("Location")!, url);
      if (url.pathname !== page) return { path: url.pathname };
    }
  }
  throw new Error("The page kept sending the operator on to itself");
}

test("an operation that is not next opens, and its Start shows the job that is", async ({
  company
}) => {
  const { second, firstJobId } = await queue(company);
  expect(await open(company, second)).toEqual({
    path: `/x/operation/${second}`,
    nextJobBlock: {
      nextJob: "J-1",
      workCenterName: `${company.prefix} bench`,
      jobIds: [firstJobId],
      batchIds: []
    }
  });
});

test("the next operation opens with no block on its Start", async ({
  company
}) => {
  const { first } = await queue(company);
  expect(await open(company, first)).toEqual({
    path: `/x/operation/${first}`,
    nextJobBlock: null
  });
});

/** The toast a response's flash cookie carries (a `data` result or a redirect). */
async function toast(response: unknown) {
  const header =
    response instanceof Response
      ? response.headers.get("Set-Cookie")
      : (response as { init?: { headers?: Record<string, string> } }).init
          ?.headers?.["Set-Cookie"];
  const cookie = header?.split(";")[0] ?? "";
  const flash = await getSessionFlash(
    new Request("http://mes.test", { headers: { Cookie: cookie } })
  );
  return flash?.result.message;
}

// Opening is allowed, so the timer is the gate.
test("Start on an operation that is not next is refused and writes no timer", async ({
  client,
  company
}) => {
  const { second } = await queue(company);
  const body = new FormData();
  body.set("jobOperationId", second);
  body.set("type", "Labor");
  body.set("action", "Start");
  const response = await productionEventAction(
    {
      client,
      serviceRole: client,
      db: () => company.db,
      permitted: async () => false,
      numberUnit: async () => undefined
    },
    {
      companyId: company.companyId,
      userId: USER,
      request: new Request("http://mes.test/x", { method: "POST", body }),
      formData: body
    }
  );
  expect(await toast(response)).toBe(`J-1 is next on ${company.prefix} bench`);
  expect(
    await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([]);
});
