// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The traceability reads run as the service role, so row-level security does
// not bound them: each id must be proven to be the caller's company's.
import {
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { loader as expand } from "~/routes/api+/traceability.expand";
import { loader as sidebar } from "~/routes/api+/traceability.sidebar";

const traceabilityViewer = async (company: Company) =>
  (
    await employeeSession(company, [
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
async function recordedOperation(company: Company) {
  const job = await createJob(company);
  const step = await company.db
    .insertInto("jobOperationStep")
    .values({
      name: "Check",
      type: "Task",
      operationId: job.operationId,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const recordIds = [0, 1].map((index) => `${company.prefix}-record-${index}`);
  await seedBatch(company, (trx) =>
    trx
      .insertInto("jobOperationStepRecord")
      .values(
        recordIds.map((id, index) => ({
          id,
          index,
          jobOperationStepId: step.id,
          booleanValue: true,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute()
  );
  return { ...job, recordIds };
}

async function activity(
  company: Company,
  attributes: Record<string, string | number>
) {
  const id = crypto.randomUUID();
  await seedBatch(company, (trx) =>
    trx
      .insertInto("trackedActivity")
      .values({
        id,
        type: "Consume",
        attributes: JSON.stringify(attributes),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

test("an activity's step records are read for the caller's own activity on its own job", async ({
  client,
  company,
  otherCompany
}) => {
  const own = await recordedOperation(company);
  const foreign = await recordedOperation(otherCompany);
  const attributes = (job: typeof own) => ({
    Job: job.jobId,
    "Job Operation": job.operationId
  });
  const headers = await traceabilityViewer(company);
  const stepRecordIds = async (activityId: string) => {
    const response = await get(sidebar, headers, { activityId });
    const body: { stepRecords: { id: string }[] } = await response.json();
    return body.stepRecords.map((record) => record.id);
  };

  expect(await stepRecordIds(await activity(company, attributes(own)))).toEqual(
    own.recordIds
  );
  // An activity of one unit has that unit's records.
  expect(
    await stepRecordIds(
      await activity(company, { ...attributes(own), Unit: 1 })
    )
  ).toEqual([own.recordIds[1]]);
  // Another operation of the same job.
  expect(
    await stepRecordIds(
      await activity(company, { ...attributes(own), "Job Operation": "none" })
    )
  ).toEqual([]);
  for (const activityId of [
    await activity(otherCompany, attributes(foreign)),
    await activity(otherCompany, attributes(own)),
    await activity(company, attributes(foreign)),
    await activity(company, {
      ...attributes(own),
      "Job Operation": foreign.operationId
    }),
    "none",
    ""
  ]) {
    expect(await stepRecordIds(activityId)).toEqual([]);
  }
});

test("a tracked entity's lineage is expanded only for its own company", async ({
  client,
  company,
  otherCompany
}) => {
  const entity = async (owner: Company) => {
    const id = crypto.randomUUID();
    await seedBatch(owner, (trx) =>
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
  const headers = await traceabilityViewer(company);
  const own = await entity(company);
  const response = await get(expand, headers, { trackedEntityId: own });
  expect((await response.json()).entities).toMatchObject([{ id: own }]);
  await expect(
    get(expand, headers, { trackedEntityId: await entity(otherCompany) })
  ).rejects.toMatchObject({ status: 404 });
});
