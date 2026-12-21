// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Carbon item a released Onshape revision goes onto, through PostgREST as
// the service role. A release never creates an item.
import { matchBackfillRevisions } from "@packages/jobs/src/inngest/functions/integrations/onshape-backfill";
import { matchReleasedRevision } from "@packages/jobs/src/inngest/functions/integrations/onshape-revision-sync";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

const itemId = (company: Company, readableId: string, revision: string) =>
  `${company.prefix}-${readableId}-${revision}`;

const item = (
  company: Company,
  readableId: string,
  revision: string,
  {
    modelUploadId = null as string | null,
    type = "Part" as "Part" | "Material"
  } = {}
) =>
  seed(company, async (trx) => {
    if (modelUploadId) {
      await trx
        .insertInto("modelUpload")
        .values({
          id: modelUploadId,
          modelPath: "model.step",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("item")
      .values({
        id: itemId(company, readableId, revision),
        readableId,
        revision,
        name: readableId,
        type,
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        modelUploadId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

const released = (
  partNumber: string,
  revision: string,
  elementType: number,
  elementId = "element"
) => ({
  id: "revision",
  partNumber,
  revision,
  elementType,
  documentId: "document",
  versionId: "version",
  elementId,
  partId: "saddle-part",
  configuration: "Size=Large"
});

const match = (
  t: TwoCompanies,
  partNumber: string,
  revision: string,
  elementType = 0
) =>
  matchReleasedRevision(
    t.client,
    {
      companyId: t.company.companyId,
      userId: USER,
      partNumber,
      documentId: "document",
      versionId: "version",
      elementId: "element",
      elementType
    },
    released(partNumber, revision, elementType)
  );

const NO_ITEM = { synced: false, skippedReason: "no-matching-item" };

test("a released model goes onto our item of that number and revision", async ({
  companies,
  company: f
}) => {
  await item(f, "SADDLE", "A");
  await item(f, "SADDLE", "B");
  expect(await match(companies, "SADDLE", "A", 1)).toEqual({
    itemId: itemId(f, "SADDLE", "A"),
    releaseKey: "SADDLE.A",
    element: {
      companyId: f.companyId,
      userId: USER,
      itemId: itemId(f, "SADDLE", "A"),
      sourceDocument: "Part",
      documentId: "document",
      versionId: "version",
      modelElementId: "element",
      modelElementKind: "assembly",
      partId: "saddle-part",
      configuration: "Size=Large",
      assetBaseName: "SADDLE.A"
    }
  });
  expect(await match(companies, "SADDLE", "A", 7)).toEqual({
    synced: false,
    skippedReason: "unknown-element"
  });
});

test("it goes onto no other company's item, no other type's, and no other revision", async ({
  companies,
  company,
  otherCompany
}) => {
  await item(otherCompany, "SADDLE", "A");
  await item(company, "SADDLE", "A", { type: "Material" });
  // An imported item with no revision is not revision A.
  await item(company, "PEDAL", "0");
  expect(await match(companies, "SADDLE", "A")).toEqual({
    ...NO_ITEM,
    releaseKey: "SADDLE.A"
  });
  expect(await match(companies, "PEDAL", "A")).toEqual({
    ...NO_ITEM,
    releaseKey: "PEDAL.A"
  });
});

test("a released drawing goes onto the one model sharing its number", async ({
  companies,
  company: f,
  otherCompany
}) => {
  await item(otherCompany, "PRT-002033", "A");
  const drawing = () => match(companies, "DRW-002033", "A", 2);
  expect(await drawing()).toEqual({ ...NO_ITEM, releaseKey: "DRW-002033.A" });

  // Not the number: it only ends in it.
  await item(f, "PRT-1002033", "A");
  await item(f, "PRT-002033", "B");
  expect(await drawing()).toMatchObject(NO_ITEM);

  await item(f, "PRT-002033", "A");
  expect(await drawing()).toEqual({
    itemId: itemId(f, "PRT-002033", "A"),
    releaseKey: "PRT-002033.A",
    drawing: {
      companyId: f.companyId,
      userId: USER,
      itemId: itemId(f, "PRT-002033", "A"),
      sourceDocument: "Part",
      documentId: "document",
      versionId: "version",
      drawingElementId: "element",
      assetBaseName: "PRT-002033.A"
    }
  });

  await item(f, "ASM-002033", "A");
  expect(await drawing()).toEqual({
    synced: false,
    skippedReason: "ambiguous-item"
  });
});

const EMPTY_PAGE = {
  revisionsScanned: 0,
  skippedNoItem: 0,
  skippedAlreadySynced: 0,
  skippedNonModel: 0,
  workItems: [],
  hasMore: false,
  nextCursor: null
};

test("a backfill exports a released model once, and only onto an item that has none", async ({
  client,
  company: f,
  otherCompany
}) => {
  await item(f, "SADDLE", "A");
  await item(f, "PEDAL", "A", { modelUploadId: `${f.prefix}-model` });
  await item(otherCompany, "WHEEL", "A");
  // Two items whose number and revision read the same.
  await item(f, "AXLE.A", "0");
  await item(f, "AXLE", "A");

  const page = await matchBackfillRevisions(
    client,
    { companyId: f.companyId },
    [
      released("SADDLE", "A", 0),
      released("PEDAL", "A", 0),
      released("WHEEL", "A", 0),
      released("AXLE", "A", 0),
      released("SADDLE", "A", 7)
    ],
    { ...EMPTY_PAGE, workItems: [] }
  );

  expect(page).toMatchObject({
    revisionsScanned: 5,
    skippedNoItem: 2,
    skippedAlreadySynced: 1,
    skippedNonModel: 1
  });
  expect(page.workItems).toEqual([
    {
      kind: "model",
      label: "model SADDLE rev A",
      itemId: itemId(f, "SADDLE", "A"),
      documentId: "document",
      versionId: "version",
      elementId: "element",
      modelElementKind: "partstudio",
      partId: "saddle-part",
      configuration: "Size=Large",
      assetBaseName: "SADDLE.A"
    }
  ]);
});

test("a backfill exports a drawing only onto an item with no PDF of its own", async ({
  client,
  company: f,
  otherCompany
}) => {
  await item(f, "PRT-1", "A");
  await item(f, "PRT-22", "A");
  await item(otherCompany, "PRT-333", "A");
  const pdf = (of: Company, companyId: string) =>
    of.db
      .insertInto("document")
      .values({
        path: `${companyId}/parts/${itemId(f, "PRT-22", "A")}/drawing.pdf`,
        name: "drawing.pdf",
        size: 1,
        type: "PDF",
        companyId: of.companyId,
        createdBy: USER
      })
      .execute();
  const sweep = () =>
    matchBackfillRevisions(
      client,
      { companyId: f.companyId },
      ["DRW-1", "DRW-22", "DRW-333"].map((number) => released(number, "A", 2)),
      { ...EMPTY_PAGE, workItems: [] }
    );

  // Another f's document of the same path says nothing about ours.
  await pdf(otherCompany, f.companyId);
  expect((await sweep()).workItems.map((work) => work.itemId)).toEqual([
    itemId(f, "PRT-1", "A"),
    itemId(f, "PRT-22", "A")
  ]);

  await pdf(f, f.companyId);
  const page = await sweep();
  expect(page.workItems).toMatchObject([
    { kind: "drawing", itemId: itemId(f, "PRT-1", "A") }
  ]);
  expect(page).toMatchObject({ skippedNoItem: 1, skippedAlreadySynced: 1 });
});
