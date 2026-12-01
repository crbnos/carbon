// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Inspection step's photos as the MES records them: the record waits for
// each required photo, keeps an unchanged photo's row on a re-record, and an
// undo takes the photos with it.

import { getSessionFlash } from "@carbon/auth/session.server";
import { type Company, seed, USER } from "@e2e/helpers/company";
import { mesFloor } from "@e2e/helpers/mes-floor";
import { expect, test } from "@e2e/helpers/test";
import {
  deleteAttributeRecord,
  insertAttributeRecord
} from "@mes/services/operations.service";
import { recordStep } from "@mes/services/step-record.server";

type Client = Parameters<typeof recordStep>[0]["client"];

const PHOTO_CAPTURES = {
  items: [
    { id: "front", label: "Front", required: true, referenceImagePath: null },
    { id: "side", label: "Side", required: true, referenceImagePath: null }
  ],
  keepFullResolution: false
};

async function inspectionStep(client: Client, company: Company) {
  const floor = await mesFloor(company, { later: false });
  const stepId = `${company.prefix}-inspection`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("jobOperationStep")
      .values({
        id: stepId,
        operationId: floor.operationId,
        name: "Inspect the housing",
        type: "Inspection",
        photoCaptures: PHOTO_CAPTURES,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const folder = `${company.companyId}/job/${floor.operationId}/${stepId}`;
  const file = (photoCaptureId: string, name: string) => ({
    path: `${folder}/${name}/${name}.jpg`,
    fileName: `${name}.jpg`,
    contentType: "image/jpeg",
    photoCaptureId
  });

  const record = (files: ReturnType<typeof file>[]) => {
    const body = new FormData();
    body.set("jobOperationStepId", stepId);
    body.set("index", "0");
    body.set("booleanValue", "true");
    files.forEach((f, i) => {
      for (const [key, value] of Object.entries(f)) {
        body.set(`files[${i}].${key}`, value);
      }
    });
    return recordStep(
      { client, db: () => company.db },
      {
        companyId: company.companyId,
        userId: USER,
        request: new Request("http://mes.test/x", { method: "POST", body })
      }
    );
  };

  const rows = async () => {
    const records = await company.db
      .selectFrom("jobOperationStepRecord")
      .select(["id", "value", "booleanValue"])
      .where("jobOperationStepId", "=", stepId)
      .where("companyId", "=", company.companyId)
      .execute();
    const files = await company.db
      .selectFrom("jobOperationStepRecordFile")
      .select([
        "id",
        "stepRecordId",
        "photoCaptureId",
        "label",
        "path",
        "sortOrder",
        "createdAt"
      ])
      .where("companyId", "=", company.companyId)
      .orderBy("sortOrder")
      .execute();
    return { records, files };
  };

  return { stepId, file, record, rows };
}

/** The toast a response's flash cookie carries. */
async function toast(response: unknown) {
  const init = (response as { init?: { headers?: Record<string, string> } })
    .init;
  const cookie = init?.headers?.["Set-Cookie"]?.split(";")[0] ?? "";
  const flash = await getSessionFlash(
    new Request("http://mes.test", { headers: { Cookie: cookie } })
  );
  return flash?.result.message;
}

test("an Inspection record missing a required photo is refused and writes nothing", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  const answer = await step.record([step.file("front", "a")]);
  expect(await toast(answer)).toBe("Take a photo for: Side");
  expect(await step.rows()).toEqual({ records: [], files: [] });
});

test("an Inspection record with every photo stores them as step files, not as its value", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  // Sent out of order: the step's own order decides sortOrder.
  await step.record([step.file("side", "b"), step.file("front", "a")]);
  const { records, files } = await step.rows();
  expect(records).toEqual([
    { id: expect.any(String), value: null, booleanValue: true }
  ]);
  expect(
    files.map(({ stepRecordId, photoCaptureId, label, path, sortOrder }) => ({
      stepRecordId,
      photoCaptureId,
      label,
      path,
      sortOrder
    }))
  ).toEqual([
    {
      stepRecordId: records[0]?.id,
      photoCaptureId: "front",
      label: "Front",
      path: step.file("front", "a").path,
      sortOrder: 0
    },
    {
      stepRecordId: records[0]?.id,
      photoCaptureId: "side",
      label: "Side",
      path: step.file("side", "b").path,
      sortOrder: 1
    }
  ]);
});

test("a re-record keeps the unchanged photo's row and returns the replaced photo's path", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  const before = await step.rows();

  const answer = await insertAttributeRecord(client, company.db, {
    jobOperationStepId: step.stepId,
    index: 0,
    booleanValue: true,
    files: [step.file("front", "a"), step.file("side", "c")],
    companyId: company.companyId,
    createdBy: USER
  });

  expect(answer).toEqual({
    error: null,
    refusal: null,
    removedPaths: [step.file("side", "b").path]
  });
  const after = await step.rows();
  expect(after.records).toEqual(before.records);
  expect(after.files[0]).toEqual(before.files[0]);
  expect(after.files.map((f) => f.path)).toEqual([
    step.file("front", "a").path,
    step.file("side", "c").path
  ]);
});

test("deleting an Inspection record deletes its step files", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  const { records } = await step.rows();

  const deleted = await deleteAttributeRecord(client, {
    id: records[0]?.id ?? "",
    companyId: company.companyId,
    userId: USER
  });

  expect(deleted.error).toBeNull();
  expect(await step.rows()).toEqual({ records: [], files: [] });
});

test("a photo of a view the engineer later removed stays with the record on a re-record", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);

  // The engineer drops "Side" from the step after the unit was recorded.
  await seed(company, async (trx) => {
    await trx
      .updateTable("jobOperationStep")
      .set({
        photoCaptures: { ...PHOTO_CAPTURES, items: [PHOTO_CAPTURES.items[0]!] }
      })
      .where("id", "=", step.stepId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  await step.record([step.file("front", "c")]);

  const { files } = await step.rows();
  expect(
    files.map((f) => [f.photoCaptureId, f.label, f.path.split("/").pop()])
  ).toEqual(
    expect.arrayContaining([
      ["front", "Front", "c.jpg"],
      ["side", "Side", "b.jpg"]
    ])
  );
  expect(files).toHaveLength(2);
});
