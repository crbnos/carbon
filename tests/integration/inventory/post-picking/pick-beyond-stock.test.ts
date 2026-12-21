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

const refusal = (company: Company, available: number, needed: number) => ({
  category: "validation",
  message: `Only ${available} of ${company.prefix}-PART is in stock to pick, and the pick needs ${needed}. Correct the stock count, or mark the line Short.`
});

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

describe("when the company prevents picking beyond stock", () => {
  test("a pick of more than there is, is refused and nothing moves", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { shelf, lines } = await listFor(company, [6]);
    await stockPart(company, 2, undefined, shelf);

    expect(await pick(as.system(), lines[0]!, 6)).toEqual(
      refusal(company, 2, 6)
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
      refusal(company, 2, 4)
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
      refusal(company, 4, 5).message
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

  test("stock in a non-nettable storage unit does not count", async ({
    as,
    company
  }) => {
    await preventNegativePicking(company);
    const { lines } = await listFor(company, [2]);
    const quarantine = await createBin(company, "quarantine");
    await stockPart(company, 5, undefined, quarantine);
    await company.db
      .updateTable("storageUnit")
      .set({ nettable: false })
      .where("id", "=", quarantine)
      .where("companyId", "=", company.companyId)
      .execute();

    expect(await pick(as.system(), lines[0]!, 2)).toEqual(
      refusal(company, 0, 2)
    );

    expect(await onHand(company)).toEqual({ quarantine: 5 });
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
      refusal(company, 0, 2)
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
    expect(await second).toEqual(refusal(company, 2, 4));
    expect(await onHand(company)).toEqual({ shelf: 2, lineside: 4 });
  });
});
