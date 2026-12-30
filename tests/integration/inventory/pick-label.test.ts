// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A pick label is read for one picked picking list line, through the service
// role: the company filter of `getPickLabel` is all that keeps another
// company's line off a label. A line with nothing on it, or a cancelled one,
// has no bag to label, and the read says why. The picker is who picked, read
// from the rows the pick wrote, so a later return of leftover material does
// not rename it. The MES downloads need the MES Picking screen and the
// picking list's page, read as the service role so they print what a printer
// prints, and refuse a size they cannot print.

import type { Database } from "@carbon/database";
import { getPickLabel, type PickLabelData } from "@carbon/database/pick-labels";
import { path } from "@mes/utils/path";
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
import { lotsOf, seedLot } from "@tests/helpers/lot-stock";
import {
  addNextOperation,
  createBin,
  createPickingList,
  createTrackedMaterialJob,
  issueLot
} from "@tests/helpers/picking";
import { employeeSession } from "@tests/helpers/session";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, describe, vi } from "vitest";
import {
  pickPickingListLineChecked,
  pickPickingListLineEntity,
  setPickingListStatus
} from "~/modules/inventory/inventory.server";
import { cancelOpenPickingListsForJob } from "~/modules/inventory/inventory.service";
import { setJobOperationStatus } from "~/modules/production/production.server";

// A route reads as the signed-in person, and the gateway knows the local
// stack's anonymous key, not the stub the app holds.
beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get("apikey") === "test") {
      headers.set("apikey", localEnv().SUPABASE_ANON_KEY!);
    }
    return network(input, { ...init, headers });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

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

/**
 * The label of a line made by `pickingLine` with its work center, 2 of 2
 * picked, with `overrides`.
 */
const expectedLabel = (
  company: Company,
  line: Line,
  overrides: Partial<PickLabelData> = {}
): PickLabelData => ({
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
  pickerName: "Test Employee",
  ...overrides
});

/** Cancels the line's job, which cancels its open picking list lines, picked or not. */
async function cancelJobLines(company: Company, line: Line) {
  const cancelled = await cancelOpenPickingListsForJob(company.db, {
    jobId: line.jobId,
    companyId: company.companyId,
    userId: USER
  });
  expect(cancelled.error).toBeNull();
}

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
  line: { pickingListLineId: string }
) =>
  getPickLabel(client, {
    pickingListLineId: line.pickingListLineId,
    companyId: company.companyId
  });

/** An employee of the company named `firstName lastName`. */
async function namedEmployee(
  company: Company,
  firstName: string,
  lastName: string
) {
  const id = await createEmployee(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("user")
      .set({ firstName, lastName })
      .where("id", "=", id)
      .execute()
  );
  return id;
}

/** Who last wrote the line, which a return of leftover material changes. */
const updatedByOf = async (company: Company, pickingListLineId: string) =>
  (
    await company.db
      .selectFrom("pickingListLine")
      .select("updatedBy")
      .where("id", "=", pickingListLineId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).updatedBy;

/**
 * Finishes the job's first operation as `userId`, with the company returning
 * picked material by operation: what the operation left at lineside goes back
 * to its shelf. A second operation keeps the job open.
 */
async function finishFirstOperation(
  company: Company,
  as: ReturnType<typeof callersOf>,
  job: { jobId: string; operationId: string },
  userId: string
) {
  await addNextOperation(company, job);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("companySettings")
      .set({ returnPickedMaterialTiming: "operation" })
      .where("id", "=", company.companyId)
      .execute()
  );
  unwrap(
    await setJobOperationStatus(
      as.employee({ "production.jobs": "all" }, { userId }),
      { id: job.operationId, status: "Done" }
    )
  );
}

