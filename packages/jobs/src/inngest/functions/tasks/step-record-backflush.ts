// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Recording a job operation step issues the untracked parts the step owns,
// one unit's worth at a time (`readStepRecordIssues`). The record has
// committed when this runs: a failed issue never undoes it, the part stays
// manually issuable.

import { posting } from "@carbon/api/postings.server";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import type { Events } from "@carbon/lib/events";
import {
  readStepRecordIssues,
  type StepRecordIssue
} from "@carbon/lib/production/step-backflush-read";
import { NonRetriableError, staticSchema } from "inngest";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";

type StepRecordBackflush = Events["carbon/step-record-backflush"]["data"];

/** `step.run`, or a plain call in a test. */
export type RunStep = <T>(id: string, fn: () => Promise<T>) => Promise<T>;

// A posting refused for a reason a retry can outlast: busy or down. Missing
// stock or a closed job is final.
const retriable = new Set([409, 429, 500, 503]);

/**
 * Plans the step's issues once, then posts each in its own step, all at once:
 * a step is one invocation, so in turn they would cost a round trip each.
 * Every issue locks the job operation before its material, so they cannot
 * deadlock, only take turns. A step that retries reposts against the same
 * plan: the posting issues only what still reaches the plan's
 * `maxQuantityIssued`, so nothing is issued twice. One material's failure
 * never stops the others.
 */
export async function backflushStepRecord(
  db: Kysely<KyselyDatabase>,
  data: StepRecordBackflush,
  run: RunStep
) {
  const issues = await run("plan", () => readStepRecordIssues(db, data));
  const settled = await Promise.allSettled(
    issues.map((issue) =>
      run(`issue-${issue.materialId}`, () => issueOne(db, data, issue))
    )
  );
  const failed = settled.flatMap((outcome, i) =>
    outcome.status === "rejected"
      ? [
          {
            materialId: issues[i]!.materialId,
            message:
              outcome.reason instanceof Error
                ? outcome.reason.message
                : String(outcome.reason)
          }
        ]
      : []
  );
  return { issued: issues.length - failed.length, failed };
}

async function issueOne(
  db: Kysely<KyselyDatabase>,
  { companyId, userId }: StepRecordBackflush,
  issue: StepRecordIssue
) {
  const issued = await posting(
    "issue",
    { db, companyId, userId },
    {
      id: issue.operationId,
      type: "partToOperation",
      itemId: issue.itemId,
      materialId: issue.materialId,
      quantity: issue.quantity,
      adjustmentType: "Negative Adjmt.",
      maxQuantityIssued: issue.maxQuantityIssued
    }
  );
  if (issued.error) {
    if (retriable.has(issued.error.status)) throw issued.error;
    throw new NonRetriableError(issued.error.message);
  }
  return null;
}

export const stepRecordBackflushFunction = inngest.createFunction(
  {
    id: "step-record-backflush",
    retries: 3,
    // Each issue holds its material's row lock and a pooled connection.
    concurrency: [{ key: "event.data.companyId", limit: 4 }],
    triggers: {
      event: "carbon/step-record-backflush",
      schema: staticSchema<StepRecordBackflush>()
    }
  },
  async ({ event, step, logger }) => {
    const run: RunStep = (id, fn) =>
      step.run(id, fn) as Promise<Awaited<ReturnType<typeof fn>>>;
    const result = await backflushStepRecord(
      getJobDatabaseClient(),
      event.data,
      run
    );
    if (result.failed.length > 0) {
      logger.warn("Step record backflush left parts unissued", {
        jobOperationStepId: event.data.jobOperationStepId,
        failed: result.failed
      });
    }
    return result;
  }
);
