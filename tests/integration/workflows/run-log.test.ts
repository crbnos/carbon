// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The run log: the two tables that say what a workflow did, and stop it doing
// it twice. An id is unique within a company only, so every write names both.
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { entityValue } from "@carbon/ee/workflows";
import { datetime } from "@carbon/utils/datetime";
import {
  claimStep,
  failInterruptedSteps,
  INTERRUPTED,
  settleStep
} from "@packages/jobs/src/workflows/engine/ledger";
import {
  claimRun,
  failCrashedRun,
  finishRun,
  loadRunContext
} from "@packages/jobs/src/workflows/engine/log";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";

type RunRow = Partial<Insertable<KyselyDatabase["workflowRun"]>>;

const RUN = "run-1";
const STARTED = datetime.timestamp();

/** The same workflow, version and run, by the same ids, in both companies. */
async function runs(t: TwoCompanies, row: RunRow = {}) {
  const workflowId = `${t.company.prefix}-wf`;
  for (const f of [t.company, t.otherCompany]) {
    const { companyId } = f;
    await seedBatch(f, async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("workflow")
        .values({
          id: workflowId,
          companyId,
          name: "Workflow",
          ownerId: USER,
          publishedVersionId: "published",
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("workflowVersion")
        .values(
          ["queued", "published"].map((id, i) => ({
            id,
            companyId,
            workflowId,
            versionNumber: i + 1,
            formatVersion: 3,
            nodes: JSON.stringify([{ id: `${id} in ${companyId}` }]),
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("workflowRun")
        .values({
          id: RUN,
          companyId,
          workflowId,
          workflowVersionId: "queued",
          eventId: "job.status.changed",
          sourceEventId: "pgmq:1",
          ownerId: USER,
          ...row
        })
        .execute();
    });
  }
}

const runOf = (company: Company) =>
  company.db
    .selectFrom("workflowRun")
    .select(["status", "statusReason", "error", "startedAt", "completedAt"])
    .where("id", "=", RUN)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

const stepsOf = (company: Company) =>
  company.db
    .selectFrom("workflowStepRun")
    .select(["nodeId", "itemKey", "status", "error", "input", "output"])
    .where("runId", "=", RUN)
    .where("companyId", "=", company.companyId)
    .orderBy("sequence")
    .execute();

const claim = (
  db: Kysely<KyselyDatabase>,
  company: Company,
  { nodeId = "act", itemKey = "", sequence = 1, input = {} as unknown } = {}
) =>
  claimStep(db, {
    runId: RUN,
    companyId: company.companyId,
    nodeId,
    nodeType: "action",
    itemKey,
    sequence,
    input
  });

test("a queued run is claimed once, however often it is delivered", async ({
  companies,
  company,
  connect,
  otherCompany
}) => {
  await runs(companies);
  const other = await connect();
  const claims = await Promise.all([
    claimRun(company.db, RUN, company.companyId),
    claimRun(other, RUN, company.companyId)
  ]);
  expect(claims.sort()).toEqual([false, true]);
  expect(await runOf(company)).toMatchObject({
    status: "Running",
    startedAt: expect.anything()
  });
  expect(await runOf(otherCompany)).toMatchObject({ status: "Queued" });
});

test("a finished run is never claimed again", async ({
  companies,
  company
}) => {
  await runs(companies, { status: "Succeeded" });
  expect(await claimRun(company.db, RUN, company.companyId)).toBe(false);
  expect(await runOf(company)).toMatchObject({ status: "Succeeded" });
});

test("a run is finished in its own company", async ({
  companies,
  company,
  otherCompany
}) => {
  await runs(companies, { status: "Running" });
  await finishRun(company.db, {
    runId: RUN,
    companyId: company.companyId,
    status: "Failed",
    error: "x".repeat(5000),
    startedAt: STARTED
  });
  const finished = await runOf(company);
  expect(finished).toMatchObject({
    status: "Failed",
    statusReason: null,
    completedAt: expect.anything()
  });
  // Capped: a vendor can echo anything into it.
  expect(finished.error).toBe(`${"x".repeat(4096)}… 904 more characters`);
  expect(await runOf(otherCompany)).toMatchObject({ status: "Running" });
});

test("a run is read with the version it was queued against, in its own company", async ({
  companies,
  company
}) => {
  await runs(companies);
  const context = await loadRunContext(company.db, RUN, company.companyId);
  expect(context).toMatchObject({
    run: { id: RUN, companyId: company.companyId, status: "Queued" },
    publishedVersionId: "published",
    companyGroupId: company.groupId,
    version: { nodes: [{ id: `queued in ${company.companyId}` }] }
  });
  expect(
    await loadRunContext(company.db, "missing", company.companyId)
  ).toBeNull();
});

test("a crash fails a run still open, and leaves a finished one as it ended", async ({
  companies,
  company,
  otherCompany
}) => {
  await runs(companies, { status: "Running" });
  const crash = (company: Company) =>
    failCrashedRun(company.db, RUN, company.companyId, "out of memory");
  await crash(company);
  expect(await runOf(company)).toMatchObject({
    status: "Failed",
    error: "out of memory"
  });
  expect(await runOf(otherCompany)).toMatchObject({ status: "Running" });

  await finishRun(otherCompany.db, {
    runId: RUN,
    companyId: otherCompany.companyId,
    status: "Succeeded",
    startedAt: STARTED
  });
  await crash(otherCompany);
  expect(await runOf(otherCompany)).toMatchObject({
    status: "Succeeded",
    error: null
  });
});

test("a step is claimed once for each node and item, so a replay acts on nothing", async ({
  companies,
  company,
  connect,
  otherCompany
}) => {
  await runs(companies);
  const other = await connect();
  const claims = await Promise.all([
    claim(company.db, company),
    claim(other, company)
  ]);
  expect(claims.map((one) => one.claimed).sort()).toEqual([false, true]);
  expect(await claim(company.db, company, { itemKey: "j1" })).toMatchObject({
    claimed: true
  });
  expect(await claim(company.db, company, { nodeId: "next" })).toMatchObject({
    claimed: true
  });
  // The same run id in another company is another run.
  expect(await claim(otherCompany.db, otherCompany)).toMatchObject({
    claimed: true
  });
});

test("trigger history keeps both custom field snapshots and still masks secrets", async ({
  companies,
  company
}) => {
  await runs(companies);
  const { db, companyId } = company;
  const step = await claimStep(db, {
    runId: RUN,
    companyId,
    nodeId: "start",
    nodeType: "trigger",
    itemKey: "",
    sequence: 0
  });
  if (!step.claimed) throw new Error("not claimed");
  const snapshot = (daily: number) =>
    entityValue("job", "j1", { customFields: { daily, apiKey: "private" } });
  await settleStep(db, {
    stepRunId: step.stepRunId,
    companyId,
    nodeType: "trigger",
    status: "Succeeded",
    output: { before: snapshot(3), after: snapshot(4) },
    startedAt: STARTED
  });
  expect(await stepsOf(company)).toMatchObject([
    {
      output: {
        before: { row: { customFields: { daily: 3, apiKey: "[REDACTED]" } } },
        after: { row: { customFields: { daily: 4, apiKey: "[REDACTED]" } } }
      }
    }
  ]);
});

test("a step keeps no secret it was given or produced", async ({
  companies,
  company
}) => {
  await runs(companies);
  const claimed = await claim(company.db, company, {
    input: { access_token: "at-1", title: "Kickoff" }
  });
  if (!claimed.claimed) throw new Error("not claimed");
  await settleStep(company.db, {
    stepRunId: claimed.stepRunId,
    nodeType: "action",
    companyId: company.companyId,
    status: "Succeeded",
    output: { client_secret: "cs-1", id: "evt_1" },
    startedAt: STARTED
  });
  expect(await stepsOf(company)).toEqual([
    {
      nodeId: "act",
      itemKey: "",
      status: "Succeeded",
      error: null,
      input: { access_token: "[REDACTED]", title: "Kickoff" },
      output: { client_secret: "[REDACTED]", id: "evt_1" }
    }
  ]);
});

test("a step is settled in its own company only", async ({
  companies,
  company,
  otherCompany
}) => {
  await runs(companies);
  const claimed = await claim(otherCompany.db, otherCompany);
  if (!claimed.claimed) throw new Error("not claimed");
  await settleStep(company.db, {
    stepRunId: claimed.stepRunId,
    nodeType: "action",
    companyId: company.companyId,
    status: "Succeeded",
    startedAt: STARTED
  });
  expect(await stepsOf(otherCompany)).toMatchObject([{ status: "Running" }]);
});

test("a step left open fails as interrupted, and a settled one stays as it ended", async ({
  companies,
  company,
  otherCompany
}) => {
  await runs(companies);
  const done = await claim(company.db, company, {
    nodeId: "done"
  });
  if (!done.claimed) throw new Error("not claimed");
  await settleStep(company.db, {
    stepRunId: done.stepRunId,
    nodeType: "action",
    companyId: company.companyId,
    status: "Succeeded",
    startedAt: STARTED
  });
  await claim(company.db, company, {
    nodeId: "open",
    sequence: 2
  });
  await claim(otherCompany.db, otherCompany, { nodeId: "open" });

  expect(await failInterruptedSteps(company.db, RUN, company.companyId)).toBe(
    1
  );
  expect(await stepsOf(company)).toMatchObject([
    { nodeId: "done", status: "Succeeded", error: null },
    { nodeId: "open", status: "Failed", error: INTERRUPTED }
  ]);
  expect(await stepsOf(otherCompany)).toMatchObject([{ status: "Running" }]);
});