describe("getPickLabel", () => {
  test("a picked line reads as its label: the job, its customer and part, the item, the quantity, the operation at its work center, and who picked it", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company, { workCenter: true });
    // Not the line's creator: "picked by" is who made the pick.
    const picker = await createEmployee(company);
    await pick(
      as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
      line,
      2
    );

    expect(await labelOf(client, company, line)).toEqual({
      data: expectedLabel(company, line),
      refusal: null,
      error: null
    });
  });

  test("a line whose operation has no work center goes to its lineside bin", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    const picker = await createEmployee(company);
    await pick(
      as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
      line,
      2
    );

    expect(await labelOf(client, company, line)).toEqual({
      data: expectedLabel(company, line, { destinationName: "Lineside" }),
      refusal: null,
      error: null
    });
  });

  test("a Short line is short, with what was picked and what was to pick", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    const picker = await createEmployee(company);
    await pick(
      as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
      line,
      1,
      true
    );

    expect(await labelOf(client, company, line)).toEqual({
      data: expectedLabel(company, line, {
        destinationName: "Lineside",
        isShort: true,
        quantityPicked: 1
      }),
      refusal: null,
      error: null
    });
  });

  test("a line with nothing picked has no label, and says so", async ({
    client,
    company
  }) => {
    const line = await pickingLine(company);

    expect(await labelOf(client, company, line)).toEqual({
      data: null,
      refusal: "nothing-picked",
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
    await cancelJobLines(company, line);
    const row = await company.db
      .selectFrom("pickingListLine")
      .select(["status", "quantityPicked"])
      .where("id", "=", line.pickingListLineId)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "Cancelled", quantityPicked: 1 });

    expect(await labelOf(client, company, line)).toEqual({
      data: null,
      refusal: "line-cancelled",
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
      refusal: "line-not-found",
      error: null
    });
    // In its own company the same line has a label.
    const own = await labelOf(client, otherCompany, theirs);
    expect(own.data?.pickingListLineId).toBe(theirs.pickingListLineId);
  });

  // Cancelling a list at its header leaves its lines' statuses as they were:
  // the list's status is what says the bag is no longer wanted.
  test("a picked line has no label once its picking list is cancelled", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 2);
    unwrap(
      await setPickingListStatus(as.system(), {
        pickingListId: line.pickingListId,
        status: "Cancelled"
      })
    );
    const row = await company.db
      .selectFrom("pickingListLine")
      .select("status")
      .where("id", "=", line.pickingListLineId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("Picked");

    expect(await labelOf(client, company, line)).toEqual({
      data: null,
      refusal: "list-cancelled",
      error: null
    });
  });
});

// A return of what production left writes the line as whoever finished the
// operation: the label must still name who counted the bag.
describe("the picker on a pick label", () => {
  test("stays the picker after another employee's return of leftover material", async ({
    as,
    client,
    company
  }) => {
    const line = await pickingLine(company);
    const picker = await namedEmployee(company, "Pat", "Picker");
    const returner = await namedEmployee(company, "Rory", "Returner");
    await pick(
      as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
      line,
      2
    );

    await finishFirstOperation(company, as, line, returner);

    expect(await updatedByOf(company, line.pickingListLineId)).toBe(returner);
    expect(await labelOf(client, company, line)).toEqual({
      data: expectedLabel(company, line, {
        destinationName: "Lineside",
        pickerName: "Pat Picker"
      }),
      refusal: null,
      error: null
    });
  });

  test("of a batch pick is its picker, after another employee's return of leftover material", async ({
    as,
    client,
    company
  }) => {
    const job = await createTrackedMaterialJob(company, "Batch", {
      material: 6
    });
    const shelf = await createBin(company, "shelf");
    const list = await createPickingList(company, job, {
      quantities: [6],
      from: shelf,
      to: await createBin(company, "lineside")
    });
    const shelfLot = `${company.prefix}-lot`;
    await seedLot(company.db, {
      id: shelfLot,
      readableId: "LOT-1",
      itemId: company.partId,
      companyId: company.companyId,
      createdBy: USER,
      stock: [
        { locationId: company.locationId, storageUnitId: shelf, quantity: 8 }
      ]
    });
    const picker = await namedEmployee(company, "Pat", "Picker");
    const returner = await namedEmployee(company, "Rory", "Returner");
    unwrap(
      await pickPickingListLineEntity(
        as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
        {
          pickingListId: list.pickingListId,
          pickingListLineId: list.lineIds[0]!,
          trackedEntityId: shelfLot,
          fromStorageUnitId: shelf,
          quantity: 6
        }
      )
    );
    // Production takes 2 of the 6 from the lot split off by the pick.
    const [, pickedLot] = await lotsOf(
      company.db,
      company.companyId,
      company.partId
    );
    await issueLot(company, job, pickedLot!.id, 2);

    await finishFirstOperation(company, as, job, returner);

    expect(await updatedByOf(company, list.lineIds[0]!)).toBe(returner);
    const label = await labelOf(client, company, {
      pickingListLineId: list.lineIds[0]!
    });
    expect(label.data?.pickerName).toBe("Pat Picker");
  });
});

