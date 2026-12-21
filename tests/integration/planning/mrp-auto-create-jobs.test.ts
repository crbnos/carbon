// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// MRP makes the jobs of the items set to create their own (`autoCreateJobs`),
// from the suggestions the run left, and a second run makes nothing new.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { setMethod } from "@tests/helpers/method";
import { seedPlanningAction, seedPlanningWeeks } from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import { makeAutoJobs, releaseAutoJobs } from "~/utils/mrp-auto-create.server";

/** The assembly takes two of the part, and the company has a job sequence. */
async function madeAssembly(company: Company) {
  await setMethod(company, company.assemblyId, {
    operation: "Assemble",
    uses: [{ itemId: company.partId, quantity: 2 }]
  });
  await seedBatch(company, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "job",
        name: "Job",
        prefix: "J-",
        companyId: company.companyId
      })
      .execute()
  );
}

/** MRP's suggestion to make ten of the assembly in its first week. */
async function suggestMake(company: Company) {
  const [first] = await seedPlanningWeeks(company, 1, "2092-01-06");
  return seedPlanningAction(company, {
    key: "make",
    type: "Make",
    itemId: company.assemblyId,
    periodId: first!.id,
    suggestedDate: first!.startDate,
    suggestedQuantity: 10
  });
}

async function setAutoCreate(
  company: Company,
  autoCreateJobs: "Off" | "Create" | "Create and release"
) {
  await seedBatch(company, (trx) =>
    trx
      .updateTable("itemPlanning")
      .set({ autoCreateJobs })
      .where("itemId", "=", company.assemblyId)
      .where("locationId", "=", company.locationId)
      .execute()
  );
}

/** One MRP run's make and release, as the Inngest steps do them. */
async function run(company: Company) {
  const input = {
    companyId: company.companyId,
    locationId: company.locationId,
    userId: USER
  };
  const jobIds = await makeAutoJobs(input);
  if (jobIds.length > 0) await releaseAutoJobs({ ...input, jobIds });
}

const jobsOf = (company: Company) =>
  company.db
    .selectFrom("job")
    .select([
      "itemId",
      "status",
      "quantity",
      "startDate",
      "dueDate",
      "createdByMrp"
    ])
    .where("companyId", "=", company.companyId)
    .execute();

const actionStatus = (company: Company, id: string) =>
  company.db
    .selectFrom("planningAction")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

test("an item set to create gets a planned job from its suggestion, and a second run makes no more", async ({
  company
}) => {
  await madeAssembly(company);
  const actionId = await suggestMake(company);
  await setAutoCreate(company, "Create");

  await run(company);

  const jobs = await jobsOf(company);
  // Sized and dated as the suggestion: ten, starting the week it was for.
  expect(jobs).toEqual([
    {
      itemId: company.assemblyId,
      status: "Planned",
      quantity: 10,
      startDate: "2092-01-06",
      dueDate: "2092-01-06",
      createdByMrp: true
    }
  ]);
  expect(await actionStatus(company, actionId)).toEqual({ status: "Actioned" });

  await run(company);

  expect(await jobsOf(company)).toHaveLength(1);
});

test("an item left Off keeps its suggestion and gets no job", async ({
  company
}) => {
  await madeAssembly(company);
  const actionId = await suggestMake(company);
  await setAutoCreate(company, "Off");

  await run(company);

  expect(await jobsOf(company)).toEqual([]);
  expect(await actionStatus(company, actionId)).toEqual({ status: "Open" });
});

test("an item that cannot be made gets no job, and its suggestion stays", async ({
  company
}) => {
  await madeAssembly(company);
  const actionId = await suggestMake(company);
  await setAutoCreate(company, "Create");
  await seedBatch(company, (trx) =>
    trx
      .updateTable("itemReplenishment")
      .set({ manufacturingBlocked: true })
      .where("itemId", "=", company.assemblyId)
      .execute()
  );

  await run(company);

  expect(await jobsOf(company)).toEqual([]);
  expect(await actionStatus(company, actionId)).toEqual({ status: "Open" });
});

test("create and release releases the job it makes", async ({ company }) => {
  await madeAssembly(company);
  await suggestMake(company);
  await setAutoCreate(company, "Create and release");

  await run(company);

  const [job] = await jobsOf(company);
  expect(job).toMatchObject({ status: "Ready", createdByMrp: true });
});

test("an item that requires configuration gets no job, and its suggestion stays", async ({
  company
}) => {
  await madeAssembly(company);
  const actionId = await suggestMake(company);
  await setAutoCreate(company, "Create");
  await seedBatch(company, (trx) =>
    trx
      .updateTable("itemReplenishment")
      .set({ requiresConfiguration: true })
      .where("itemId", "=", company.assemblyId)
      .execute()
  );

  await run(company);

  expect(await jobsOf(company)).toEqual([]);
  expect(await actionStatus(company, actionId)).toEqual({ status: "Open" });
});

test("a release run again skips the jobs it already released", async ({
  company
}) => {
  await madeAssembly(company);
  await suggestMake(company);
  await setAutoCreate(company, "Create and release");
  const input = {
    companyId: company.companyId,
    locationId: company.locationId,
    userId: USER
  };
  const jobIds = await makeAutoJobs(input);

  await releaseAutoJobs({ ...input, jobIds });
  // As an Inngest retry of the release step would.
  await releaseAutoJobs({ ...input, jobIds });

  const [job] = await jobsOf(company);
  expect(job).toMatchObject({ status: "Ready" });
});
