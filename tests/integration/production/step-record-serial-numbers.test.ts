// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The serial number beside each of a job's step records. A record holds only
// its unit's position, so a wrong order puts one unit's results on another.

import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { serialJob } from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { getStepRecordSerialNumbers } from "~/modules/production/production.service";

/** Two serial parts whose units were made in turns, and a part without serials. */
async function threeParts(company: Company) {
  const { companyId, prefix } = company;
  const bracket = await createJob(company, "bracket", 2);
  const washer = await createJob(company, "washer");
  const housing = await serialJob(company, 3);
  const bracketMethod = await company.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", bracket.jobId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: true })
      .where("id", "=", bracketMethod.id)
      .where("companyId", "=", companyId)
      .execute();
    for (const [number, second] of [
      [1, 5],
      [2, 1],
      [3, 3]
    ]) {
      await trx
        .updateTable("trackedEntity")
        .set({ createdAt: `2026-01-01T00:00:0${second}Z` })
        .where("id", "=", `${prefix}-unit-${number}`)
        .where("companyId", "=", companyId)
        .execute();
    }
    await trx
      .insertInto("trackedEntity")
      .values(
        [
          { number: 1, second: 4 },
          { number: 2, second: 2 }
        ].map(({ number, second }) => ({
          id: `${prefix}-bracket-${number}`,
          readableId: `BR-00${number}`,
          quantity: 1,
          status: "Available" as const,
          sourceDocument: "Job",
          sourceDocumentId: bracket.jobId,
          itemId: company.assemblyId,
          attributes: {
            Job: bracket.jobId,
            "Job Make Method": bracketMethod.id
          },
          createdAt: `2026-01-01T00:00:0${second}Z`,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return [
    { id: "housing-first", operationId: housing.operationId, index: 0 },
    { id: "housing-last", operationId: housing.operationId, index: 2 },
    { id: "housing-gone", operationId: housing.operationId, index: 3 },
    { id: "bracket-first", operationId: bracket.operationId, index: 0 },
    { id: "bracket-last", operationId: bracket.operationId, index: 1 },
    { id: "washer", operationId: washer.operationId, index: 0 }
  ];
}

test("a step record carries the serial number at its position among its own part's units", async ({
  client,
  company
}) => {
  const records = await threeParts(company);

  expect(
    await getStepRecordSerialNumbers(client, records, company.companyId)
  ).toEqual({
    data: new Map([
      ["housing-first", "SN-002"],
      ["housing-last", "SN-001"],
      ["bracket-first", "BR-002"],
      ["bracket-last", "BR-001"]
    ]),
    error: null
  });
});

test("another company's step records carry no serial number", async ({
  client,
  company,
  otherCompany
}) => {
  const records = await threeParts(company);

  expect(
    await getStepRecordSerialNumbers(client, records, otherCompany.companyId)
  ).toEqual({ data: new Map(), error: null });
});
