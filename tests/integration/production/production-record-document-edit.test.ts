// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's one edit of its Production Record PDF: saved whatever the job's status
// or its versions, printed by the live record and by every version, and deleted
// with the job.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  type DocumentBlock,
  type DocumentEdit,
  type DocumentTemplate,
  resolveTemplate
} from "@packages/documents/src/template";
import { getPrintedDocument } from "@packages/lib/src/document-edit.server";
import {
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  confirmProductionRecordVersion,
  getProductionRecordVersions,
  reviewProductionRecordVersion
} from "~/modules/production/production.service";
import { saveDocumentEdit } from "~/modules/settings/settings.server";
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
  seedBatch(f, (trx) =>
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
  expect(await reviewOn(contextOn(f, f.db), jobId)).toBeOk();
  const [v1] = await getProductionRecordVersions(f.db, f.companyId, jobId);
  const row = await f.db
    .selectFrom("productionRecord")
    .select("snapshotHash")
    .where("id", "=", v1!.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const settled = await contextOn(f, f.db).transaction((tx) =>
    confirmProductionRecordVersion(tx, {
      jobId,
      recordId: v1!.id,
      expectedHash: row.snapshotHash,
      timeZone: "UTC",
      now: NOW
    })
  );
  expect(settled).toBeOk();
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
const printedTemplate = async (
  f: Company,
  client: Parameters<typeof getPrintedDocument>[0],
  jobId: string
): Promise<DocumentTemplate> => {
  const { template } = await getPrintedDocument(client, {
    companyId: f.companyId,
    documentType: "productionRecord",
    documentId: jobId
  });
  return template;
};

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
  await seedBatch(f, (trx) =>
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

  await seedBatch(f, (trx) =>
    trx
      .deleteFrom("job")
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

  expect(await editOf(f, jobId)).toBeUndefined();
});

describe("saving a Production Record edit through the operation", () => {
  const JOBS = { "production.jobs": "all" } as const;
  const record = resolveTemplate("productionRecord", null);
  /** What the editor posts: the whole draft, as the route sends it. */
  const draft = (
    jobId: string,
    blocks: DocumentBlock[] = record.blocks,
    settings: DocumentTemplate["settings"] = record.settings
  ) => ({
    documentType: "productionRecord" as const,
    documentId: jobId,
    blocks,
    settings
  });
  const withBlock = (id: string, change: Partial<DocumentBlock>) =>
    record.blocks.map((b) =>
      b.id === id ? ({ ...b, ...change } as DocumentBlock) : b
    );
  const words: DocumentBlock = {
    id: "words",
    type: "richText",
    visible: true,
    content: { type: "doc", content: [] }
  };

  // A crafted request skips the editor; the save is the one gate left.
  test.for([
    [
      "an added built-in section",
      () => [
        ...record.blocks,
        { id: "moreMaterials", type: "recordMaterials", visible: true }
      ]
    ],
    [
      "a section listed twice",
      () => [
        ...record.blocks,
        record.blocks.find((b) => b.id === "recordScrap")!
      ]
    ],
    ["a hidden sign-off", () => withBlock("recordSignOff", { visible: false })]
  ] as const)(
    "refuses %s and writes no edit",
    async ([name, blocks], { as, company: f }) => {
      const jobId = await jobWithStatus(
        f,
        `record-edit-${name.replaceAll(" ", "-")}`
      );
      const result = await saveDocumentEdit(
        as.employee(JOBS),
        draft(jobId, blocks() as DocumentBlock[])
      );
      expect(result).toBeRefused({ category: "validation" });
      expect(await editOf(f, jobId)).toBeUndefined();
    }
  );

  test("refuses a changed record value and writes no edit", async ({
    as,
    company: f
  }) => {
    const jobId = await jobWithStatus(f, "record-edit-value");
    const result = await saveDocumentEdit(
      as.employee(JOBS),
      draft(jobId, record.blocks, {
        ...record.settings,
        valueEdits: { document: { "job.number": "JOB-9" } }
      })
    );
    expect(result).toBeRefused({ category: "validation" });
    expect(await editOf(f, jobId)).toBeUndefined();
  });

  test("refuses a caller without Edit on Jobs", async ({ as, company: f }) => {
    const jobId = await jobWithStatus(f, "record-edit-view-only");
    const result = await saveDocumentEdit(
      as.employee({ "production.jobs": ["view"] }),
      draft(jobId, withBlock("recordScrap", { visible: false }))
    );
    expect(result).toBeRefused({ category: "forbidden" });
    expect(await editOf(f, jobId)).toBeUndefined();
  });

  test("saves a renamed heading and an added text section", async ({
    as,
    company: f
  }) => {
    const jobId = await jobWithStatus(f, "record-edit-valid");
    const blocks = [
      ...withBlock("recordMaterials", { text: { heading: "Parts used" } }),
      words
    ];
    const result = await saveDocumentEdit(
      as.employee(JOBS),
      draft(jobId, blocks)
    );
    expect(result).toBeOk();
    expect(await editOf(f, jobId)).toEqual({
      blocks: { recordMaterials: { text: { heading: "Parts used" } } },
      settings: { added: [words] }
    });
  });
});
