// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Counts are often wrong, so a picker may take more than the shelf is recorded
// as holding, and the shelf goes below zero until it is counted. A company that
// would rather stop the picker turns on `preventNegativePicking`.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  type Company,
  createJob,
  createWorkCenter,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { createBin, createPickingList } from "@tests/helpers/picking";
import {
  backendPid,
  pausingAfterSelect,
  waitUntilBlocked
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { pickPickingListLineChecked } from "~/modules/inventory/inventory.server";
import { postPicking } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Line = { pickingListId: string; pickingListLineId: string };

/** A picking list from the shelf to lineside, one line for each quantity. */
async function listFor(company: Company, quantities: number[]) {
  const shelf = await createBin(company, "shelf");
  const lineside = await createBin(company, "lineside");
  await company.db
    .updateTable("storageUnit")
    .set({ workCenterId: await createWorkCenter(company) })
    .where("id", "=", lineside)
    .where("companyId", "=", company.companyId)
    .execute();
  const list = await createPickingList(company, await createJob(company), {
    quantities,
    from: shelf,
    to: lineside
  });
  const lines = list.lineIds.map((pickingListLineId): Line => ({
    pickingListId: list.pickingListId,
    pickingListLineId
  }));
  return { shelf, lines };
}

async function preventNegativePicking(company: Company) {
  await company.db
    .updateTable("companySettings")
    .set({ preventNegativePicking: true })
    .where("id", "=", company.companyId)
    .execute();
}

/** Picks the line up to `quantity`: the refusal, or null when it posted. */
async function pick(
  ctx: ServiceContext,
  line: Line,
  quantity: number,
  options: { markShort?: boolean } = {}
) {
  const picked = await pickPickingListLineChecked(ctx, {
    ...line,
    quantity,
    ...options
  });
  return picked.isErr()
    ? { category: picked.error.category, message: picked.error.message }
    : null;
}

/** Picks every line up to its quantity together, as one scan in the MES does:
 *  the refusal, or null when it posted. */
async function scan(company: Company, lines: Line[], quantities: number[]) {
  const picked = await invokePosting(
    handlesOf(company.ctx),
    "post-picking",
    {
      type: "inventoryLines",
      pickingListId: lines[0]!.pickingListId,
      locationId: company.locationId,
      picks: lines.map(({ pickingListLineId }, index) => ({
        pickingListLineId,
        quantity: quantities[index]!,
        expectedPicked: 0
      }))
    },
    postPicking
  );
  return picked.error?.message ?? null;
}

async function createProject(company: Company) {
  const projectId = `${company.prefix}-project`;
  await company.db
    .insertInto("project")
    .values({
      id: projectId,
      name: "Apollo",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  return projectId;
}

/** On hand by storage unit name. */
async function onHand(company: Company) {
  const rows = await company.db
    .selectFrom("itemLedger")
    .leftJoin("storageUnit", "storageUnit.id", "itemLedger.storageUnitId")
    .where("itemLedger.companyId", "=", company.companyId)
    .where("itemLedger.itemId", "=", company.partId)
    .groupBy("storageUnit.name")
    .select([
      "storageUnit.name",
      (eb) => eb.fn.sum<string>("itemLedger.quantity").as("quantity")
    ])
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.name ?? "none", Number(row.quantity)])
  );
}

async function lineOf(company: Company, { pickingListLineId }: Line) {
  const line = await company.db
    .selectFrom("pickingListLine")
    .select(["status", "quantityPicked"])
    .where("id", "=", pickingListLineId)
    .executeTakeFirstOrThrow();
  return { status: line.status, picked: Number(line.quantityPicked) };
}

