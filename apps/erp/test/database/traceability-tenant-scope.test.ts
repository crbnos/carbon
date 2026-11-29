// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The traceability reads run as the service role, so row-level security does
// not bound them: each id must be proven to be the caller's company's.
import { expect } from "vitest";
import { loader as expand } from "~/routes/api+/traceability.expand";
import { loader as sidebar } from "~/routes/api+/traceability.sidebar";
import {
  alwaysPostFixture,
  type Fixture,
  jobFixture,
  seed,
  USER
} from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";
import { employeeSession } from "./fixtures/session";

const traceabilityViewer = async (f: Fixture) =>
  (
    await employeeSession(f, [
      { module: "Inventory", page: "inventory.traceability", level: "View" }
    ])
  ).headers;

const get = async (
  loader: typeof sidebar,
  headers: Record<string, string>,
  query: Record<string, string>
) =>
  loader({
    request: new Request(
      `http://localhost/api/traceability?${new URLSearchParams(query)}`,
      { headers }
    ),
    params: {},
    context: {}
  } as unknown as Parameters<typeof loader>[0]);

/** A job operation with a step recorded for its first and second unit. */
async function recordedOperation(f: Fixture) {
  const job = await jobFixture(f);
  const step = await f.db
    .insertInto("jobOperationStep")
    .values({
      name: "Check",
      type: "Task",
      operationId: job.operationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const recordIds = [0, 1].map((index) => `${f.prefix}-record-${index}`);
  await seed(f, (trx) =>
    trx
      .insertInto("jobOperationStepRecord")
      .values(
        recordIds.map((id, index) => ({
          id,
          index,
          jobOperationStepId: step.id,
          booleanValue: true,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute()
  );
  return { ...job, recordIds };
}

async function activity(
  f: Fixture,
  attributes: Record<string, string | number>
) {
  const id = crypto.randomUUID();
  await seed(f, (trx) =>
    trx
      .insertInto("trackedActivity")
      .values({
        id,
        type: "Consume",
        attributes: JSON.stringify(attributes),
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

postgrestTest(
  "an activity's step records are read for the caller's own activity on its own job",
  async () => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const own = await recordedOperation(f);
      const foreign = await recordedOperation(other);
      const attributes = (job: typeof own) => ({
        Job: job.jobId,
        "Job Operation": job.operationId
      });
      const headers = await traceabilityViewer(f);
      const stepRecordIds = async (activityId: string) => {
        const response = await get(sidebar, headers, { activityId });
        const body: { stepRecords: { id: string }[] } = await response.json();
        return body.stepRecords.map((record) => record.id);
      };

      expect(await stepRecordIds(await activity(f, attributes(own)))).toEqual(
        own.recordIds
      );
      // An activity of one unit has that unit's records.
      expect(
        await stepRecordIds(await activity(f, { ...attributes(own), Unit: 1 }))
      ).toEqual([own.recordIds[1]]);
      // Another operation of the same job.
      expect(
        await stepRecordIds(
          await activity(f, { ...attributes(own), "Job Operation": "none" })
        )
      ).toEqual([]);
      for (const activityId of [
        await activity(other, attributes(foreign)),
        await activity(other, attributes(own)),
        await activity(f, attributes(foreign)),
        await activity(f, {
          ...attributes(own),
          "Job Operation": foreign.operationId
        }),
        "none",
        ""
      ]) {
        expect(await stepRecordIds(activityId)).toEqual([]);
      }
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

postgrestTest(
  "a tracked entity's lineage is expanded only for its own company",
  async () => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const entity = async (owner: Fixture) => {
        const id = crypto.randomUUID();
        await seed(owner, (trx) =>
          trx
            .insertInto("trackedEntity")
            .values({
              id,
              quantity: 1,
              sourceDocument: "Item",
              sourceDocumentId: owner.partId,
              itemId: owner.partId,
              companyId: owner.companyId,
              createdBy: USER
            })
            .execute()
        );
        return id;
      };
      const headers = await traceabilityViewer(f);
      const own = await entity(f);
      const response = await get(expand, headers, { trackedEntityId: own });
      expect((await response.json()).entities).toMatchObject([{ id: own }]);
      await expect(
        get(expand, headers, { trackedEntityId: await entity(other) })
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
