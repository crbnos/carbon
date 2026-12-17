// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// First Article lots made at release (`createFirstArticleInspections`): one
// lot, its sampling plans and its AS9102 report per make method that needs a
// first article, written set-based, and nothing more on a second release.

import { createFirstArticleInspections } from "@carbon/database/quality";
import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

/** The company requires a first article; the job's part has one Active plan. */
async function requireFirstArticle(company: Company) {
  const planId = `${company.prefix}-fai-plan`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "inspection",
        name: "Inspection",
        prefix: "INS-",
        companyId: company.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await trx
      .updateTable("companySettings")
      .set({ requireFirstArticle: true })
      .where("id", "=", company.companyId)
      .execute();
    await trx
      .insertInto("inspectionDocument")
      .values({
        id: planId,
        companyId: company.companyId,
        partId: company.assemblyId,
        name: "First article plan",
        status: "Active",
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionFeature")
      .values(
        ["1", "2"].map((label) => ({
          id: `${company.prefix}-fai-f${label}`,
          companyId: company.companyId,
          inspectionDocumentId: planId,
          label,
          pageNumber: 1,
          nominalValue: "10",
          createdBy: USER
        }))
      )
      .execute();
  });
  return planId;
}

const generate = (company: Company, jobId: string) =>
  createFirstArticleInspections(company.db, {
    jobId,
    companyId: company.companyId,
    userId: USER,
    today: "2026-12-17"
  });

test("a release makes one lot of one unit, every characteristic at n = 1, and its report", async ({
  company
}) => {
  const planId = await requireFirstArticle(company);
  const { jobId } = await createJob(company, "1");

  const created = await generate(company, jobId);
  expect(created.error).toBeNull();

  const lots = await company.db
    .selectFrom("inspection")
    .select([
      "id",
      "sourceDocument",
      "sourceDocumentId",
      "lotSize",
      "sampleSize",
      "inspectionDocumentId",
      "status"
    ])
    .where("companyId", "=", company.companyId)
    .execute();
  expect(lots).toEqual([
    {
      id: expect.any(String),
      sourceDocument: "First Article",
      sourceDocumentId: jobId,
      lotSize: 1,
      sampleSize: 1,
      inspectionDocumentId: planId,
      status: "Pending"
    }
  ]);

  const plans = await company.db
    .selectFrom("inspectionSamplingPlan")
    .select([
      "inspectionFeatureId",
      "sampleSize",
      "acceptanceNumber",
      "rejectionNumber"
    ])
    .where("inspectionId", "=", lots[0]!.id)
    .orderBy("inspectionFeatureId")
    .execute();
  expect(plans).toEqual([
    {
      inspectionFeatureId: `${company.prefix}-fai-f1`,
      sampleSize: 1,
      acceptanceNumber: 0,
      rejectionNumber: 1
    },
    {
      inspectionFeatureId: `${company.prefix}-fai-f2`,
      sampleSize: 1,
      acceptanceNumber: 0,
      rejectionNumber: 1
    }
  ]);

  const reports = await company.db
    .selectFrom("firstArticleInspection")
    .select(["id", "inspectionId", "jobId", "status", "reason"])
    .where("companyId", "=", company.companyId)
    .execute();
  expect(reports).toEqual([
    {
      id: created.data!.firstArticleInspectionIds[0],
      inspectionId: lots[0]!.id,
      jobId,
      status: "Draft",
      reason: "New Part"
    }
  ]);
});

test("a second release of the job makes nothing more", async ({ company }) => {
  await requireFirstArticle(company);
  const { jobId } = await createJob(company, "1");

  await generate(company, jobId);
  const again = await generate(company, jobId);
  expect(again).toEqual({
    data: { firstArticleInspectionIds: [] },
    error: null
  });

  const counts = await company.db
    .selectFrom("firstArticleInspection")
    .select((eb) => eb.fn.countAll<number>().as("reports"))
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(counts.reports)).toBe(1);
});
