// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A run as the queue and the builder start one. No JWT secret is set, so the
// owner's client cannot be made: a run that gets as far as acting as its owner
// crashes there, and one that does not was stopped first.
import { type TwoCompanies } from "@e2e/helpers/callers";
import { type Company, seed, USER } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import {
  executeWorkflowRun,
  type RunPayload
} from "@packages/jobs/src/workflows/engine/execute";
import { executeManualWorkflowRun } from "@packages/jobs/src/workflows/engine/manual";
import { sql } from "kysely";
import { afterAll, beforeEach, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_JWT_SECRET", "");
  vi.stubEnv("CARBON_EDITION", "enterprise");
});

beforeEach(() => vi.stubEnv("SUPABASE_JWT_SECRET", ""));
afterAll(() => vi.unstubAllEnvs());

const NO_OWNER = "SUPABASE_JWT_SECRET is required for user-scoped clients";
const logger = { info: () => undefined, error: () => undefined };

const trigger = {
  kind: "record" as const,
  table: "job",
  recordId: "j1",
  operation: "UPDATE" as const,
  record: { id: "j1" },
  before: { id: "j1", status: "Draft" },
  after: { id: "j1", status: "Ready" }
};

/** A workflow of `f`'s company whose owner published `published`, and a run
 *  queued against its version "v1". */
async function queued(
  company: Company,
  { published = "v1" as string | null, status = "Queued" } = {}
): Promise<RunPayload> {
  const { companyId } = company;
  const payload: RunPayload = {
    runId: `${company.prefix}-run`,
    companyId,
    workflowId: `${company.prefix}-wf`,
    workflowVersionId: "v1",
    eventId: "job.status.changed",
    ownerId: USER,
    sourceEventId: "pgmq:1",
    trigger
  };
  await seed({ db: fixtureDatabase(company.db) }, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("workflow")
      .values({
        id: payload.workflowId,
        companyId,
        name: "Workflow",
        ownerId: USER,
        publishedVersionId: published,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("workflowVersion")
      .values({
        id: "v1",
        companyId,
        workflowId: payload.workflowId,
        versionNumber: 1,
        formatVersion: 3,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("workflowRun")
      .values({
        id: payload.runId,
        companyId,
        workflowId: payload.workflowId,
        workflowVersionId: "v1",
        eventId: payload.eventId,
        sourceEventId: payload.sourceEventId,
        ownerId: USER,
        status
      })
      .execute();
  });
  return payload;
}

/** Runs the payload, and the ids of the durable steps it took. */
async function execute(payload: RunPayload) {
  const ids: string[] = [];
  const result = await executeWorkflowRun({
    payload,
    logger,
    step: {
      run: async (id, handler) => {
        ids.push(id);
        return handler();
      }
    }
  }).catch((error: Error) => error.message);
  return { result, ids };
}

const runOf = (payload: RunPayload, t: TwoCompanies) =>
  t.company.db
    .selectFrom("workflowRun")
    .select(["status", "statusReason", "startedAt"])
    .where("id", "=", payload.runId)
    .where("companyId", "=", payload.companyId)
    .executeTakeFirstOrThrow();

// The step ids are Inngest's replay contract.
test("a queued run is claimed, then acts as its owner", async ({
  companies,
  company
}) => {
  const payload = await queued(company);
  expect(await execute(payload)).toEqual({
    result: NO_OWNER,
    ids: ["load", "custom-fields"]
  });
  expect(await runOf(payload, companies)).toMatchObject({
    status: "Running",
    startedAt: expect.anything()
  });
});

test("a second delivery runs nothing", async ({ company }) => {
  const payload = await queued(company, { status: "Running" });
  expect(await execute(payload)).toEqual({
    result: { runId: payload.runId, status: "Duplicate", steps: 0 },
    ids: ["load"]
  });
});

for (const [why, published, statusReason] of [
  [
    "was unpublished",
    null,
    "This workflow was unpublished before the run started."
  ],
  [
    "has another version published",
    "v2",
    "This run's version is not the workflow's published version."
  ]
] as const) {
  test(`a run whose workflow ${why} is skipped`, async ({
    companies,
    company
  }) => {
    const payload = await queued(company, { published });
    expect(await execute(payload)).toEqual({
      result: { runId: payload.runId, status: "Skipped", steps: 0 },
      ids: ["load"]
    });
    expect(await runOf(payload, companies)).toMatchObject({
      status: "Skipped",
      statusReason,
      startedAt: null
    });
  });
}

test("a payload that names another company's run finds none, and leaves it queued", async ({
  companies,
  company,
  otherCompany
}) => {
  const theirs = await queued(otherCompany);
  expect(await execute({ ...theirs, companyId: company.companyId })).toEqual({
    result: "Workflow run not found",
    ids: ["load"]
  });
  expect(await runOf(theirs, companies)).toMatchObject({ status: "Queued" });
});

// The builder's own button. Its side effects are real, so its history is too.
test("a test run is recorded as one, and closed when it crashes", async ({
  company
}) => {
  const { workflowId } = await queued(company);
  await expect(
    executeManualWorkflowRun({
      definition: { formatVersion: 3, nodes: [], edges: [] } as never,
      companyId: company.companyId,
      companyGroupId: company.groupId,
      ownerId: USER,
      workflowId,
      workflowVersionId: "v1",
      eventId: "job.status.changed",
      triggerNodeId: "t1",
      trigger,
      logger
    })
  ).rejects.toThrow(NO_OWNER);

  expect(
    await company.db
      .selectFrom("workflowRun")
      .select([
        "companyId",
        "workflowVersionId",
        "sourceEventId",
        "triggerTable",
        "triggerRecordId",
        "status",
        "error"
      ])
      .where("workflowId", "=", workflowId)
      .where("isTest", "=", true)
      .execute()
  ).toEqual([
    {
      companyId: company.companyId,
      workflowVersionId: "v1",
      sourceEventId: expect.stringMatching(/^manual:/),
      triggerTable: "job",
      triggerRecordId: "j1",
      status: "Failed",
      error: NO_OWNER
    }
  ]);
});
