// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Inspection step's photos as the MES records them: the record waits for
// each required photo, keeps an unchanged photo's row on a re-record, and an
// undo takes the photos with it.

import { getSessionFlash } from "@carbon/auth/session.server";
import { findUnusedInspectionPhotos } from "@carbon/database/storage-objects";
import { now } from "@internationalized/date";
import {
  deleteStepRecord,
  getUnitStepRecords
} from "@mes/services/operations.service";
import { recordStep } from "@mes/services/step-record.server";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { mesFloor } from "@tests/helpers/mes-floor";
import { expect, test } from "@tests/helpers/test";
import type { Kysely } from "kysely";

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
  await seedBatch(company, async (trx) => {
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
    photoCaptureId
  });

  /** What the browser's upload leaves in the company's bucket. */
  const upload = async (
    paths: string[],
    { type = "image/jpeg", ageHours = 0 } = {}
  ) => {
    const storage = company.db.withSchema("storage") as unknown as Kysely<{
      buckets: { id: string; name: string };
      objects: {
        bucket_id: string;
        name: string;
        metadata: string;
        created_at: string;
      };
    }>;
    await storage
      .insertInto("buckets")
      .values({ id: company.companyId, name: company.companyId })
      .onConflict((oc) => oc.column("id").doNothing())
      .execute();
    if (paths.length === 0) return;
    const createdAt = now("UTC")
      .subtract({ hours: ageHours })
      .toAbsoluteString();
    await storage
      .insertInto("objects")
      .values(
        paths.map((path) => ({
          bucket_id: company.companyId,
          name: path,
          metadata: JSON.stringify({ mimetype: type }),
          created_at: createdAt
        }))
      )
      .onConflict((oc) => oc.doNothing())
      .execute();
  };

  /**
   * Records the step as the MES does. The photos are uploaded first unless
   * told otherwise; `filesSent: false` is a page from before step files.
   * `result: null` sends no Pass/Fail, as an operator who never chose one.
   */
  const record = async (
    files: ReturnType<typeof file>[],
    {
      uploaded = true,
      index = 0,
      filesSent = true,
      result = "true" as "true" | "false" | null
    } = {}
  ) => {
    if (uploaded) await upload(files.map((f) => f.path));
    const body = new FormData();
    body.set("jobOperationStepId", stepId);
    body.set("index", String(index));
    if (result !== null) body.set("booleanValue", result);
    if (filesSent) body.set("filesSent", "true");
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

  return { floor, stepId, file, upload, record, rows };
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

test("an Inspection record with no Pass or Fail is refused and writes nothing", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  const answer = await step.record(
    [step.file("front", "a"), step.file("side", "b")],
    { result: null }
  );
  expect(await toast(answer)).toBe("Choose Pass or Fail");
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

test("a re-record keeps the unchanged photo's row and replaces only the retaken one", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  const before = await step.rows();

  await step.record([step.file("front", "a"), step.file("side", "c")]);

  const after = await step.rows();
  expect(after.records).toEqual(before.records);
  expect(after.files[0]).toEqual(before.files[0]);
  expect(after.files.map((f) => f.path)).toEqual([
    step.file("front", "a").path,
    step.file("side", "c").path
  ]);
});

test("a photo the client names but never uploaded does not count", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  const answer = await step.record(
    [step.file("front", "a"), step.file("side", "b")],
    { uploaded: false }
  );
  expect(await toast(answer)).toBe("A photo was not uploaded");
  expect(await step.rows()).toEqual({ records: [], files: [] });
});

test("an upload that is not an image does not count", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  const files = [step.file("front", "a"), step.file("side", "b")];
  await step.upload([files[0]!.path]);
  await step.upload([files[1]!.path], { type: "application/pdf" });
  const answer = await step.record(files, { uploaded: false });
  expect(await toast(answer)).toBe("A photo is not an image");
  expect(await step.rows()).toEqual({ records: [], files: [] });
});

test("one unit's record cannot take another unit's photo", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  const first = [step.file("front", "a"), step.file("side", "b")];
  await step.record(first);

  // Unit 2 names unit 1's photos: undoing unit 2 would otherwise remove them.
  const answer = await step.record(first, { index: 1 });

  expect(await toast(answer)).toBe("A photo is not part of this step");
  const { records, files } = await step.rows();
  expect(records).toHaveLength(1);
  expect(files).toHaveLength(2);
});

test("a unit's history has its own photos, in the order the step asks for them", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  await step.record([step.file("side", "d"), step.file("front", "c")], {
    index: 1
  });
  const history = await getUnitStepRecords(client, {
    companyId: company.companyId,
    operationId: step.floor.operationId,
    trackedEntityId: step.floor.unit(2)
  });
  expect(
    history.data?.flatMap((operation) =>
      operation.jobOperationStep.flatMap((recorded) =>
        recorded.jobOperationStepRecord.flatMap((record) =>
          record.jobOperationStepRecordFile.map(({ label, path }) => [
            label,
            path
          ])
        )
      )
    )
  ).toEqual([
    ["Front", step.file("front", "c").path],
    ["Side", step.file("side", "d").path]
  ]);
});

test("the cleanup finds only old photos that no record uses", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  const used = [step.file("front", "a"), step.file("side", "b")];
  const retaken = step.file("side", "old");
  const stillOpen = step.file("side", "fresh");
  await step.upload(
    [...used, retaken].map((f) => f.path),
    { ageHours: 48 }
  );
  await step.upload([stillOpen.path]);
  await step.record(used, { uploaded: false });

  const unused = await findUnusedInspectionPhotos(company.db, {
    minAgeHours: 24,
    limit: 1000
  });

  expect(unused.filter((o) => o.bucket === company.companyId)).toEqual([
    { bucket: company.companyId, name: retaken.path }
  ]);
});

test("deleting an Inspection record deletes its step files", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  const { records } = await step.rows();

  const deleted = await deleteStepRecord(company.db, {
    id: records[0]?.id ?? "",
    companyId: company.companyId,
    userId: USER
  });

  expect(deleted).toEqual({ deleted: true });
  expect(await step.rows()).toEqual({ records: [], files: [] });
});

test("another operator cannot delete an operator's Inspection record", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  const { records } = await step.rows();

  const deleted = await deleteStepRecord(company.db, {
    id: records[0]?.id ?? "",
    companyId: company.companyId,
    userId: "another-operator"
  });

  expect(deleted).toEqual({ deleted: false });
  expect((await step.rows()).records).toHaveLength(1);
});

test("a photo of a view the engineer later removed stays with the record on a re-record", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);

  // The engineer drops "Side" from the step after the unit was recorded.
  await seedBatch(company, async (trx) => {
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

test("an older page's re-record that sends no photo keeps the record's photos", async ({
  client,
  company
}) => {
  const step = await inspectionStep(client, company);
  await step.record([step.file("front", "a"), step.file("side", "b")]);
  const before = await step.rows();

  await step.record([], { filesSent: false });

  expect((await step.rows()).files).toEqual(before.files);
});
