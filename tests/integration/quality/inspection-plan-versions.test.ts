// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// // An inspection plan's versions are rows that share a root. A new version
// copies the plan; publishing one archives the Active version and moves the
// item's receipt assignment to it.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import * as quality from "~/modules/quality/quality.server";
import {
  activateInspectionDocumentVersion,
  copyInspectionDocumentAsVersion,
  deleteInspectionDocument,
  replaceInspectionDocumentParameters
} from "~/modules/quality/quality.service";

const client = getTestServiceRoleClient();

const WORK_INSTRUCTION = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Clamp in F-12." }] }
  ]
};

async function activePlan(company: Company) {
  const id = `${company.prefix}-plan`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("inspectionDocument")
      .values({
        id,
        companyId: company.companyId,
        partId: company.partId,
        name: "Receipt plan",
        status: "Active",
        workInstruction: WORK_INSTRUCTION,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionFeature")
      .values({
        id: `${company.prefix}-f1`,
        companyId: company.companyId,
        inspectionDocumentId: id,
        label: "1",
        pageNumber: 1,
        nominalValue: "10",
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("balloon")
      .values({
        companyId: company.companyId,
        inspectionDocumentId: id,
        inspectionFeatureId: `${company.prefix}-f1`,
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
        key: "Fixture",
        value: "F-12",
        sortOrder: 0,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemInspectionDocumentAssignment")
      .values({
        companyId: company.companyId,
        itemId: company.partId,
        usage: "Receipt",
        inspectionDocumentId: id,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

/** A lot inspected against `planId`, with one reading of its characteristic. */
async function inspectedLot(company: Company, planId: string) {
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
        inspectionDocumentId: planId,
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
        inspectionFeatureId: `${company.prefix}-f1`,
        value: 10.01,
        status: "Passed",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return lotId;
}

// The system, so the permission gate passes: what refuses is the operation.
function serviceContext(company: Company) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client,
    system: () => client,
    pg: () => company.db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });
}

function versions(company: Company) {
  return company.db
    .selectFrom("inspectionDocument")
    .select(["id", "version", "status", "rootInspectionDocumentId"])
    .where("companyId", "=", company.companyId)
    .orderBy("version")
    .execute();
}

test("publishing a copied version archives the old one and moves the receipt assignment", async ({
  company,
  db
}) => {
  const v0 = await activePlan(company);
  const copy = await copyInspectionDocumentAsVersion(db, {
    copyFromId: v0,
    companyId: company.companyId,
    userId: USER
  });
  const v1 = copy!.id;

  expect(await versions(company)).toEqual([
    { id: v0, version: 0, status: "Active", rootInspectionDocumentId: null },
    { id: v1, version: 1, status: "Draft", rootInspectionDocumentId: v0 }
  ]);

  // The copy has its own characteristic, and its balloon names it.
  const feature = await db
    .selectFrom("inspectionFeature")
    .select(["id", "label", "nominalValue"])
    .where("inspectionDocumentId", "=", v1)
    .executeTakeFirstOrThrow();
  expect(feature.id).not.toBe(`${company.prefix}-f1`);
  expect(feature).toMatchObject({ label: "1", nominalValue: "10" });
  const balloon = await db
    .selectFrom("balloon")
    .select("inspectionFeatureId")
    .where("inspectionDocumentId", "=", v1)
    .executeTakeFirstOrThrow();
  expect(balloon.inspectionFeatureId).toBe(feature.id);
  const parameters = await db
    .selectFrom("inspectionDocumentParameter")
    .select(["key", "value"])
    .where("inspectionDocumentId", "=", v1)
    .execute();
  expect(parameters).toEqual([{ key: "Fixture", value: "F-12" }]);
  const plan = await db
    .selectFrom("inspectionDocument")
    .select("workInstruction")
    .where("id", "=", v1)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(plan.workInstruction).toEqual(WORK_INSTRUCTION);

  const published = await activateInspectionDocumentVersion(db, {
    id: v1,
    companyId: company.companyId,
    userId: USER
  });
  expect(published).toEqual({
    id: v1,
    archivedIds: [v0],
    assignments: 1,
    methodOperations: 0
  });
  expect(await versions(company)).toEqual([
    {
      id: v0,
      version: 0,
      status: "Archived",
      rootInspectionDocumentId: null
    },
    { id: v1, version: 1, status: "Active", rootInspectionDocumentId: v0 }
  ]);
  const assignment = await db
    .selectFrom("itemInspectionDocumentAssignment")
    .select("inspectionDocumentId")
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(assignment.inspectionDocumentId).toBe(v1);
});

test("a new version keeps the order of the characteristics it copies", async ({
  company,
  db
}) => {
  const planId = `${company.prefix}-ordered`;
  // Out of label order, a microsecond apart; "10" and "2" tie, as the
  // characteristics of one save did before saves spaced them.
  const characteristics = [
    ["Thread", "2026-01-05 08:00:00.000001+00"],
    ["Bore", "2026-01-05 08:00:00.000002+00"],
    ["10", "2026-01-05 08:00:00.000003+00"],
    ["2", "2026-01-05 08:00:00.000003+00"],
    ["Angle", "2026-01-05 08:00:00.000004+00"]
  ] as const;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("inspectionDocument")
      .values({
        id: planId,
        companyId: company.companyId,
        partId: company.partId,
        name: "Ordered plan",
        status: "Active",
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inspectionFeature")
      .values(
        characteristics.map(([label, createdAt], index) => ({
          id: `${company.prefix}-o${index}`,
          companyId: company.companyId,
          inspectionDocumentId: planId,
          label,
          pageNumber: 1,
          createdAt,
          createdBy: USER
        }))
      )
      .execute();
  });

  const copy = await copyInspectionDocumentAsVersion(db, {
    copyFromId: planId,
    companyId: company.companyId,
    userId: USER
  });

  const copied = await db
    .selectFrom("inspectionFeature")
    .select("label")
    .where("inspectionDocumentId", "=", copy!.id)
    .where("companyId", "=", company.companyId)
    .orderBy("createdAt")
    .orderBy("label")
    .execute();
  // The tie is broken as the editor breaks it: "2" before "10".
  expect(copied.map((row) => row.label)).toEqual([
    "Thread",
    "Bore",
    "2",
    "10",
    "Angle"
  ]);
});

test("a copied MMC characteristic names the copy of its size feature", async ({
  company,
  db
}) => {
  const v0 = await activePlan(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("inspectionFeature")
      .values({
        id: `${company.prefix}-f2`,
        companyId: company.companyId,
        inspectionDocumentId: v0,
        label: "2",
        pageNumber: 1,
        nominalValue: "0",
        tolerancePlus: "0.01",
        toleranceMinus: "0",
        materialCondition: "MMC",
        featureOfSize: "Internal",
        sizeFeatureId: `${company.prefix}-f1`,
        createdBy: USER
      })
      .execute();
  });

  const copy = await copyInspectionDocumentAsVersion(db, {
    copyFromId: v0,
    companyId: company.companyId,
    userId: USER
  });

  const features = await db
    .selectFrom("inspectionFeature")
    .select(["id", "label", "sizeFeatureId"])
    .where("inspectionDocumentId", "=", copy!.id)
    .orderBy("label")
    .execute();
  const [size, position] = features;
  expect(features).toHaveLength(2);
  expect(size!.id).not.toBe(`${company.prefix}-f1`);
  expect(position!.sizeFeatureId).toBe(size!.id);
});

test("deleting the first version keeps the other versions one plan", async ({
  company,
  db
}) => {
  const v0 = await activePlan(company);
  const copy = (copyFromId: string) =>
    copyInspectionDocumentAsVersion(db, {
      copyFromId,
      companyId: company.companyId,
      userId: USER
    });
  const v1 = (await copy(v0))!.id;
  const v2 = (await copy(v1))!.id;

  await deleteInspectionDocument(db, v0, company.companyId);

  expect(await versions(company)).toEqual([
    { id: v1, version: 1, status: "Draft", rootInspectionDocumentId: null },
    { id: v2, version: 2, status: "Draft", rootInspectionDocumentId: v1 }
  ]);
});

test("a version a lot was inspected against is not deleted, and its readings stay", async ({
  company,
  db
}) => {
  const v0 = await activePlan(company);
  const lotId = await inspectedLot(company, v0);

  const deleted = await deleteInspectionDocument(db, v0, company.companyId);

  expect(deleted).toEqual({ refused: expect.any(String) });
  expect(await versions(company)).toEqual([
    { id: v0, version: 0, status: "Active", rootInspectionDocumentId: null }
  ]);
  const readings = await db
    .selectFrom("inspectionMeasurement")
    .select(["inspectionFeatureId", "value", "status"])
    .where("inspectionId", "=", lotId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(readings).toEqual([
    {
      inspectionFeatureId: `${company.prefix}-f1`,
      value: 10.01,
      status: "Passed"
    }
  ]);
});

test("a parameter save on an Active version writes nothing", async ({
  company,
  db
}) => {
  const v0 = await activePlan(company);

  const saved = await replaceInspectionDocumentParameters(db, {
    inspectionDocumentId: v0,
    companyId: company.companyId,
    userId: USER,
    parameters: [{ id: `${company.prefix}-p1`, key: "Torque", value: "4 Nm" }]
  });

  expect(saved).toBeNull();
  const parameters = await db
    .selectFrom("inspectionDocumentParameter")
    .select(["key", "value"])
    .where("inspectionDocumentId", "=", v0)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(parameters).toEqual([{ key: "Fixture", value: "F-12" }]);
});

test("the atomic save is refused on an Active version and saves a Draft one", async ({
  company,
  db
}) => {
  const v0 = await activePlan(company);
  const v1 = (await copyInspectionDocumentAsVersion(db, {
    copyFromId: v0,
    companyId: company.companyId,
    userId: USER
  }))!.id;
  // What a direct API call (or a save racing a Publish) would send.
  const save = (planId: string, featureId: string) =>
    sql`SELECT save_inspection_document_atomic(
          ${planId}, ${company.companyId}, ${USER}, NULL, NULL, NULL, NULL,
          ${JSON.stringify({
            create: [{ id: `${planId}-new`, label: "2", nominalValue: "5" }],
            update: [{ id: featureId, nominalValue: "99" }],
            delete: []
          })}::jsonb,
          '{}'::jsonb
        )`.execute(db);
  const features = (planId: string) =>
    db
      .selectFrom("inspectionFeature")
      .select(["label", "nominalValue"])
      .where("inspectionDocumentId", "=", planId)
      .where("companyId", "=", company.companyId)
      .orderBy("label")
      .execute();

  await expect(save(v0, `${company.prefix}-f1`)).rejects.toThrow();
  expect(await features(v0)).toEqual([{ label: "1", nominalValue: "10" }]);

  const v1Feature = await db
    .selectFrom("inspectionFeature")
    .select("id")
    .where("inspectionDocumentId", "=", v1)
    .executeTakeFirstOrThrow();
  await save(v1, v1Feature.id);
  expect(await features(v1)).toEqual([
    { label: "1", nominalValue: "99" },
    { label: "2", nominalValue: "5" }
  ]);
});

// The rename goes through PostgREST, so it needs the local stack too.
test("renaming an Active version is refused and the name stays", async ({
  client,
  company,
  db
}) => {
  const v0 = await activePlan(company);

  const result = await quality.setInspectionDocumentName(
    serviceContext(company),
    {
      id: v0,
      name: "Renamed"
    }
  );

  expect(result).toBeRefused({ category: "rule" });
  const plan = await db
    .selectFrom("inspectionDocument")
    .select("name")
    .where("id", "=", v0)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(plan.name).toBe("Receipt plan");
});

// The save RPC inserts in one transaction, so the characteristics one save
// creates share a createdAt; the editor then breaks the tie by label.
test("the characteristics one save creates keep the order they were sent in", async ({
  client,
  company,
  db
}) => {
  const v0 = await activePlan(company);
  const v1 = (await copyInspectionDocumentAsVersion(db, {
    copyFromId: v0,
    companyId: company.companyId,
    userId: USER
  }))!.id;
  const sent = ["Thread", "Bore", "10", "2", "Angle"];

  const result = await quality.saveInspectionDocument(serviceContext(company), {
    inspectionDocumentId: v1,
    features: {
      create: sent.map((label) => ({
        tempId: `t-${label}`,
        pageNumber: 1,
        label
      })),
      update: [],
      delete: []
    }
  });

  expect(result).toBeOk();
  const saved = await db
    .selectFrom("inspectionFeature")
    .select("label")
    .where("inspectionDocumentId", "=", v1)
    .where("companyId", "=", company.companyId)
    .orderBy("createdAt")
    .orderBy("label")
    .execute();
  expect(saved.map((row) => row.label)).toEqual(["1", ...sent]);
  expect(result.unwrap().features.map((row) => row.label)).toEqual([
    "1",
    ...sent
  ]);
});

test("a new version whose copy fails part-way leaves no Draft behind", async ({
  company
}) => {
  const v0 = await activePlan(company);

  // The copy's balloons are refused; the original's stay readable.
  const result = await withRefusedWrites(
    company.db,
    "balloon",
    sql`"inspectionDocumentId" <> ${sql.lit(v0)}`,
    () =>
      quality.createInspectionDocumentVersion(serviceContext(company), {
        copyFromId: v0
      })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to create a new version"
  });
  expect(await versions(company)).toEqual([
    { id: v0, version: 0, status: "Active", rootInspectionDocumentId: null }
  ]);
});

test("another company's plan gets no new version", async ({
  company,
  otherCompany
}) => {
  const theirs = await activePlan(otherCompany);

  const result = await quality.createInspectionDocumentVersion(
    serviceContext(company),
    { copyFromId: theirs }
  );

  expect(result).toBeRefused({
    category: "notFound",
    message: "Inspection plan not found"
  });
  expect(await versions(otherCompany)).toEqual([
    { id: theirs, version: 0, status: "Active", rootInspectionDocumentId: null }
  ]);
});
