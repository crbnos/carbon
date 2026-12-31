// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Copy From overwrites a Draft inspection plan with a copy of another plan,
// usually the plan of the part's previous revision, so a new revision's plan
// is not written from nothing.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import * as quality from "~/modules/quality/quality.server";
import {
  copyIntoInspectionDocument,
  getInspectionPlanPartsList
} from "~/modules/quality/quality.service";

const WORK_INSTRUCTION = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Clamp in F-12." }] }
  ]
};

type PlanOverrides = {
  partId?: string;
  status?: "Draft" | "Active";
  storagePath?: string | null;
  modelUploadId?: string | null;
  rootInspectionDocumentId?: string | null;
  version?: number;
};

/**
 * A plan named `key` with one ballooned characteristic and one parameter,
 * both named after it. The previous revision's plan is `source`; the plan
 * being written for the new revision is `draft`.
 */
async function plan(
  company: Company,
  key: string,
  overrides: PlanOverrides = {}
) {
  const id = `${company.prefix}-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("inspectionDocument")
      .values({
        id,
        companyId: company.companyId,
        partId: company.partId,
        name: key,
        status: "Draft",
        createdBy: USER,
        ...overrides
      })
      .execute();
    await trx
      .insertInto("inspectionFeature")
      .values({
        id: `${id}-f1`,
        companyId: company.companyId,
        inspectionDocumentId: id,
        label: key,
        pageNumber: 1,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("balloon")
      .values({
        companyId: company.companyId,
        inspectionDocumentId: id,
        inspectionFeatureId: `${id}-f1`,
        pageNumber: 1,
        regionX: 0.1,
        regionY: 0.1,
        regionWidth: 0.1,
        regionHeight: 0.1,
        xCoordinate: 0.2,
        yCoordinate: 0.2,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionDocumentParameter")
      .values({
        companyId: company.companyId,
        inspectionDocumentId: id,
        key,
        value: "F-12",
        sortOrder: 0,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

/** The previous revision's Active plan: a drawing, a sampling rule and a work
 *  instruction on top of what every `plan` holds. */
async function sourcePlan(company: Company) {
  const id = await plan(company, "source", { status: "Active" });
  await seedBatch(company, (trx) =>
    trx
      .updateTable("inspectionDocument")
      .set({
        storagePath: `${company.companyId}/inspectionDocument/${id}/rev-a.pdf`,
        fileName: "rev-a.pdf",
        pageCount: 2,
        samplingPlanType: "First",
        samplingSampleSize: 3,
        workInstruction: WORK_INSTRUCTION
      })
      .where("id", "=", id)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  return id;
}

async function model(company: Company) {
  const id = `${company.prefix}-model`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("modelUpload")
      .values({
        id,
        modelPath: `${company.companyId}/models/${id}.step`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** What a plan holds, by the names its rows carry. */
async function contents(company: Company, id: string) {
  const { db, companyId } = company;
  const [row, features, balloons, parameters] = await Promise.all([
    db
      .selectFrom("inspectionDocument")
      .select([
        "name",
        "partId",
        "version",
        "status",
        "fileName",
        "storagePath",
        "pageCount",
        "modelUploadId",
        "samplingPlanType",
        "samplingSampleSize",
        "workInstruction"
      ])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("inspectionFeature")
      .select(["id", "label"])
      .where("inspectionDocumentId", "=", id)
      .where("companyId", "=", companyId)
      .execute(),
    db
      .selectFrom("balloon")
      .select("inspectionFeatureId")
      .where("inspectionDocumentId", "=", id)
      .where("companyId", "=", companyId)
      .execute(),
    db
      .selectFrom("inspectionDocumentParameter")
      .select("key")
      .where("inspectionDocumentId", "=", id)
      .where("companyId", "=", companyId)
      .execute()
  ]);
  return {
    row,
    characteristics: features.map((feature) => feature.label),
    // Every balloon names a characteristic of this plan.
    balloons: balloons.map(
      (balloon) =>
        features.find((feature) => feature.id === balloon.inspectionFeatureId)
          ?.label
    ),
    parameters: parameters.map((parameter) => parameter.key),
    featureIds: features.map((feature) => feature.id)
  };
}

test("a Draft plan copied from another part's plan holds that plan's content and keeps its own name and part", async ({
  company
}) => {
  const source = await sourcePlan(company);
  const draft = await plan(company, "draft", { partId: company.assemblyId });

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: draft,
    copyFromId: source
  });

  expect(result).toBeOk();
  const copied = await contents(company, draft);
  expect(copied).toMatchObject({
    row: {
      name: "draft",
      partId: company.assemblyId,
      version: 0,
      status: "Draft",
      fileName: "rev-a.pdf",
      storagePath: `${company.companyId}/inspectionDocument/${source}/rev-a.pdf`,
      pageCount: 2,
      modelUploadId: null,
      samplingPlanType: "First",
      samplingSampleSize: 3,
      workInstruction: WORK_INSTRUCTION
    },
    characteristics: ["source"],
    balloons: ["source"],
    parameters: ["source"]
  });
  // The copy has rows of its own: the plan it copied is as it was.
  expect(copied.featureIds).not.toEqual([`${source}-f1`]);
  expect(await contents(company, source)).toMatchObject({
    row: { name: "source", partId: company.partId, status: "Active" },
    characteristics: ["source"],
    balloons: ["source"],
    parameters: ["source"],
    featureIds: [`${source}-f1`]
  });
});

test("an Active version is not copied over", async ({ company }) => {
  const source = await sourcePlan(company);
  const active = await plan(company, "active", { status: "Active" });

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: active,
    copyFromId: source
  });

  expect(result).toBeRefused({
    category: "rule",
    message:
      "This inspection plan version is Active. Make a new version to change it."
  });
  expect(await contents(company, active)).toMatchObject({
    characteristics: ["active"],
    parameters: ["active"]
  });
});

test("a Draft that a lot was inspected against is not copied over, and its reading stays", async ({
  company
}) => {
  const source = await sourcePlan(company);
  const draft = await plan(company, "draft");
  const lotId = `${company.prefix}-lot`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("inspection")
      .values({
        id: lotId,
        inspectionId: `${company.prefix}-INS`,
        sourceDocument: "Manual",
        sourceDocumentId: lotId,
        itemId: company.partId,
        inspectionDocumentId: draft,
        lotSize: 1,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "All",
        sampleSize: 1,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        status: "Passed",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionSample")
      .values({
        id: `${company.prefix}-s1`,
        inspectionId: lotId,
        status: "Passed",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionMeasurement")
      .values({
        inspectionId: lotId,
        inspectionSampleId: `${company.prefix}-s1`,
        inspectionFeatureId: `${draft}-f1`,
        value: 10.01,
        status: "Passed",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: draft,
    copyFromId: source
  });

  expect(result).toBeRefused({
    category: "rule",
    message:
      "This plan version has inspections, so it cannot be copied over. Make a new version and copy into that."
  });
  const readings = await company.db
    .selectFrom("inspectionMeasurement")
    .select(["inspectionFeatureId", "value"])
    .where("inspectionId", "=", lotId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(readings).toEqual([
    { inspectionFeatureId: `${draft}-f1`, value: 10.01 }
  ]);
});

test("a plan copied from itself keeps what it holds", async ({ company }) => {
  const draft = await plan(company, "draft");

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: draft,
    copyFromId: draft
  });

  expect(result).toBeRefused({
    category: "rule",
    message: "An inspection plan cannot be copied from itself"
  });
  expect(await contents(company, draft)).toMatchObject({
    characteristics: ["draft"],
    balloons: ["draft"],
    parameters: ["draft"],
    featureIds: [`${draft}-f1`]
  });
});

test("another company's plan is not copied from", async ({
  company,
  otherCompany
}) => {
  const theirs = await sourcePlan(otherCompany);
  const draft = await plan(company, "draft");

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: draft,
    copyFromId: theirs
  });

  expect(result).toBeRefused({
    category: "notFound",
    message: "The inspection plan to copy from could not be found"
  });
  expect(await contents(company, draft)).toMatchObject({
    characteristics: ["draft"],
    parameters: ["draft"]
  });
});

test("another company's plan is not copied over", async ({
  company,
  otherCompany
}) => {
  const source = await sourcePlan(company);
  const theirs = await plan(otherCompany, "draft");

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: theirs,
    copyFromId: source
  });

  expect(result).toBeRefused({
    category: "notFound",
    message: "Inspection plan not found"
  });
  expect(await contents(otherCompany, theirs)).toMatchObject({
    characteristics: ["draft"],
    parameters: ["draft"]
  });
});

test("a copy that fails part-way leaves the plan as it was", async ({
  company
}) => {
  const source = await sourcePlan(company);
  const draft = await plan(company, "draft");

  // The copied balloons are refused, after the plan's own rows were deleted.
  const result = await withRefusedWrites(
    company.db,
    "balloon",
    sql`"inspectionDocumentId" = ${sql.lit(draft)}`,
    () =>
      quality.copyInspectionDocumentFrom(company.service, {
        id: draft,
        copyFromId: source
      })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to copy the inspection plan"
  });
  expect(await contents(company, draft)).toMatchObject({
    row: { storagePath: null, samplingPlanType: null, workInstruction: null },
    characteristics: ["draft"],
    balloons: ["draft"],
    parameters: ["draft"],
    featureIds: [`${draft}-f1`]
  });
});

test("a part's second plan does not take the model its first plan holds", async ({
  company
}) => {
  const modelUploadId = await model(company);
  const first = await plan(company, "first", {
    status: "Active",
    modelUploadId
  });
  const second = await plan(company, "second");

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: second,
    copyFromId: first
  });

  expect(result).toBeRefused({
    category: "rule",
    message:
      "This part already has an inspection plan for that model. Make a new version of that plan instead."
  });
  expect(await contents(company, second)).toMatchObject({
    row: { modelUploadId: null },
    characteristics: ["second"]
  });
});

test("a Draft version takes the model of its own plan's first version", async ({
  company
}) => {
  const modelUploadId = await model(company);
  const first = await plan(company, "first", {
    status: "Active",
    modelUploadId
  });
  const draft = await plan(company, "draft", {
    rootInspectionDocumentId: first,
    version: 1
  });

  const result = await quality.copyInspectionDocumentFrom(company.service, {
    id: draft,
    copyFromId: first
  });

  expect(result).toBeOk();
  expect(await contents(company, draft)).toMatchObject({
    row: { modelUploadId, version: 1, status: "Draft" },
    characteristics: ["first"]
  });
});

test("the drawing a copy replaces is given up only when no other plan holds its file", async ({
  company,
  db
}) => {
  const source = await sourcePlan(company);
  const path = (name: string) =>
    `${company.companyId}/inspectionDocument/${name}.pdf`;
  const alone = await plan(company, "alone", { storagePath: path("alone") });
  const shared = await plan(company, "shared", { storagePath: path("shared") });
  // A version of `shared`: it shows the same file.
  await plan(company, "shared-v1", {
    storagePath: path("shared"),
    rootInspectionDocumentId: shared,
    version: 1
  });
  const copy = (id: string) =>
    copyIntoInspectionDocument(db, {
      id,
      copyFromId: source,
      companyId: company.companyId,
      userId: USER
    });

  expect(await copy(alone)).toEqual({
    ok: true,
    replacedStoragePath: path("alone")
  });
  expect(await copy(shared)).toEqual({ ok: true, replacedStoragePath: null });
});

// The Copy From window leaves a part out when the plan on screen is the only
// plan version it has. The list goes through PostgREST, so it needs the local
// stack too.
test("the part list counts every version of a part's one plan, so a new version can copy the version before it", async ({
  client,
  company
}) => {
  const first = await plan(company, "first", { status: "Active" });
  await plan(company, "draft", { rootInspectionDocumentId: first, version: 1 });

  const parts = await getInspectionPlanPartsList(client, company.companyId);

  expect(parts.data).toEqual([
    expect.objectContaining({ id: company.partId, versionCount: 2 })
  ]);
});
