// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The run log: the two tables that say what a workflow did, and stop it doing
// it twice. An id is unique within a company only, so every write names both.
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { datetime } from "@carbon/utils";
import { type Insertable, sql } from "kysely";
import { expect } from "vitest";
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
import { type Fixture, seed, USER } from "../fixtures/always-post";
import { connectLocalTestDatabase } from "../fixtures/local-database";
import { type TwoCompanies, twoCompanyTest } from "../two-companies";

type RunRow = Partial<Insertable<KyselyDatabase["workflowRun"]>>;

const RUN = "run-1";
const STARTED = datetime.timestamp();

/** The same workflow, version and run, by the same ids, in both companies. */
async function runs(t: TwoCompanies, row: RunRow = {}) {
  const workflowId = `${t.ours.prefix}-wf`;
  for (const f of [t.ours, t.theirs]) {
    const { companyId } = f;
    await seed(f, async (trx) => {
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

const runOf = (f: Fixture) =>
  f.db
    .selectFrom("workflowRun")
    .select(["status", "statusReason", "error", "startedAt", "completedAt"])
    .where("id", "=", RUN)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

const stepsOf = (f: Fixture) =>
  f.db
    .selectFrom("workflowStepRun")
    .select(["nodeId", "itemKey", "status", "error", "input", "output"])
    .where("runId", "=", RUN)
    .where("companyId", "=", f.companyId)
    .orderBy("sequence")
    .execute();

const claim = (
  db: Kysely<KyselyDatabase>,
  f: Fixture,
  { nodeId = "act", itemKey = "", sequence = 1, input = {} as unknown } = {}
) =>
  claimStep(db, {
    runId: RUN,
    companyId: f.companyId,
    nodeId,
    nodeType: "action",
    itemKey,
    sequence,
    input
  });

twoCompanyTest(
  "a queued run is claimed once, however often it is delivered",
  async (t) => {
    await runs(t);
    const other = await connectLocalTestDatabase();
    try {
      const claims = await Promise.all([
        claimRun(t.ours.db, RUN, t.ours.companyId),
        claimRun(other, RUN, t.ours.companyId)
      ]);
      expect(claims.sort()).toEqual([false, true]);
    } finally {
      await other.destroy();
    }
    expect(await runOf(t.ours)).toMatchObject({
      status: "Running",
      startedAt: expect.anything()
    });
    expect(await runOf(t.theirs)).toMatchObject({ status: "Queued" });
  }
);

twoCompanyTest("a finished run is never claimed again", async (t) => {
  await runs(t, { status: "Succeeded" });
  expect(await claimRun(t.ours.db, RUN, t.ours.companyId)).toBe(false);
  expect(await runOf(t.ours)).toMatchObject({ status: "Succeeded" });
});

twoCompanyTest("a run is finished in its own company", async (t) => {
  await runs(t, { status: "Running" });
  await finishRun(t.ours.db, {
    runId: RUN,
    companyId: t.ours.companyId,
    status: "Failed",
    error: "x".repeat(5000),
    startedAt: STARTED
  });
  const finished = await runOf(t.ours);
  expect(finished).toMatchObject({
    status: "Failed",
    statusReason: null,
    completedAt: expect.anything()
  });
  // Capped: a vendor can echo anything into it.
  expect(finished.error).toBe(`${"x".repeat(4096)}… 904 more characters`);
  expect(await runOf(t.theirs)).toMatchObject({ status: "Running" });
});

twoCompanyTest(
  "a run is read with the version it was queued against, in its own company",
  async (t) => {
    await runs(t);
    const context = await loadRunContext(t.ours.db, RUN, t.ours.companyId);
    expect(context).toMatchObject({
      run: { id: RUN, companyId: t.ours.companyId, status: "Queued" },
      publishedVersionId: "published",
      companyGroupId: t.ours.groupId,
      version: { nodes: [{ id: `queued in ${t.ours.companyId}` }] }
    });
    expect(
      await loadRunContext(t.ours.db, "missing", t.ours.companyId)
    ).toBeNull();
  }
);

twoCompanyTest(
  "a crash fails a run still open, and leaves a finished one as it ended",
  async (t) => {
    await runs(t, { status: "Running" });
    const crash = (f: Fixture) =>
      failCrashedRun(f.db, RUN, f.companyId, "out of memory");
    await crash(t.ours);
    expect(await runOf(t.ours)).toMatchObject({
      status: "Failed",
      error: "out of memory"
    });
    expect(await runOf(t.theirs)).toMatchObject({ status: "Running" });

    await finishRun(t.theirs.db, {
      runId: RUN,
      companyId: t.theirs.companyId,
      status: "Succeeded",
      startedAt: STARTED
    });
    await crash(t.theirs);
    expect(await runOf(t.theirs)).toMatchObject({
      status: "Succeeded",
      error: null
    });
  }
);

twoCompanyTest(
  "a step is claimed once for each node and item, so a replay acts on nothing",
  async (t) => {
    await runs(t);
    const other = await connectLocalTestDatabase();
    try {
      const claims = await Promise.all([
        claim(t.ours.db, t.ours),
        claim(other, t.ours)
      ]);
      expect(claims.map((one) => one.claimed).sort()).toEqual([false, true]);
    } finally {
      await other.destroy();
    }
    expect(await claim(t.ours.db, t.ours, { itemKey: "j1" })).toMatchObject({
      claimed: true
    });
    expect(await claim(t.ours.db, t.ours, { nodeId: "next" })).toMatchObject({
      claimed: true
    });
    // The same run id in another company is another run.
    expect(await claim(t.theirs.db, t.theirs)).toMatchObject({ claimed: true });
  }
);

twoCompanyTest(
  "a step keeps no secret it was given or produced",
  async (t) => {
    await runs(t);
    const claimed = await claim(t.ours.db, t.ours, {
      input: { access_token: "at-1", title: "Kickoff" }
    });
    if (!claimed.claimed) throw new Error("not claimed");
    await settleStep(t.ours.db, {
      stepRunId: claimed.stepRunId,
      companyId: t.ours.companyId,
      status: "Succeeded",
      output: { client_secret: "cs-1", id: "evt_1" },
      startedAt: STARTED
    });
    expect(await stepsOf(t.ours)).toEqual([
      {
        nodeId: "act",
        itemKey: "",
        status: "Succeeded",
        error: null,
        input: { access_token: "[REDACTED]", title: "Kickoff" },
        output: { client_secret: "[REDACTED]", id: "evt_1" }
      }
    ]);
  }
);

twoCompanyTest("a step is settled in its own company only", async (t) => {
  await runs(t);
  const claimed = await claim(t.theirs.db, t.theirs);
  if (!claimed.claimed) throw new Error("not claimed");
  await settleStep(t.ours.db, {
    stepRunId: claimed.stepRunId,
    companyId: t.ours.companyId,
    status: "Succeeded",
    startedAt: STARTED
  });
  expect(await stepsOf(t.theirs)).toMatchObject([{ status: "Running" }]);
});

twoCompanyTest(
  "a step left open fails as interrupted, and a settled one stays as it ended",
  async (t) => {
    await runs(t);
    const done = await claim(t.ours.db, t.ours, { nodeId: "done" });
    if (!done.claimed) throw new Error("not claimed");
    await settleStep(t.ours.db, {
      stepRunId: done.stepRunId,
      companyId: t.ours.companyId,
      status: "Succeeded",
      startedAt: STARTED
    });
    await claim(t.ours.db, t.ours, { nodeId: "open", sequence: 2 });
    await claim(t.theirs.db, t.theirs, { nodeId: "open" });

    expect(
      await failInterruptedSteps(t.ours.db, RUN, t.ours.companyId)
    ).toBe(1);
    expect(await stepsOf(t.ours)).toMatchObject([
      { nodeId: "done", status: "Succeeded", error: null },
      { nodeId: "open", status: "Failed", error: INTERRUPTED }
    ]);
    expect(await stepsOf(t.theirs)).toMatchObject([{ status: "Running" }]);
  }
);
