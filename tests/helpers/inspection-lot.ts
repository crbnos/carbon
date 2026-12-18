// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, createJob, seedBatch, USER } from "./company";

/**
 * An open lot of three assemblies on a job's operation, two to be sampled. Its
 * plan asks for a bore of 10 ± 0.05, measured, and for no burrs, checked.
 */
export async function inspectionLot(company: Company, key = "1") {
  const { companyId, prefix } = company;
  const job = await createJob(company, key, 3);
  const documentId = `${prefix}-plan-${key}`;
  const lotId = `${prefix}-lot-${key}`;
  const boreId = `${prefix}-bore-${key}`;
  const burrId = `${prefix}-burr-${key}`;
  await seedBatch(company, async (trx) => {
    const own = { companyId, createdBy: USER };
    await trx
      .insertInto("inspectionDocument")
      .values({ ...own, id: documentId, partId: company.assemblyId })
      .execute();
    await trx
      .insertInto("inspectionFeature")
      .values([
        {
          ...own,
          id: boreId,
          inspectionDocumentId: documentId,
          pageNumber: 1,
          label: "1",
          type: "Measurement",
          nominalValue: "10",
          tolerancePlus: "0.05",
          toleranceMinus: "0.05"
        },
        {
          ...own,
          id: burrId,
          inspectionDocumentId: documentId,
          pageNumber: 1,
          label: "2",
          type: "Checkbox"
        }
      ])
      .execute();
    await trx
      .insertInto("inspection")
      .values({
        ...own,
        id: lotId,
        inspectionId: lotId,
        inspectionDocumentId: documentId,
        sourceDocument: "Job Operation",
        sourceDocumentId: job.jobId,
        sourceDocumentLineId: job.operationId,
        itemId: company.assemblyId,
        lotSize: 3,
        sampleSize: 2,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "First",
        acceptanceNumber: 0,
        rejectionNumber: 1,
        status: "Pending"
      })
      .execute();
    await trx
      .insertInto("inspectionSamplingPlan")
      .values(
        [boreId, burrId].map((inspectionFeatureId) => ({
          ...own,
          inspectionId: lotId,
          inspectionFeatureId,
          sampleSize: 2,
          acceptanceNumber: 0,
          rejectionNumber: 1
        }))
      )
      .execute();
  });
  return { lotId, boreId, burrId, operationId: job.operationId };
}

/** The lot's status and its samples, each with its readings by feature. */
export async function readLot(company: Company, lotId: string) {
  const { status } = await company.db
    .selectFrom("inspection")
    .select("status")
    .where("id", "=", lotId)
    .executeTakeFirstOrThrow();
  const samples = await company.db
    .selectFrom("inspectionSample")
    .select(["id", "position", "status", "inspectedBy"])
    .where("inspectionId", "=", lotId)
    .orderBy("position")
    .execute();
  const readings = await company.db
    .selectFrom("inspectionMeasurement")
    .select([
      "inspectionSampleId",
      "inspectionFeatureId as feature",
      "value",
      "status",
      "inspectedBy"
    ])
    .where("inspectionId", "=", lotId)
    .orderBy("inspectionFeatureId")
    .execute();
  return {
    status,
    samples: samples.map(({ id, ...sample }) => ({
      ...sample,
      readings: readings
        .filter((reading) => reading.inspectionSampleId === id)
        .map(({ inspectionSampleId: _sample, ...reading }) => reading)
    }))
  };
}
