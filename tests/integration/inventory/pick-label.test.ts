// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A pick label is read for one picked picking list line, through the service
// role: the company filter of `getPickLabel` is all that keeps another
// company's line off a label. A line with nothing on it, or a cancelled one,
// has no bag to label. The MES download routes refuse a size they cannot
// print.

import type { Database } from "@carbon/database";
import { getPickLabel } from "@carbon/database/pick-labels";
import { loader as pdfDownload } from "@mes/routes/file+/picking-list-line+/$id.label[.]pdf";
import { loader as zplDownload } from "@mes/routes/file+/picking-list-line+/$id.label[.]zpl";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createEmployee,
  createJob,
  createWorkCenter,
  seedBatch,
  USER,
  unwrap
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { createBin, createPickingList } from "@tests/helpers/picking";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { pickPickingListLineChecked } from "~/modules/inventory/inventory.server";
import { cancelOpenPickingListsForJob } from "~/modules/inventory/inventory.service";

/**
 * A job of the company's assembly at revision B for its customer, due
 * 2026-12-01, and a picking list of one line: 2 of the part (EA) for the job's
 * operation, to a lineside bin named "Lineside". Nothing is picked yet. With
 * `workCenter` the operation runs at the company's bench.
 */
async function pickingLine(
  company: Company,
  { workCenter = false }: { workCenter?: boolean } = {}
) {
  await stockPart(company, 10);
  const job = await createJob(company);
  const workCenterId = workCenter ? await createWorkCenter(company) : null;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ customerId: company.customerId, dueDate: "2026-12-01" })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("item")
      .set({ revision: "B" })
      .where("id", "=", company.assemblyId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("item")
      .set({ unitOfMeasureCode: "EA" })
      .where("id", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ workCenterId })
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const list = await createPickingList(company, job, {
    quantities: [2],
    from: null,
    to: await createBin(company, "Lineside")
  });
  return {
    ...job,
    pickingListId: list.pickingListId,
    pickingListLineId: list.lineIds[0]!
  };
}

type Line = Awaited<ReturnType<typeof pickingLine>>;

/** Picks `quantity` on the line in the ERP, as the system unless `ctx`. */
async function pick(
  ctx: Parameters<typeof pickPickingListLineChecked>[0],
  line: Line,
  quantity: number,
  markShort?: boolean
) {
  unwrap(
    await pickPickingListLineChecked(ctx, {
      pickingListId: line.pickingListId,
      pickingListLineId: line.pickingListLineId,
      quantity,
      markShort
    })
  );
}

const labelOf = (
  client: SupabaseClient<Database>,
  company: Company,
  line: Line
) =>
  getPickLabel(client, {
    pickingListLineId: line.pickingListLineId,
    companyId: company.companyId
  });

/** The status an MES download route answers an employee of the company for
 *  the line's label at `labelSize`. */
async function downloadStatus(
  company: Company,
  route: typeof zplDownload,
  line: Line,
  labelSize: string
) {
  const { headers } = await employeeSession(company, [
    { module: "Inventory", page: "inventory.pickingLists", level: "View" }
  ]);
  const url = new URL(
    `/file/picking-list-line/${line.pickingListLineId}/label?labelSize=${labelSize}`,
    "http://mes.test"
  );
  const response = await route({
    params: { id: line.pickingListLineId },
    request: new Request(url, { headers }),
    context: {}
  } as never).catch((thrown: unknown) => thrown);
  if (!(response instanceof Response)) throw response;
  return response.status;
}

describe("getPickLabel", () => {
  test("a picked line reads as its label: the job, its customer and part, the item, the quantity, the operation at its work center, and who picked it", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company, { workCenter: true });
    // Not the line's creator: "picked by" is who last wrote the line.
    const picker = await createEmployee(company);
    await pick(
      as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
      line,
      2
    );

    expect(await labelOf(client, company, line)).toEqual({
      data: {
        pickingListLineId: line.pickingListLineId,
        pickingListReadableId: line.pickingListId,
        jobReadableId: "J-1",
        customerName: `${company.prefix} customer`,
        partReadableId: `${company.prefix}-ASSY.B`,
        itemReadableId: `${company.prefix}-PART`,
        itemName: "Bracket",
        quantityPicked: 2,
        quantityToPick: 2,
        isShort: false,
        unitOfMeasureCode: "EA",
        jobOperationId: line.operationId,
        operationOrder: 1,
        processName: "Assemble 1",
        destinationName: `${company.prefix} bench`,
        dueDate: "2026-12-01",
        pickedByName: "Test Employee"
      },
      error: null
    });
  });

  test("a line whose operation has no work center goes to its lineside bin", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 2);

    const label = await labelOf(client, company, line);
    expect(label.data?.destinationName).toBe("Lineside");
  });

  test("a Short line is short, with what was picked and what was to pick", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 1, true);

    const { data } = await labelOf(client, company, line);
    expect({
      isShort: data?.isShort,
      quantityPicked: data?.quantityPicked,
      quantityToPick: data?.quantityToPick
    }).toEqual({ isShort: true, quantityPicked: 1, quantityToPick: 2 });
  });

  test("a line with nothing picked has no label", async ({
    client,
    company
  }) => {
    const line = await pickingLine(company);

    expect(await labelOf(client, company, line)).toEqual({
      data: null,
      error: null
    });
  });

  test("a cancelled line has no label, though material was picked on it", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 1);
    // Cancelling the job cancels its open picking list lines, picked or not.
    const cancelled = await cancelOpenPickingListsForJob(company.db, {
      jobId: line.jobId,
      companyId: company.companyId,
      userId: USER
    });
    expect(cancelled.error).toBeNull();
    const row = await company.db
      .selectFrom("pickingListLine")
      .select(["status", "quantityPicked"])
      .where("id", "=", line.pickingListLineId)
      .executeTakeFirstOrThrow();
    expect({ ...row, quantityPicked: Number(row.quantityPicked) }).toEqual({
      status: "Cancelled",
      quantityPicked: 1
    });

    expect(await labelOf(client, company, line)).toEqual({
      data: null,
      error: null
    });
  });

  test("another company's picked line is not found", async ({
    client,
    company,
    otherCompany
  }) => {
    const theirs = await pickingLine(otherCompany);
    await pick(callersOf(otherCompany, client).system(), theirs, 2);

    expect(await labelOf(client, company, theirs)).toEqual({
      data: null,
      error: null
    });
    // In its own company the same line has a label.
    const own = await labelOf(client, otherCompany, theirs);
    expect(own.data?.pickingListLineId).toBe(theirs.pickingListLineId);
  });
});

// The downloads refuse a bad size before they read the line: the line here is
// picked, so a label of it exists at a size that fits.
describe.each([
  ["ZPL", zplDownload],
  ["PDF", pdfDownload]
])("the MES %s pick label download", (_, route) => {
  test("refuses a label size it does not know", async ({ as, company }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 2);

    expect(await downloadStatus(company, route, line, "label9x9")).toBe(400);
  });
});

test("the MES ZPL pick label download refuses a label smaller than 3 x 2 inches", async ({
  as,
  company
}) => {
  const line = await pickingLine(company);
  await pick(as.system(), line, 2);

  expect(await downloadStatus(company, zplDownload, line, "label2x1")).toBe(
    400
  );
});