const PICKING = { module: "Mes", page: "mes.picking", level: "View" } as const;
const PICKING_LISTS = {
  module: "Inventory",
  page: "inventory.pickingLists",
  level: "View"
} as const;
/** What a download needs: the MES Picking screen and the line's own page. */
const READER = [PICKING, PICKING_LISTS];

// The MES runs in its own server. An ERP suite in this worker may have
// registered in-place loader refusals on the shared auth module.
vi.resetModules();
const [{ loader: pdfDownload }, { loader: zplDownload }] = await Promise.all([
  import("@mes/routes/file+/picking-list-line+/$id.label[.]pdf"),
  import("@mes/routes/file+/picking-list-line+/$id.label[.]zpl")
]);

/** Each MES download route, with the path it is served at. */
const DOWNLOADS = {
  zpl: { loader: zplDownload, url: path.to.file.pickingListLineLabelZpl },
  pdf: { loader: pdfDownload, url: path.to.file.pickingListLineLabelPdf }
};

/**
 * What an MES download route answers an employee of the company holding
 * `grants` for the line's label at `labelSize`: its response, or the
 * redirect it throws.
 */
async function download(
  company: Company,
  format: keyof typeof DOWNLOADS,
  line: Line,
  labelSize: string,
  grants: Parameters<typeof employeeSession>[1] = READER
) {
  const { headers } = await employeeSession(company, grants);
  const { loader, url } = DOWNLOADS[format];
  const request = new Request(
    new URL(url(line.pickingListLineId, { labelSize }), "http://mes.test"),
    { headers }
  );
  const response = await loader({
    params: { id: line.pickingListLineId },
    request,
    context: {}
  } as never).catch((thrown: unknown) => thrown);
  if (!(response instanceof Response)) throw response;
  return response;
}

// The downloads refuse before they read the line: the line here is picked,
// so a label of it exists at a size that fits.
describe.each([
  ["ZPL", "zpl"],
  ["PDF", "pdf"]
] as const)("the MES %s pick label download", (_, format) => {
  test("sends a person without the MES Picking screen to the app's start, though they see picking lists in the ERP", async ({
    as,
    company
  }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 2);

    const response = await download(company, format, line, "label4x2", [
      PICKING_LISTS
    ]);
    expect({
      status: response.status,
      location: response.headers.get("Location")
    }).toEqual({ status: 302, location: "/x" });
  });

  // The download reads as the service role: the line's page is what keeps a
  // label's job and customer from someone who may not see them.
  test("sends a person without Inventory → Picking Lists to the app's start, though they have the MES Picking screen", async ({
    as,
    company
  }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 2);

    const response = await download(company, format, line, "label4x2", [
      PICKING
    ]);
    expect({
      status: response.status,
      location: response.headers.get("Location")
    }).toEqual({ status: 302, location: "/x" });
  });

  test("refuses a label size it does not know", async ({ as, company }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 2);

    expect((await download(company, format, line, "label9x9")).status).toBe(
      400
    );
  });
});

