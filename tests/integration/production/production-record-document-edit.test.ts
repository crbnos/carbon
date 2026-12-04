// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's one edit of its Production Record PDF: saved whatever the job's status
// or its versions, printed by the live record and by every version, and deleted
// with the job.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import type {
  DocumentEdit,
  DocumentTemplate
} from "@packages/documents/src/template";
import { getPrintedTemplate } from "@packages/lib/src/document-edit.server";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  confirmProductionRecordVersion,
  getProductionRecordVersions,
  reviewProductionRecordVersion
} from "~/modules/production/production.service";
import { saveDocumentEditRow } from "~/modules/settings/settings.service";

const NOW = "2026-11-02T08:00:00.000Z";

const EDIT = {
  blocks: {
    recordScrap: { visible: false },
    recordMaterials: { text: { heading: "Parts used" }, hide: ["unit"] }
  },
  settings: {}
};

/** The system caller on its own connection, as the service function runs it. */
const contextOn = (f: Company, db: Db) =>
  systemServiceOf({ db, companyId: f.companyId, userId: USER }, f.groupId);

async function jobWithStatus(
  f: Company,
  key: string,
  status: "Completed" | "Closed" = "Completed"
) {
  const { jobId } = await createJob(f, key);
  await setStatus(f, jobId, status);
  return jobId;
}

const setStatus = (f: Company, jobId: string, status: "Completed" | "Closed") =>
  seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

const reviewOn = (ctx: ServiceContext, jobId: string) =>
  ctx.transaction((tx) =>
    reviewProductionRecordVersion(tx, {
      jobId,
      correctionReason: null,
      timeZone: "UTC",
      now: NOW
    })
  );

/** Review, then Confirm, version 1 of the job's record. */
async function confirmedVersion(f: Company, jobId: string) {
  expect((await reviewOn(contextOn(f, f.db), jobId)).error).toBeNull();
  const [v1] = await getProductionRecordVersions(f.db, f.companyId, jobId);
  const row = await f.db
    .selectFrom("productionRecord")
    .select("snapshotHash")
    .where("id", "=", v1!.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const { error } = await contextOn(f, f.db).transaction((tx) =>
    confirmProductionRecordVersion(tx, {
      jobId,
      recordId: v1!.id,
      expectedHash: row.snapshotHash,
      timeZone: "UTC",
      now: NOW
    })
  );
  expect(error).toBeNull();
  return v1!.id;
}

const save = (f: Company, jobId: string, edit: DocumentEdit) =>
  saveDocumentEditRow(f.db, {
    companyId: f.companyId,
    documentType: "productionRecord",
    documentId: jobId,
    edit,
    userId: USER
  });

async function editOf(f: Company, jobId: string) {
  return f.db
    .selectFrom("documentEdit")
    .select(["blocks", "settings"])
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "productionRecord")
    .where("documentId", "=", jobId)
    .executeTakeFirst();
}

// renderProductionRecordPdf prints the live record and every version with this
// template: it keys the edit by the source's job id, never by a version.
const printedTemplate = (
  f: Company,
  client: Parameters<typeof getPrintedTemplate>[0],
  jobId: string
): Promise<DocumentTemplate> =>
  getPrintedTemplate(client, {
    companyId: f.companyId,
    documentType: "productionRecord",
    documentId: jobId
  });

/** Which sections print, and the Materials heading. */
const layoutOf = (template: DocumentTemplate) => ({
  hidden: template.blocks.filter((b) => !b.visible).map((b) => b.id),
  materialsHeading: template.blocks.find((b) => b.id === "recordMaterials")
    ?.text?.heading
});

test("the edit saves on a Completed job, after Confirm, and on a Closed job", async ({
  company: f
}) => {
  const jobId = await jobWithStatus(f, "record-edit-always");
  expect(await save(f, jobId, EDIT)).toBe("saved");

  await confirmedVersion(f, jobId);
  const after = {
    ...EDIT,
    blocks: { recordMaterials: { text: { heading: "After Confirm" } } }
  };
  expect(await save(f, jobId, after)).toBe("saved");
  expect((await editOf(f, jobId))?.blocks).toEqual(after.blocks);

  await setStatus(f, jobId, "Closed");
  expect(await save(f, jobId, EDIT)).toBe("saved");
  expect((await editOf(f, jobId))?.blocks).toEqual(EDIT.blocks);
});

test("a Confirmed version prints the company template with the edit saved after Confirm", async ({
  company: f,
  client
}) => {
  const jobId = await jobWithStatus(f, "record-edit-printed");
  await confirmedVersion(f, jobId);
  expect(await save(f, jobId, EDIT)).toBe("saved");

  // The company later hides Steps and renames the Materials heading.
  const blocks = [
    "header",
    "recordIdentification",
    "recordMaterials",
    "recordSteps",
    "recordScrap",
    "recordOutput",
    "recordPurchases",
    "recordSignOff"
  ].map((id) => ({
    id,
    type: id,
    visible: id !== "recordSteps",
    ...(id === "recordMaterials" ? { text: { heading: "Company words" } } : {})
  }));
  await seed(f, (trx) =>
    trx
      .insertInto("documentTemplate")
      .values({
        companyId: f.companyId,
        documentType: "productionRecord",
        blocks: JSON.stringify(blocks),
        createdBy: USER
      })
      .execute()
  );

  expect(layoutOf(await printedTemplate(f, client, jobId))).toEqual({
    hidden: ["recordSteps", "recordScrap"],
    materialsHeading: "Parts used"
  });
});

test("deleting the job deletes its Production Record edit", async ({
  company: f
}) => {
  const jobId = await jobWithStatus(f, "record-edit-delete");
  expect(await save(f, jobId, EDIT)).toBe("saved");

  await seed(f, (trx) =>
    trx
      .deleteFrom("job")
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

  expect(await editOf(f, jobId)).toBeUndefined();
});
