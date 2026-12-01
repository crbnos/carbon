// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Before step files, the MES kept an Inspection step's one photo in its
// record's `value`. The migration that added step files moves each of those
// into a step file with `move_inspection_values_to_step_files()`; readers now
// look only at step files, so a photo the move skips is lost to every view.

import {
  createCompany,
  type Company,
  createJob,
  seed,
  USER
} from "@e2e/helpers/company";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

let f: Company;
let photoPath: string;
let inspectionStepId: string;
let checkboxStepId: string;

test.beforeAll(async ({ db }) => {
  f = await createCompany(db);
  const job = await createJob(f, "legacy");
  inspectionStepId = `${f.prefix}-inspection`;
  checkboxStepId = `${f.prefix}-checkbox`;
  photoPath = `${f.companyId}/job/${job.operationId}/${inspectionStepId}/abc/front panel.jpg`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("jobOperationStep")
      .values([
        {
          id: inspectionStepId,
          operationId: job.operationId,
          name: "Inspect",
          type: "Inspection",
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: checkboxStepId,
          operationId: job.operationId,
          name: "Deburred",
          type: "Checkbox",
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("jobOperationStepRecord")
      .values([
        // The MES's single photo: a path under the company's folder.
        {
          jobOperationStepId: inspectionStepId,
          index: 0,
          value: photoPath,
          booleanValue: true,
          companyId: f.companyId,
          createdBy: USER
        },
        // Text an API caller wrote: not a photo.
        {
          jobOperationStepId: inspectionStepId,
          index: 1,
          value: "looked fine",
          booleanValue: true,
          companyId: f.companyId,
          createdBy: USER
        },
        // Not an Inspection step: never touched.
        {
          jobOperationStepId: checkboxStepId,
          index: 0,
          value: `${f.companyId}/job/x/y/z.jpg`,
          booleanValue: true,
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
  });
});

const move = async () =>
  (
    await sql<{
      moved: number;
    }>`SELECT move_inspection_values_to_step_files() AS moved`.execute(f.db)
  ).rows[0]?.moved;

const state = async () => {
  const records = await f.db
    .selectFrom("jobOperationStepRecord")
    .select(["jobOperationStepId", "index", "value"])
    .where("jobOperationStepId", "in", [inspectionStepId, checkboxStepId])
    .orderBy("jobOperationStepId")
    .orderBy("index")
    .execute();
  const files = await f.db
    .selectFrom("jobOperationStepRecordFile")
    .select(["photoCaptureId", "label", "path", "fileName", "sortOrder"])
    .where("companyId", "=", f.companyId)
    .execute();
  return { records, files };
};

describe("moving legacy Inspection photos into step files", () => {
  test("moves the photo, leaves other values, and moves nothing a second time", async () => {
    // Other companies' legacy rows may move too; this company's count is checked below.
    await move();
    const after = await state();

    expect(after.files).toEqual([
      {
        photoCaptureId: null,
        label: "Photo",
        path: photoPath,
        fileName: "front panel.jpg",
        sortOrder: 0
      }
    ]);
    expect(after.records).toEqual([
      {
        jobOperationStepId: checkboxStepId,
        index: 0,
        value: `${f.companyId}/job/x/y/z.jpg`
      },
      { jobOperationStepId: inspectionStepId, index: 0, value: null },
      { jobOperationStepId: inspectionStepId, index: 1, value: "looked fine" }
    ]);

    await move();
    expect(await state()).toEqual(after);
  });
});