test("the MES ZPL pick label download refuses a label smaller than 3 x 2 inches", async ({
  as,
  company
}) => {
  const line = await pickingLine(company);
  await pick(as.system(), line, 2);

  expect((await download(company, "zpl", line, "label2x1")).status).toBe(400);
});

// The download dialog offers a PDF and, for a thermal size, a ZPL file: a
// size with no ZPL belongs to the PDF route.
test("the MES ZPL pick label download sends a size with no ZPL to the PDF download, at the same size", async ({
  as,
  company
}) => {
  const line = await pickingLine(company);
  await pick(as.system(), line, 2);

  const response = await download(company, "zpl", line, "avery5163");
  expect({
    status: response.status,
    location: response.headers.get("Location")
  }).toEqual({
    status: 302,
    location: path.to.file.pickingListLineLabelPdf(line.pickingListLineId, {
      labelSize: "avery5163"
    })
  });
});

// A printer prints the customer and the picker whatever the person may read:
// the download is the same label, not one with fields quietly missing.
test("the MES ZPL pick label download is the line's whole label, its customer and picker too, for a person who cannot read customers or the item ledger", async ({
  as,
  company
}) => {
  const line = await pickingLine(company);
  const picker = await namedEmployee(company, "Pat", "Picker");
  await pick(
    as.employee({ "inventory.pickingLists": "all" }, { userId: picker }),
    line,
    2
  );

  const response = await download(company, "zpl", line, "label4x2", READER);
  const body = await response.text();
  expect({
    status: response.status,
    type: response.headers.get("Content-Type"),
    job: body.includes("^FH^FDJ-1^FS"),
    item: body.includes(`^FH^FD${company.prefix}-PART^FS`),
    customer: body.includes(`^FH^FD${company.prefix} customer^FS`),
    picker: body.includes("By Pat Picker")
  }).toEqual({
    status: 200,
    type: "application/zpl",
    job: true,
    item: true,
    customer: true,
    picker: true
  });
});

// A PDF opens in the browser's viewer, which prints it at the page's size.
test("the MES PDF pick label download opens in the browser at a thermal label's size", async ({
  as,
  company
}) => {
  const line = await pickingLine(company);
  await pick(as.system(), line, 2);

  const response = await download(company, "pdf", line, "label3x2", READER);
  expect({
    status: response.status,
    type: response.headers.get("Content-Type"),
    disposition: response.headers.get("Content-Disposition")
  }).toEqual({
    status: 200,
    type: "application/pdf",
    disposition: `inline; filename="pick-label-${line.pickingListLineId}.pdf"`
  });
});

test.for([
  ["ZPL", "zpl"],
  ["PDF", "pdf"]
] as const)(
  "the MES %s pick label download of a line with no label answers 404, saying why",
  async ([, format], { as, company }) => {
    const line = await pickingLine(company);
    await pick(as.system(), line, 1);
    await cancelJobLines(company, line);

    const response = await download(company, format, line, "label4x2");
    expect({ status: response.status, body: await response.text() }).toEqual({
      status: 404,
      body: "No pick label: The picking list line is cancelled."
    });
  }
);

// A size too small for a pick label still downloads, as one label on a
// 4" x 2" page: 288 x 144 points.
test("the MES PDF pick label download of a size below 3 x 2 inches is one 4 x 2 inch page", async ({
  as,
  company
}) => {
  const line = await pickingLine(company);
  await pick(as.system(), line, 2);

  const response = await download(company, "pdf", line, "label2x1", READER);
  const body = Buffer.from(await response.arrayBuffer()).toString("latin1");
  expect({
    status: response.status,
    type: response.headers.get("Content-Type"),
    pages: body.match(/\/MediaBox \[[^\]]*\]/g)
  }).toEqual({
    status: 200,
    type: "application/pdf",
    pages: ["/MediaBox [0 0 288 144]"]
  });
});