/** An open inspection lot that holds `quantity` of the part where it sits. */
async function holdForInspection(
  company: Company,
  storageUnitId: string,
  quantity: number
) {
  const id = `${company.prefix}-hold`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("inspection")
      .values({
        id,
        inspectionId: id,
        itemId: company.partId,
        storageUnitId,
        lotSize: quantity,
        sampleSize: 1,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "First",
        sourceDocument: "Receipt",
        sourceDocumentId: `${company.prefix}-receipt`,
        status: "Pending",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

const refused = (message: string) => ({ category: "validation", message });

test("a pick beyond stock takes the shelf below zero by default", async ({
  as,
  company
}) => {
  const { shelf, lines } = await listFor(company, [6]);
  await stockPart(company, 2, undefined, shelf);

  expect(await pick(as.system(), lines[0]!, 6)).toBeNull();

  expect(await onHand(company)).toEqual({ shelf: -4, lineside: 6 });
  expect(await lineOf(company, lines[0]!)).toEqual({
    status: "Picked",
    picked: 6
  });
});

test("a scan of several lines beyond stock takes the shelf below zero by default", async ({
  company
}) => {
  const { shelf, lines } = await listFor(company, [2, 3]);
  await stockPart(company, 4, undefined, shelf);

  expect(await scan(company, lines, [2, 3])).toBeNull();

  expect(await onHand(company)).toEqual({ shelf: -1, lineside: 5 });
});

test("by default a pick still draws from the line's storage unit, where stock held for inspection stops it", async ({
  as,
  company
}) => {
  const { shelf, lines } = await listFor(company, [4]);
  const spare = await createBin(company, "spare");
  await stockPart(company, 5, undefined, shelf);
  await stockPart(company, 4, undefined, spare);
  await holdForInspection(company, shelf, 5);

  // As before the setting existed: the hold guard refuses the draw.
  expect(await pick(as.system(), lines[0]!, 4)).toEqual({
    category: "rule",
    message: `${company.prefix}-PART is held for inspection in shelf. Quality must decide its inspection lot before it can move.`
  });

  expect(await onHand(company)).toEqual({ shelf: 5, spare: 4 });
});

describe("when the company prevents picking beyond stock", () => {
  test("a pick takes free stock before stock held for inspection", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [4]);
    const spare = await createBin(company, "spare");
    await stockPart(company, 5, undefined, shelf);
    await stockPart(company, 4, undefined, spare);
    await holdForInspection(company, shelf, 5);

    expect(await pick(as.system(), lines[0]!, 4)).toBeNull();

    expect(await onHand(company)).toEqual({ shelf: 5, spare: 0, lineside: 4 });
  });

  test("a pick of more than there is, is refused and nothing moves", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [6]);
    await stockPart(company, 2, undefined, shelf);

    expect(await pick(as.system(), lines[0]!, 6)).toEqual(
      refused(
        `Only 2 of ${company.prefix}-PART is in stock to pick, and the pick needs 6. Correct the stock count, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ shelf: 2 });
    expect(await lineOf(company, lines[0]!)).toEqual({
      status: "Pending",
      picked: 0
    });
  });

  test("a pick may take all there is, from every storage unit and from none", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [6]);
    await stockPart(company, 2, undefined, shelf);
    await stockPart(company, 3, undefined, await createBin(company, "spare"));
    await stockPart(company, 1);

    expect(await pick(as.system(), lines[0]!, 6)).toBeNull();

    expect(await onHand(company)).toEqual({
      shelf: 0,
      spare: 0,
      none: 0,
      lineside: 6
    });
  });

  test("what another line picked to lineside cannot be picked again", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [4, 4]);
    await stockPart(company, 6, undefined, shelf);
    expect(await pick(as.system(), lines[0]!, 4)).toBeNull();

    expect(await pick(as.system(), lines[1]!, 4)).toEqual(
      refused(
        `Only 2 of ${company.prefix}-PART is in stock to pick, and the pick needs 4. Correct the stock count, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ shelf: 2, lineside: 4 });
  });

  test("a scan of several lines that needs more than there is, picks none of them", async ({
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2, 3]);
    await stockPart(company, 4, undefined, shelf);

    expect(await scan(company, lines, [2, 3])).toBe(
      `Only 4 of ${company.prefix}-PART is in stock to pick, and the scan needs 5. Scan again and take at most 4, or correct the stock count first.`
    );

    expect(await onHand(company)).toEqual({ shelf: 4 });
    for (const line of lines) {
      expect(await lineOf(company, line)).toEqual({
        status: "Pending",
        picked: 0
      });
    }
  });

  test("a scan of several lines may take all there is, each project's share from its own stock", async ({
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2, 3]);
    const projectId = await createProject(company);
    await stockPart(company, 3, undefined, shelf);
    await company.db
      .updateTable("itemLedger")
      .set({ projectId })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
    await company.db
      .updateTable("pickingListLine")
      .set({ projectId })
      .where("id", "=", lines[1]!.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .execute();
    await stockPart(company, 2, undefined, shelf);

    expect(await scan(company, lines, [2, 3])).toBeNull();

    expect(await onHand(company)).toEqual({ shelf: 0, lineside: 5 });
  });

  test("a scan over a shared line and a project's line names the shared part of the count, and nothing moves", async ({
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2, 3]);
    const projectId = await createProject(company);
    await stockPart(company, 3, undefined, shelf);
    await company.db
      .updateTable("itemLedger")
      .set({ projectId })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
    await company.db
      .updateTable("pickingListLine")
      .set({ projectId })
      .where("id", "=", lines[1]!.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .execute();
    await stockPart(company, 1, undefined, shelf);

    // The project's 3 belong to the project's line of the same scan, so they
    // are not offered as stock to release. A rescan split another way could
    // still fail, so the advice is to pick line by line.
    expect(await scan(company, lines, [2, 3])).toBe(
      `Only 1 of ${company.prefix}-PART is in stock to pick for lines outside a project, and they need 2 of the 5 scanned. Correct the stock count, or pick the lines one at a time.`
    );

    expect(await onHand(company)).toEqual({ shelf: 4 });
  });

  test("a scan over a shared line and a project's line names the project whose stock fell short", async ({
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2, 3]);
    const projectId = await createProject(company);
    await stockPart(company, 1, undefined, shelf);
    await company.db
      .updateTable("itemLedger")
      .set({ projectId })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
    await company.db
      .updateTable("pickingListLine")
      .set({ projectId })
      .where("id", "=", lines[1]!.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .execute();
    await stockPart(company, 4, undefined, shelf);

    expect(await scan(company, lines, [2, 3])).toBe(
      `Only 1 of ${company.prefix}-PART is in stock to pick for lines of project Apollo, and they need 3 of the 5 scanned. Correct the stock count, or pick the lines one at a time.`
    );

    expect(await onHand(company)).toEqual({ shelf: 5 });
  });

  test("a refusal with stock below zero and stock not counted offers both remedies", async ({
    as,
    company
  }) => {
    const { lines } = await listFor(company, [3, 2]);
    expect(await pick(as.system(), lines[0]!, 3)).toBeNull();
    const quarantine = await createBin(company, "quarantine");
    await stockPart(company, 5, undefined, quarantine);
    await company.db
      .updateTable("storageUnit")
      .set({ nettable: false })
      .where("id", "=", quarantine)
      .where("companyId", "=", company.companyId)
      .execute();
    await preventNegativePicking(company);

    expect(await pick(as.system(), lines[1]!, 2)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 2. Below zero: shelf at -3. Not counted: 5 in inactive or non-nettable storage units. Correct the stock count, make that stock available, or mark the line Short.`
      )
    );
  });

  test("stock in an inactive or non-nettable storage unit does not count, and the refusal says where it is", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { lines } = await listFor(company, [2]);
    const quarantine = await createBin(company, "quarantine");
    const closed = await createBin(company, "closed");
    await stockPart(company, 5, undefined, quarantine);
    await stockPart(company, 3, undefined, closed);
    await company.db
      .updateTable("storageUnit")
      .set({ nettable: false })
      .where("id", "=", quarantine)
      .where("companyId", "=", company.companyId)
      .execute();
    await company.db
      .updateTable("storageUnit")
      .set({ active: false })
      .where("id", "=", closed)
      .where("companyId", "=", company.companyId)
      .execute();

    // The count is right, so the advice is not to correct it.
    expect(await pick(as.system(), lines[0]!, 2)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 2. Not counted: 8 in inactive or non-nettable storage units. Make that stock available, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ quarantine: 5, closed: 3 });
  });

  test("a project's stock does not count for a job outside the project", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2]);
    await stockPart(company, 5, undefined, shelf);
    const projectId = await createProject(company);
    await company.db
      .updateTable("itemLedger")
      .set({ projectId })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();

    expect(await pick(as.system(), lines[0]!, 2)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 2. Not counted: 5 that belongs to projects. Make that stock available, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ shelf: 5 });
  });

  test("an item that keeps no stock can still be picked", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { lines } = await listFor(company, [2]);
    await company.db
      .updateTable("item")
      .set({ itemTrackingType: "Non-Inventory" })
      .where("id", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();

    expect(await pick(as.system(), lines[0]!, 2)).toBeNull();

    expect(await lineOf(company, lines[0]!)).toEqual({
      status: "Picked",
      picked: 2
    });
  });

  test("what is there can be picked as the line is marked Short", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [6]);
    await stockPart(company, 2, undefined, shelf);

    expect(
      await pick(as.system(), lines[0]!, 2, { markShort: true })
    ).toBeNull();

    expect(await onHand(company)).toEqual({ shelf: 0, lineside: 2 });
    expect(await lineOf(company, lines[0]!)).toEqual({
      status: "Short",
      picked: 2
    });
  });

  test("a Short of more than there is, says how many may be entered", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [6]);
    await stockPart(company, 2, undefined, shelf);

    // The person is already marking the line Short.
    expect(await pick(as.system(), lines[0]!, 3, { markShort: true })).toEqual(
      refused(
        `Only 2 of ${company.prefix}-PART is in stock to pick, and the pick needs 3. Enter at most 2, or correct the stock count first.`
      )
    );

    expect(await lineOf(company, lines[0]!)).toEqual({
      status: "Pending",
      picked: 0
    });
  });

  test("a pick on a line partly picked names what it adds and what was picked", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [6]);
    await stockPart(company, 2, undefined, shelf);
    expect(await pick(as.system(), lines[0]!, 2)).toBeNull();

    // The line shows 6: the message must not read as if the line needs 4.
    expect(await pick(as.system(), lines[0]!, 6)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 4 more on top of the 2 already picked. Correct the stock count, or mark the line Short.`
      )
    );
  });

  test("a storage unit below zero cancels what another holds, and the refusal names it", async ({
    as,
    company
  }) => {
    const { lines } = await listFor(company, [3, 3]);
    expect(await pick(as.system(), lines[0]!, 3)).toBeNull();
    const spare = await createBin(company, "spare");
    await stockPart(company, 3, undefined, spare);
    await preventNegativePicking(company);

    // The location's on-hand is 0 (shelf -3, spare 3), so nothing is left.
    expect(await pick(as.system(), lines[1]!, 3)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 3. Below zero: shelf at -3. That cancels 3 of the 3 in stock elsewhere. Correct the stock count, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ shelf: -3, spare: 3, lineside: 3 });
  });

  test("a storage unit below zero with no stock elsewhere is named, and cancels nothing", async ({
    as,
    company
  }) => {
    // The setting is turned on over a shelf picked below zero before.
    const { lines } = await listFor(company, [3, 2]);
    expect(await pick(as.system(), lines[0]!, 3)).toBeNull();
    await preventNegativePicking(company);

    expect(await pick(as.system(), lines[1]!, 2)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 2. Below zero: shelf at -3. Correct the stock count, or mark the line Short.`
      )
    );
  });

  test("stock below zero outside any storage unit is named, though no storage unit shows it", async ({
    as,
    company
  }) => {
    const { shelf, lines } = await listFor(company, [3, 4]);
    await company.db
      .updateTable("pickingListLine")
      .set({ storageUnitId: null })
      .where("id", "=", lines[0]!.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(await pick(as.system(), lines[0]!, 3)).toBeNull();
    await stockPart(company, 5, undefined, shelf);
    await preventNegativePicking(company);

    expect(await pick(as.system(), lines[1]!, 4)).toEqual(
      refused(
        `Only 2 of ${company.prefix}-PART is in stock to pick, and the pick needs 4. Below zero: stock with no storage unit at -3. That cancels 3 of the 5 in stock elsewhere. Correct the stock count, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ none: -3, shelf: 5, lineside: 3 });
  });

  test("stock held for inspection does not count, and the refusal says so", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2]);
    await stockPart(company, 5, undefined, shelf);
    await holdForInspection(company, shelf, 5);

    expect(await pick(as.system(), lines[0]!, 2)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 2. Not counted: 5 held for inspection. Make that stock available, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ shelf: 5 });
  });

  test("a line of a project's job counts only that project's stock, and the refusal names the shared stock wherever it sits", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [2]);
    await stockPart(company, 5, undefined, shelf);
    const quarantine = await createBin(company, "quarantine");
    await stockPart(company, 3, undefined, quarantine);
    await company.db
      .updateTable("storageUnit")
      .set({ nettable: false })
      .where("id", "=", quarantine)
      .where("companyId", "=", company.companyId)
      .execute();
    await company.db
      .updateTable("pickingListLine")
      .set({ projectId: await createProject(company) })
      .where("id", "=", lines[0]!.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .execute();

    expect(await pick(as.system(), lines[0]!, 2)).toEqual(
      refused(
        `None of ${company.prefix}-PART is in stock to pick, and the pick needs 2. Not counted: 8 of shared stock, which a project's line does not take. Make that stock available, or mark the line Short.`
      )
    );

    expect(await onHand(company)).toEqual({ shelf: 5, quarantine: 3 });
  });

  test("a line that cannot be picked says why, before stock is checked", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    // The second line keeps the list open.
    const { lines } = await listFor(company, [2, 1]);
    await company.db
      .updateTable("pickingListLine")
      .set({ status: "Cancelled" })
      .where("id", "=", lines[0]!.pickingListLineId)
      .where("companyId", "=", company.companyId)
      .execute();

    expect(await pick(as.system(), lines[0]!, 2)).toEqual(
      refused(
        "A Cancelled picking list line is final: it cannot move to Picked."
      )
    );
  });

  test("a line picked before the shelf went below zero can still be put back", async ({
    as,
    company
  }) => {
    // The second line keeps the list open.
    const { shelf, lines } = await listFor(company, [6, 1]);
    await stockPart(company, 2, undefined, shelf);
    expect(await pick(as.system(), lines[0]!, 6)).toBeNull();
    await preventNegativePicking(company);

    expect(await pick(as.system(), lines[0]!, 0)).toBeNull();

    expect(await onHand(company)).toEqual({ shelf: 2, lineside: 0 });
  });

  test("of two picks at once for the same stock, the second sees what the first left", async ({
    as,
    company,
    connect
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [4, 4]);
    await stockPart(company, 6, undefined, shelf);
    const [one, two] = [await connect(), await connect()];
    const [onePid, twoPid] = [await backendPid(one), await backendPid(two)];

    let second: ReturnType<typeof pick> | undefined;
    const first = await pick(
      as.system({
        pg: pausingAfterSelect(one, "itemLedger", async () => {
          let finished = false;
          second = pick(as.system({ pg: two }), lines[1]!, 4).finally(() => {
            finished = true;
          });
          await waitUntilBlocked(company.db, onePid, twoPid, () => finished);
        })
      }),
      lines[0]!,
      4
    );

    expect(first).toBeNull();
    expect(await second).toEqual(
      refused(
        `Only 2 of ${company.prefix}-PART is in stock to pick, and the pick needs 4. Correct the stock count, or mark the line Short.`
      )
    );
    expect(await onHand(company)).toEqual({ shelf: 2, lineside: 4 });
  });
});
