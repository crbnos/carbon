// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getJobRequestItems } from "@mes/services/material-request.service";
import {
  type Company,
  createJob,
  seed,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

/** A job whose operation calls for two lines of one part, a tool, a kit of a
 *  gasket and a made bracket, and a subassembly with a part of its own. */
async function requestJob(company: Company) {
  const job = await createJob(company, "request");
  const id = (key: string) => `${company.prefix}-${key}`;
  const makeMethod = await company.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  const line = (
    key: string,
    jobMakeMethodId: string,
    over: { kit?: boolean; made?: boolean; itemId?: string } = {}
  ) => ({
    id: id(`line-${key}`),
    jobId: job.jobId,
    jobMakeMethodId,
    itemId: over.itemId ?? id(key),
    itemType: "Part",
    methodType: over.made
      ? ("Make to Order" as const)
      : ("Pull from Inventory" as const),
    kit: over.kit ?? false,
    description: key,
    quantity: 1,
    unitOfMeasureCode: "EA",
    companyId: company.companyId,
    createdBy: USER
  });
  const method = (key: string) => ({
    id: id(`method-${key}`),
    jobId: job.jobId,
    itemId: id(key),
    parentMaterialId: id(`line-${key}`),
    companyId: company.companyId,
    createdBy: USER
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        ["kit", "gasket", "made-part", "subassembly", "sub-part", "driver"].map(
          (key) => ({
            id: id(key),
            readableId: id(key),
            name: key,
            type: key === "driver" ? ("Tool" as const) : ("Part" as const),
            itemTrackingType: "Inventory" as const,
            replenishmentSystem: "Buy" as const,
            companyId: company.companyId,
            createdBy: USER
          })
        )
      )
      .execute();
    await trx
      .insertInto("jobMaterial")
      .values([
        line("second-bracket", makeMethod.id, { itemId: company.partId }),
        line("kit", makeMethod.id, { kit: true, made: true }),
        line("subassembly", makeMethod.id, { made: true })
      ])
      .execute();
    await trx
      .insertInto("jobMakeMethod")
      .values([method("kit"), method("subassembly")])
      .execute();
    await trx
      .insertInto("jobMaterial")
      .values([
        line("gasket", id("method-kit")),
        line("kit-bracket", id("method-kit"), { itemId: company.partId }),
        line("made-part", id("method-kit"), { made: true }),
        line("sub-part", id("method-subassembly"))
      ])
      .execute();
    await trx
      .insertInto("jobOperationTool")
      .values({
        operationId: job.operationId,
        toolId: id("driver"),
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { ...job, kitMethodId: id("method-kit") };
}

test("an operation's requestable items are its materials, its kits' bought components and its tools, each once", async ({
  client,
  company
}) => {
  const { operationId } = await requestJob(company);
  const items = await getJobRequestItems(client, {
    companyId: company.companyId,
    jobOperationId: operationId
  });
  expect(items.error).toBeNull();
  expect(items.data?.map((item) => item.name).sort()).toEqual([
    "Bracket",
    "driver",
    "gasket",
    "kit",
    "subassembly"
  ]);
});

// A delivery issues to the line a request names, so a kit's component must
// name the kit's line, and a part on both names the job's own.
test("a kit's bought component is requested against its own line, the job's own line first, and a tool against none", async ({
  client,
  company
}) => {
  const job = await requestJob(company);
  const items = await getJobRequestItems(client, {
    companyId: company.companyId,
    jobOperationId: job.operationId
  });
  const byName = new Map(
    (items.data ?? []).map((item) => [item.name, item.jobMaterialId ?? null])
  );
  expect({
    gasket: byName.get("gasket"),
    bracketIsOwnLine: [
      job.materialId,
      `${company.prefix}-line-second-bracket`
    ].includes(byName.get("Bracket") ?? ""),
    driver: byName.get("driver")
  }).toEqual({
    gasket: `${company.prefix}-line-gasket`,
    bracketIsOwnLine: true,
    driver: null
  });
});

test("a kit offers no component line of another company", async ({
  client,
  company,
  otherCompany
}) => {
  const { jobId, operationId, kitMethodId } = await requestJob(company);
  await seedBatch(otherCompany, async (trx) => {
    await trx
      .insertInto("jobMaterial")
      .values({
        jobId,
        jobMakeMethodId: kitMethodId,
        itemId: otherCompany.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "another company's part",
        quantity: 1,
        unitOfMeasureCode: "EA",
        companyId: otherCompany.companyId,
        createdBy: USER
      })
      .execute();
  });
  const items = await getJobRequestItems(client, {
    companyId: company.companyId,
    jobOperationId: operationId
  });
  expect(items.data?.map((item) => item.id)).not.toContain(otherCompany.partId);
  expect(items.data).toHaveLength(5);
});

test("another company's operation offers nothing to request", async ({
  client,
  company,
  otherCompany
}) => {
  const { operationId } = await requestJob(company);
  expect(
    await getJobRequestItems(client, {
      companyId: otherCompany.companyId,
      jobOperationId: operationId
    })
  ).toEqual({ data: [], error: null });
});
