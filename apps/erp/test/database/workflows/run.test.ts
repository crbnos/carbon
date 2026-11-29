// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A run as the queue and the builder start one. No JWT secret is set, so the
// owner's client cannot be made: a run that gets as far as acting as its owner
// crashes there, and one that does not was stopped first.
import { sql } from "kysely";
import { afterAll, beforeEach, expect, vi } from "vitest";
import {
  executeWorkflowRun,
  type RunPayload
} from "@packages/jobs/src/workflows/engine/execute";
import { executeManualWorkflowRun } from "@packages/jobs/src/workflows/engine/manual";
import { type Fixture, seed, USER } from "../fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "../two-companies";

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
  f: Fixture,
  { published = "v1" as string | null, status = "Queued" } = {}
): Promise<RunPayload> {
  const { companyId } = f;
  const payload: RunPayload = {
    runId: `${f.prefix}-run`,
    companyId,
    workflowId: `${f.prefix}-wf`,
    workflowVersionId: "v1",
    eventId: "job.status.changed",
    ownerId: USER,
    sourceEventId: "pgmq:1",
    trigger
  };
  await seed(f, async (trx) => {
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
  t.ours.db
    .selectFrom("workflowRun")
    .select(["status", "statusReason", "startedAt"])
    .where("id", "=", payload.runId)
    .where("companyId", "=", payload.companyId)
    .executeTakeFirstOrThrow();

// The step ids are Inngest's replay contract.
twoCompanyTest("a queued run is claimed, then acts as its owner", async (t) => {
  const payload = await queued(t.ours);
  expect(await execute(payload)).toEqual({
    result: NO_OWNER,
    ids: ["load", "custom-fields"]
  });
  expect(await runOf(payload, t)).toMatchObject({
    status: "Running",
    startedAt: expect.anything()
  });
});

twoCompanyTest("a second delivery runs nothing", async (t) => {
  const payload = await queued(t.ours, { status: "Running" });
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
  twoCompanyTest(`a run whose workflow ${why} is skipped`, async (t) => {
    const payload = await queued(t.ours, { published });
    expect(await execute(payload)).toEqual({
      result: { runId: payload.runId, status: "Skipped", steps: 0 },
      ids: ["load"]
    });
    expect(await runOf(payload, t)).toMatchObject({
      status: "Skipped",
      statusReason,
      startedAt: null
    });
  });
}

twoCompanyTest(
  "a payload that names another company's run finds none, and leaves it queued",
  async (t) => {
    const theirs = await queued(t.theirs);
    expect(
      await execute({ ...theirs, companyId: t.ours.companyId })
    ).toEqual({ result: "Workflow run not found", ids: ["load"] });
    expect(await runOf(theirs, t)).toMatchObject({ status: "Queued" });
  }
);

// The builder's own button. Its side effects are real, so its history is too.
twoCompanyTest(
  "a test run is recorded as one, and closed when it crashes",
  async (t) => {
    const { workflowId } = await queued(t.ours);
    await expect(
      executeManualWorkflowRun({
        definition: { formatVersion: 3, nodes: [], edges: [] } as never,
        companyId: t.ours.companyId,
        companyGroupId: t.ours.groupId,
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
      await t.ours.db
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
        companyId: t.ours.companyId,
        workflowVersionId: "v1",
        sourceEventId: expect.stringMatching(/^manual:/),
        triggerTable: "job",
        triggerRecordId: "j1",
        status: "Failed",
        error: NO_OWNER
      }
    ]);
  }
);
