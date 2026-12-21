// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A receipt line of a serial part has one box per received unit. Each box saves
// as it is left; a value that is refused empties its box, so the serial it held
// before cannot post in its place.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  type Company,
  seed,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { type Db, withRefusedWrites } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import {
  backendPid,
  pausingAfterSelect,
  waitUntilBlocked,
  within
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  deleteReceiptLine,
  postReceipt,
  setReceiptLineSerial,
  setReceiptLineSerialProperties,
  splitReceiptLine,
  updateReceiptLines
} from "~/modules/inventory/inventory.server";
import { invokeCreate } from "~/modules/shared/shared.service";

const serialItemId = (company: Company) => `${company.prefix}-serial`;

async function createSerialPart(company: Company) {
  await seed(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: serialItemId(company),
        readableId: serialItemId(company),
        name: "Motor",
        type: "Part",
        itemTrackingType: "Serial",
        replenishmentSystem: "Buy",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
}

/** A Draft receipt for `quantity` of the serial part (or `itemId`), on a new order. */
async function draftReceipt(
  company: Company,
  quantity = 3,
  key = "1",
  itemId = serialItemId(company)
) {
  const purchaseOrderId = `${company.prefix}-po-${key}`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: `PO-${key}`,
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: company.locationId,
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId,
        purchaseQuantity: quantity,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  const line = await company.db
    .selectFrom("receiptLine")
    .select("id")
    .where("receiptId", "=", receipt.id)
    .executeTakeFirstOrThrow();
  return { receiptId: receipt.id, receiptLineId: line.id, purchaseOrderId };
}

type Receipt = Awaited<ReturnType<typeof draftReceipt>>;

/** Saves each serial in the box of its position. */
async function fillBoxes(
  ctx: ServiceContext,
  receipt: Receipt,
  serialNumbers: string[]
) {
  for (const [index, serialNumber] of serialNumbers.entries()) {
    unwrap(
      await setReceiptLineSerial(ctx, { ...receipt, index, serialNumber })
    );
  }
}

/** The line's filled boxes, in order. */
async function boxesOf(company: Company, { receiptLineId }: Receipt) {
  return company.db
    .selectFrom("trackedEntity")
    .select([
      "id",
      "readableId",
      "status",
      sql<number>`(attributes ->> 'Receipt Line Index')::int`.as("index")
    ])
    .where("companyId", "=", company.companyId)
    .where(sql<boolean>`attributes ->> 'Receipt Line' = ${receiptLineId}`)
    .orderBy("index")
    .execute();
}

const serialsOf = async (company: Company, receipt: Receipt) =>
  (await boxesOf(company, receipt)).map((box) => [box.index, box.readableId]);

async function statusAndStock(company: Company, { receiptId }: Receipt) {
  const receipt = await company.db
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", receiptId)
    .executeTakeFirstOrThrow();
  const ledger = await company.db
    .selectFrom("itemLedger")
    .select("quantity")
    .where("documentId", "=", receiptId)
    .execute();
  return {
    status: receipt.status,
    received: ledger.map((row) => Number(row.quantity))
  };
}

describe("a receipt line's serial boxes", () => {
  test("a saved box holds one unit, which a new value renames and an empty one deletes", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    const save = async (index: number, serialNumber: string) =>
      unwrap(
        await setReceiptLineSerial(ctx, { ...receipt, index, serialNumber })
      );

    await save(0, "SN-1");
    await save(2, "SN-3");
    const [first] = await boxesOf(company, receipt);
    expect(await serialsOf(company, receipt)).toEqual([
      [0, "SN-1"],
      [2, "SN-3"]
    ]);

    await save(0, "SN-1B");
    const [renamed] = await boxesOf(company, receipt);
    expect(renamed).toEqual({ ...first, readableId: "SN-1B" });

    await save(0, "");
    expect(await serialsOf(company, receipt)).toEqual([[2, "SN-3"]]);
  });

  test("a serial already in another box is refused, and its box is emptied", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-1", "SN-2"]);

    const settled = await setReceiptLineSerial(ctx, {
      ...receipt,
      index: 1,
      serialNumber: "SN-1"
    });
    const error = settled.isErr() ? settled.error : null;

    expect(error?.category).toBe("conflict");
    expect(await serialsOf(company, receipt)).toEqual([[0, "SN-1"]]);
  });

  test("the serial of a unit already received is refused, and its box is emptied", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const earlier = await draftReceipt(company, 1, "earlier");
    await fillBoxes(ctx, earlier, ["SN-1"]);
    unwrap(await postReceipt(ctx, { receiptId: earlier.receiptId }));

    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-2"]);
    const settled = await setReceiptLineSerial(ctx, {
      ...receipt,
      index: 0,
      serialNumber: "SN-1"
    });
    const error = settled.isErr() ? settled.error : null;

    expect(error?.category).toBe("conflict");
    expect(await serialsOf(company, receipt)).toEqual([]);
    expect(await boxesOf(company, earlier)).toEqual([
      expect.objectContaining({ readableId: "SN-1", status: "Available" })
    ]);
  });
});

describe("posting a receipt of serial units", () => {
  test("a receipt with an empty box is refused and stays a draft", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-0", "SN-1"]);

    const settled = await postReceipt(ctx, { receiptId: receipt.receiptId });
    const error = settled.isErr() ? settled.error : null;

    expect(error?.category).toBe("rule");
    expect(await statusAndStock(company, receipt)).toEqual({
      status: "Draft",
      received: []
    });
    expect((await boxesOf(company, receipt)).map((box) => box.status)).toEqual([
      "On Hold",
      "On Hold"
    ]);
  });

  test("with every box filled, each unit is received and Available", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-0", "SN-1", "SN-2"]);

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

    expect(await statusAndStock(company, receipt)).toEqual({
      status: "Posted",
      received: [1, 1, 1]
    });
    expect(
      (await boxesOf(company, receipt)).map((box) => [
        box.readableId,
        box.status
      ])
    ).toEqual([
      ["SN-0", "Available"],
      ["SN-1", "Available"],
      ["SN-2", "Available"]
    ]);
  });

  test("a serial entered before the received quantity was lowered is not received", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-0", "SN-1", "SN-2"]);
    unwrap(
      await updateReceiptLines(ctx, {
        ids: [receipt.receiptLineId],
        field: "receivedQuantity",
        value: "2"
      })
    );

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

    const units = await company.db
      .selectFrom("trackedEntity")
      .select(["readableId", "status"])
      .where("itemId", "=", serialItemId(company))
      .orderBy("readableId")
      .execute();
    expect(units).toEqual([
      { readableId: "SN-0", status: "Available" },
      { readableId: "SN-1", status: "Available" }
    ]);
  });
});

/** What a receipt of serial units ended as: its status, its line's quantity
 *  and serials, and the units its ledger received. */
async function outcomeOf(company: Company, receipt: Receipt) {
  const header = await company.db
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", receipt.receiptId)
    .executeTakeFirstOrThrow();
  const line = await company.db
    .selectFrom("receiptLine")
    .select("receivedQuantity")
    .where("id", "=", receipt.receiptLineId)
    .executeTakeFirstOrThrow();
  const ledger = await company.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity"])
    .where("documentId", "=", receipt.receiptId)
    .where("companyId", "=", company.companyId)
    .execute();
  return {
    status: header.status,
    receivedQuantity: Number(line.receivedQuantity),
    boxes: await boxesOf(company, receipt),
    ledger
  };
}

const setQuantity = async (
  ctx: ServiceContext,
  { receiptLineId }: Receipt,
  value: number
) =>
  unwrap(
    await updateReceiptLines(ctx, {
      ids: [receiptLineId],
      field: "receivedQuantity",
      value: String(value)
    })
  );

const quantityReceivedOf = async (
  company: Company,
  { purchaseOrderId }: Receipt
) =>
  Number(
    (
      await company.db
        .selectFrom("purchaseOrderLine")
        .select("quantityReceived")
        .where("purchaseOrderId", "=", purchaseOrderId)
        .executeTakeFirstOrThrow()
    ).quantityReceived ?? 0
  );

/**
 * Runs `run` with a trigger on `table` whose rows matching `when` (SQL on
 * NEW) wait for the advisory lock `key`, then raise a duplicate when
 * `raise`. The trigger is dropped after, pass or fail.
 */
async function withTrigger<T>(
  db: Company["db"],
  name: string,
  trigger: { table: string; when: string; key: number; raise?: boolean },
  run: () => Promise<T>
): Promise<T> {
  const fn = `test_${name.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  await sql
    .raw(
      `CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(${trigger.key});
        ${trigger.raise ? "RAISE EXCEPTION 'duplicate serial' USING ERRCODE = 'unique_violation';" : ""}
        RETURN NEW;
      END $$;
      CREATE TRIGGER ${fn} BEFORE INSERT OR UPDATE ON "${trigger.table}"
        FOR EACH ROW WHEN (${trigger.when})
        EXECUTE FUNCTION public.${fn}();`
    )
    .execute(db);
  try {
    return await run();
  } finally {
    await sql
      .raw(
        `DROP TRIGGER IF EXISTS ${fn} ON "${trigger.table}";
        DROP FUNCTION IF EXISTS public.${fn}();`
      )
      .execute(db);
  }
}

/** A promise opened by hand: one side waits on `opened`, the other `open`s it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

const ORDER_LINE_CHANGED =
  "A purchase order line changed while this receipt was posting. Post the receipt again.";
const CLAIM_LOST =
  "The receipt changed while it was being posted. Check it and post again.";

describe("posting while the draft changes", () => {
  test("serials saved after the post read the draft are received or left on it, never dropped", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 10);
    await setQuantity(as.system(), receipt, 0);
    const serials = ["SN-0", "SN-1", "SN-2", "SN-3", "SN-4", "SN-5"];
    let edited = false;

    // Another session, on its own connection, enters six serials once the
    // post's checks have read the draft's quantity of zero.
    const editor = as.system({ pg: await connect() });
    const poster = as.system({
      pg: pausingAfterSelect(company.db, "receiptLine", async () => {
        await within(
          (async () => {
            await setQuantity(editor, receipt, 6);
            await fillBoxes(editor, receipt, serials);
          })(),
          15_000,
          "the edit"
        );
        edited = true;
      })
    });

    const posted = await postReceipt(poster, { receiptId: receipt.receiptId });
    expect(edited).toBe(true);
    const outcome = await outcomeOf(company, receipt);

    if (posted.isErr()) {
      // Refused: the draft keeps all six, and posting it again receives them.
      expect(outcome).toEqual({
        status: "Draft",
        receivedQuantity: 6,
        boxes: serials.map((readableId, index) =>
          expect.objectContaining({ readableId, index, status: "On Hold" })
        ),
        ledger: []
      });
      unwrap(await postReceipt(as.system(), { receiptId: receipt.receiptId }));
    }
    // Posted: six movements, one for each saved unit.
    const received = await outcomeOf(company, receipt);
    expect(received.status).toBe("Posted");
    expect(received.boxes.map((box) => [box.readableId, box.status])).toEqual(
      serials.map((serial) => [serial, "Available"])
    );
    expect(
      received.ledger
        .map((row) => [row.trackedEntityId, Number(row.quantity)])
        .sort()
    ).toEqual(received.boxes.map((box) => [box.id, 1]).sort());
  });

  test("a warning acknowledged for an earlier draft is asked again", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const receipt = await draftReceipt(company, 1, "1", company.partId);
    await setQuantity(ctx, receipt, 2);

    const warned = unwrap(
      await postReceipt(ctx, { receiptId: receipt.receiptId })
    );
    expect(warned).toEqual(
      expect.objectContaining({ acknowledgement: expect.any(String) })
    );
    const shown = (warned as { acknowledgement: string }).acknowledgement;

    // A confirmation without the value asks again.
    expect(
      unwrap(
        await postReceipt(ctx, {
          receiptId: receipt.receiptId,
          acknowledged: true
        })
      )
    ).toEqual(expect.objectContaining({ acknowledgement: shown }));

    // The receiver raises the draft to three after the warning for two.
    await setQuantity(ctx, receipt, 3);
    const again = unwrap(
      await postReceipt(ctx, {
        receiptId: receipt.receiptId,
        acknowledged: true,
        acknowledgement: shown
      })
    );
    expect(again).toEqual(
      expect.objectContaining({
        violations: [expect.objectContaining({ severity: "warn" })]
      })
    );
    const current = (again as { acknowledgement: string }).acknowledgement;
    expect(current).not.toBe(shown);
    expect(await quantityReceivedOf(company, receipt)).toBe(0);

    unwrap(
      await postReceipt(ctx, {
        receiptId: receipt.receiptId,
        acknowledged: true,
        acknowledgement: current
      })
    );
    expect(await quantityReceivedOf(company, receipt)).toBe(3);
  });

  test("a confirmation of a warning the draft no longer raises is refused", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const receipt = await draftReceipt(company, 1, "1", company.partId);
    await setQuantity(ctx, receipt, 2);
    const { acknowledgement } = unwrap(
      await postReceipt(ctx, { receiptId: receipt.receiptId })
    ) as { acknowledgement: string };

    // The receiver lowers the draft to one: there is nothing to warn of.
    await setQuantity(ctx, receipt, 1);
    const outcome = await postReceipt(ctx, {
      receiptId: receipt.receiptId,
      acknowledged: true,
      acknowledgement
    });

    expect(outcome).toBeRefused({ category: "conflict" });
    expect(await quantityReceivedOf(company, receipt)).toBe(0);
    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));
    expect(await quantityReceivedOf(company, receipt)).toBe(1);
  });

  for (const [ordered, reduced] of [
    [10, 5],
    [1, 0]
  ] as const) {
    test(`a receipt whose order line went from ${ordered} to ${reduced} ordered while it posted is refused`, async ({
      as,
      company,
      connect
    }) => {
      const receipt = await draftReceipt(company, ordered, "1", company.partId);
      await setQuantity(as.system(), receipt, Math.min(ordered, 6));
      const other = await connect();
      let reduced_ = false;

      // The order is cut after the posting has read its lines.
      const posted = await postReceipt(
        as.system({
          pg: pausingAfterSelect(
            company.db,
            "purchaseOrderLine",
            async () => {
              await within(
                other
                  .updateTable("purchaseOrderLine")
                  .set({ purchaseQuantity: reduced })
                  .where("purchaseOrderId", "=", receipt.purchaseOrderId)
                  .execute(),
                15_000,
                "the order edit"
              );
              reduced_ = true;
            },
            3
          )
        }),
        { receiptId: receipt.receiptId }
      );

      expect(reduced_).toBe(true);
      expect(posted).toBeRefused({
        message:
          "A purchase order line changed while this receipt was posting. Post the receipt again."
      });
      expect(await quantityReceivedOf(company, receipt)).toBe(0);
      expect(
        await company.db
          .selectFrom("itemLedger")
          .select("id")
          .where("documentId", "=", receipt.receiptId)
          .execute()
      ).toEqual([]);
    });
  }

  test("a receipt whose order line was cut to 0 and restored between the post's reads is refused", async ({
    as,
    company,
    connect
  }) => {
    const receipt = await draftReceipt(company, 10, "1", company.partId);
    await setQuantity(as.system(), receipt, 6);
    const other = await connect();
    const setOrdered = (quantity: number) =>
      within(
        other
          .updateTable("purchaseOrderLine")
          .set({ purchaseQuantity: quantity })
          .where("purchaseOrderId", "=", receipt.purchaseOrderId)
          .execute(),
        15_000,
        "the order edit"
      ).then(() => undefined);

    // The order is cut to 0 once the claim has read it, and set back to 10
    // once the posting has: the posting read 0, the checks and the lock 10.
    const posted = await postReceipt(
      as.system({
        pg: pausingAfterSelect(
          pausingAfterSelect(
            company.db,
            "purchaseOrderLine",
            () => setOrdered(0),
            2
          ),
          "purchaseOrderLine",
          () => setOrdered(10),
          3
        )
      }),
      { receiptId: receipt.receiptId }
    );

    expect(posted).toBeRefused({ message: ORDER_LINE_CHANGED });
    expect(await quantityReceivedOf(company, receipt)).toBe(0);
    expect(await outcomeOf(company, receipt)).toEqual({
      status: "Draft",
      receivedQuantity: 6,
      boxes: [],
      ledger: []
    });
  });

  test("a second post of a claimed receipt takes it over: the first refuses and the draft stays closed to edits", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 10);
    await setQuantity(as.system(), receipt, 2);
    await fillBoxes(as.system(), receipt, ["SN-0", "SN-1"]);
    // Each post, on a connection of its own (a paused read holds it), stops
    // once its posting, past its claim, has read the receipt: its lines,
    // serial units and then the dimensions.
    const pausedAfterRead = (db: Db, read: () => void, resume: Promise<void>) =>
      as.system({
        pg: pausingAfterSelect(db, "dimension", async () => {
          read();
          await resume;
        })
      });
    const [firstRead, resumeFirst, secondRead, resumeSecond] = [
      gate(),
      gate(),
      gate(),
      gate()
    ];
    const first = postReceipt(
      pausedAfterRead(company.db, firstRead.open, resumeFirst.opened),
      { receiptId: receipt.receiptId }
    );
    const secondDb = await connect();
    const second = (async () => {
      await within(firstRead.opened, 15_000, "the first post's read");
      return postReceipt(
        pausedAfterRead(secondDb, secondRead.open, resumeSecond.opened),
        { receiptId: receipt.receiptId }
      );
    })();

    let edit: Awaited<ReturnType<typeof updateReceiptLines>>;
    try {
      await within(secondRead.opened, 15_000, "the second post's read");
      resumeFirst.open();
      const refused = await within(first, 15_000, "the first post");
      expect(refused).toBeRefused({ message: CLAIM_LOST });

      // The first post's failure leaves the receipt with the second.
      edit = await updateReceiptLines(as.system({ pg: await connect() }), {
        ids: [receipt.receiptLineId],
        field: "receivedQuantity",
        value: "6"
      });
    } finally {
      resumeFirst.open();
      resumeSecond.open();
    }

    unwrap(await within(second, 15_000, "the second post"));
    expect(edit).toBeRefused({
      category: "rule",
      message: "A posted receipt can no longer be changed"
    });
    const posted = await outcomeOf(company, receipt);
    expect(posted.status).toBe("Posted");
    expect(posted.receivedQuantity).toBe(2);
    expect(posted.boxes.map((box) => [box.readableId, box.status])).toEqual([
      ["SN-0", "Available"],
      ["SN-1", "Available"]
    ]);
    expect(
      posted.ledger
        .map((row) => [row.trackedEntityId, Number(row.quantity)])
        .sort()
    ).toEqual(posted.boxes.map((box) => [box.id, 1]).sort());
    expect(await quantityReceivedOf(company, receipt)).toBe(2);
  });

  test("a post whose claim a failed post took and released refuses once the draft is edited, which keeps the edit", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 10);
    await setQuantity(as.system(), receipt, 2);
    await fillBoxes(as.system(), receipt, ["SN-0", "SN-1"]);
    const serials = ["SN-0", "SN-1", "SN-2", "SN-3", "SN-4", "SN-5"];
    const other = await connect();
    const setOrdered = (quantity: number) =>
      within(
        other
          .updateTable("purchaseOrderLine")
          .set({ purchaseQuantity: quantity })
          .where("purchaseOrderId", "=", receipt.purchaseOrderId)
          .execute(),
        15_000,
        "the order edit"
      ).then(() => undefined);

    // The first post stops once its posting, past its claim, has read the
    // receipt: its lines, serial units and then the dimensions.
    const [staleRead, resumeStale] = [gate(), gate()];
    const stale = postReceipt(
      as.system({
        pg: pausingAfterSelect(company.db, "dimension", async () => {
          staleRead.open();
          await resumeStale.opened;
        })
      }),
      { receiptId: receipt.receiptId }
    );
    try {
      await within(staleRead.opened, 15_000, "the first post's read");

      // A second post claims the receipt and fails: the order changes under
      // it. It returns the receipt to Draft; the order is set back.
      const failed = await within(
        postReceipt(
          as.system({
            pg: pausingAfterSelect(
              await connect(),
              "purchaseOrderLine",
              () => setOrdered(9),
              3
            )
          }),
          { receiptId: receipt.receiptId }
        ),
        15_000,
        "the second post"
      );
      expect(failed).toBeRefused({ message: ORDER_LINE_CHANGED });
      await setOrdered(10);

      // The receiver enters six serials on the reopened draft.
      const editor = as.system({ pg: other });
      await setQuantity(editor, receipt, 6);
      await fillBoxes(editor, receipt, serials);
    } finally {
      resumeStale.open();
    }

    const refused = await within(stale, 15_000, "the first post");
    expect(refused).toBeRefused({ message: CLAIM_LOST });
    expect(await outcomeOf(company, receipt)).toEqual({
      status: "Draft",
      receivedQuantity: 6,
      boxes: serials.map((readableId, index) =>
        expect.objectContaining({ readableId, index, status: "On Hold" })
      ),
      ledger: []
    });
    expect(await quantityReceivedOf(company, receipt)).toBe(0);

    unwrap(await postReceipt(as.system(), { receiptId: receipt.receiptId }));
    expect(await quantityReceivedOf(company, receipt)).toBe(6);
  });

  test("a post refused after its claim keeps the serials past the quantity, and the next post releases them", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 1);
    for (const [index, serialNumber] of [
      [0, "SN-0"],
      [1, "SN-EXTRA"]
    ] as const) {
      unwrap(
        await setReceiptLineSerial(as.system(), {
          ...receipt,
          index,
          serialNumber
        })
      );
    }
    const other = await connect();

    // The order changes once the claim has read it, so the post refuses.
    const refused = await postReceipt(
      as.system({
        pg: pausingAfterSelect(
          company.db,
          "purchaseOrderLine",
          () =>
            within(
              other
                .updateTable("purchaseOrderLine")
                .set({ purchaseQuantity: 2 })
                .where("purchaseOrderId", "=", receipt.purchaseOrderId)
                .execute(),
              15_000,
              "the order edit"
            ).then(() => undefined),
          2
        )
      }),
      { receiptId: receipt.receiptId }
    );

    expect(refused).toBeRefused({
      message:
        "A purchase order line changed while this receipt was posting. Post the receipt again."
    });
    expect((await outcomeOf(company, receipt)).status).toBe("Draft");
    expect(await serialsOf(company, receipt)).toEqual([
      [0, "SN-0"],
      [1, "SN-EXTRA"]
    ]);

    unwrap(await postReceipt(as.system(), { receiptId: receipt.receiptId }));
    const posted = await outcomeOf(company, receipt);
    expect(posted.boxes.map((box) => [box.readableId, box.status])).toEqual([
      ["SN-0", "Available"]
    ]);
    expect(posted.ledger.map((row) => row.trackedEntityId)).toEqual([
      posted.boxes[0]!.id
    ]);
  });

  test("a receipt whose order another receipt filled after its checks is refused", async ({
    as,
    company,
    connect
  }) => {
    const receiptA = await draftReceipt(company, 1, "1", company.partId);
    // A second draft on the same order: the create reuses a Draft, so A is
    // out of the way while B is made.
    await company.db
      .updateTable("receipt")
      .set({ status: "Pending" })
      .where("id", "=", receiptA.receiptId)
      .execute();
    const created = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "receiptFromPurchaseOrder",
        purchaseOrderId: receiptA.purchaseOrderId,
        locationId: company.locationId
      })
    );
    await company.db
      .updateTable("receipt")
      .set({ status: "Draft" })
      .where("id", "=", receiptA.receiptId)
      .execute();
    expect(created.id).not.toBe(receiptA.receiptId);
    const other = as.system({ pg: await connect() });

    // B posts its unit after A's claim has read the order's balance.
    let filled = false;
    const posted = await postReceipt(
      as.system({
        pg: pausingAfterSelect(
          company.db,
          "purchaseOrderLine",
          async () => {
            unwrap(
              await within(
                postReceipt(other, { receiptId: created.id }),
                15_000,
                "the other receipt's post"
              )
            );
            filled = true;
          },
          2
        )
      }),
      { receiptId: receiptA.receiptId }
    );

    expect(filled).toBe(true);
    expect(posted).toBeRefused({
      message:
        "A purchase order line changed while this receipt was posting. Post the receipt again."
    });
    expect(await quantityReceivedOf(company, receiptA)).toBe(1);
    const header = await company.db
      .selectFrom("receipt")
      .select("status")
      .where("id", "=", receiptA.receiptId)
      .executeTakeFirstOrThrow();
    expect(header.status).toBe("Draft");
  });

  test("a receipt missing a serial is refused without dropping a serial staged past its quantity", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 2);
    for (const [index, serialNumber] of [
      [0, "SN-0"],
      [2, "SN-2"]
    ] as const) {
      unwrap(
        await setReceiptLineSerial(ctx, { ...receipt, index, serialNumber })
      );
    }

    const outcome = await postReceipt(ctx, { receiptId: receipt.receiptId });

    expect(outcome).toBeRefused({ category: "rule" });
    expect(await serialsOf(company, receipt)).toEqual([
      [0, "SN-0"],
      [2, "SN-2"]
    ]);
  });

  test("a receipt of more lines than one API read returns posts", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const receipt = await draftReceipt(company, 1, "1", company.partId);
    const { id: _id, ...line } = await company.db
      .selectFrom("receiptLine")
      .selectAll()
      .where("id", "=", receipt.receiptLineId)
      .executeTakeFirstOrThrow();
    await seedBatch(company, (trx) =>
      trx
        .insertInto("receiptLine")
        .values(
          Array.from({ length: 1000 }, () => ({
            ...line,
            receivedQuantity: 0
          })) as never
        )
        .execute()
    );

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

    expect(await quantityReceivedOf(company, receipt)).toBe(1);
  });

  test("a line of a receipt a post has claimed is not deleted", async ({
    as,
    company
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await company.db
      .updateTable("receipt")
      .set({ status: "Pending" })
      .where("id", "=", receipt.receiptId)
      .execute();

    const outcome = await deleteReceiptLine(as.system(), {
      receiptLineId: receipt.receiptLineId
    });

    expect(outcome).toBeRefused({ category: "rule" });
    expect(
      await company.db
        .selectFrom("receiptLine")
        .select("id")
        .where("id", "=", receipt.receiptLineId)
        .execute()
    ).toHaveLength(1);
  });

  test("a delete that waited for another delete of the line reports it not found", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    const [first, second, monitor] = [
      await connect(),
      await connect(),
      await connect()
    ];
    const [firstPid, secondPid] = await Promise.all(
      [first, second].map(backendPid)
    );

    let deleting: ReturnType<typeof deleteReceiptLine> | undefined;
    await first.transaction().execute(async (trx) => {
      await trx
        .selectFrom("receipt")
        .select("id")
        .where("id", "=", receipt.receiptId)
        .forShare()
        .execute();
      await trx
        .deleteFrom("receiptLine")
        .where("id", "=", receipt.receiptLineId)
        .execute();
      deleting = deleteReceiptLine(as.system({ pg: second }), {
        receiptLineId: receipt.receiptLineId
      });
      await waitUntilBlocked(monitor, firstPid, secondPid);
    });

    expect(await deleting!).toBeRefused({ category: "notFound" });
  });
});

describe("a draft write in flight", () => {
  test("a failed save empties its box before a save waiting on it changes the unit's date", async ({
    as,
    company,
    connect,
    db
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(as.system(), receipt, ["SN-OLD"]);
    const failing = `${company.prefix}-FAILS`;
    const key = 442_001;
    const [barrier, monitor, first, second] = [
      await connect(),
      await connect(),
      await connect(),
      await connect()
    ];
    const [barrierPid, firstPid, secondPid] = await Promise.all(
      [barrier, first, second].map(backendPid)
    );

    // The save of `failing` waits on the advisory lock inside its write, then
    // fails as a duplicate would. A second save of the box's own serial, with
    // a new expiry date, waits behind it.
    await withTrigger(
      db,
      `fail_${company.prefix}`,
      {
        table: "trackedEntity",
        when: `NEW."readableId" = '${failing}'`,
        key,
        raise: true
      },
      async () => {
        await sql`SELECT pg_advisory_lock(${key})`.execute(barrier);
        const failed = setReceiptLineSerial(as.system({ pg: first }), {
          ...receipt,
          index: 0,
          serialNumber: failing
        });
        await waitUntilBlocked(monitor, barrierPid, firstPid);
        const won = setReceiptLineSerial(as.system({ pg: second }), {
          ...receipt,
          index: 0,
          serialNumber: "SN-OLD",
          expiryDate: "2027-01-31"
        });
        await waitUntilBlocked(monitor, firstPid, secondPid);
        await sql`SELECT pg_advisory_unlock(${key})`.execute(barrier);

        expect(await failed).toBeRefused({ category: "conflict" });
        unwrap(await won);
      }
    );

    const units = await company.db
      .selectFrom("trackedEntity")
      .select([
        "readableId",
        sql<string>`"expirationDate"::text`.as("expirationDate"),
        sql<number>`(attributes ->> 'Receipt Line Index')::int`.as("index")
      ])
      .where(
        sql<boolean>`attributes ->> 'Receipt Line' = ${receipt.receiptLineId}`
      )
      .execute();
    expect(units).toEqual([
      { readableId: "SN-OLD", expirationDate: "2027-01-31", index: 0 }
    ]);
  });

  test("a split waits for a quantity edit in flight and splits the edited quantity", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 10);
    const [editor, monitor, splitter] = [
      await connect(),
      await connect(),
      await connect()
    ];
    const [editorPid, splitterPid] = await Promise.all(
      [editor, splitter].map(backendPid)
    );

    // The edit holds the receipt and its line as `updateReceiptLines` does,
    // and raises the line from 10 to 8 + 4 = 12 before it commits.
    let split: ReturnType<typeof splitReceiptLine> | undefined;
    await editor.transaction().execute(async (trx) => {
      await trx
        .selectFrom("receipt")
        .select("id")
        .where("id", "=", receipt.receiptId)
        .forShare()
        .execute();
      await trx
        .updateTable("receiptLine")
        .set({ receivedQuantity: 12 })
        .where("id", "=", receipt.receiptLineId)
        .execute();
      split = splitReceiptLine(as.system({ pg: splitter }), {
        ...receipt,
        locationId: company.locationId,
        quantity: 4
      });
      await waitUntilBlocked(monitor, editorPid, splitterPid);
    });
    unwrap(await split!);

    expect(await quantitiesOf(company, receipt)).toEqual([4, 8]);
  });

  test("a split waits for a serial save in flight and takes that serial off the line too", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(as.system(), receipt, ["SN-0"]);
    const [saver, monitor, splitter] = [
      await connect(),
      await connect(),
      await connect()
    ];
    const [saverPid, splitterPid] = await Promise.all(
      [saver, splitter].map(backendPid)
    );

    // The save holds the receipt and its line as `saveReceiptSerialBox` does
    // and writes box 1 before it commits.
    let split: ReturnType<typeof splitReceiptLine> | undefined;
    await saver.transaction().execute(async (trx) => {
      await trx
        .selectFrom("receipt")
        .select("id")
        .where("id", "=", receipt.receiptId)
        .forShare()
        .execute();
      await trx
        .selectFrom("receiptLine")
        .select("id")
        .where("id", "=", receipt.receiptLineId)
        .forUpdate()
        .execute();
      await sql`SELECT update_receipt_line_serial_tracking(
        p_receipt_line_id => ${receipt.receiptLineId},
        p_receipt_id => ${receipt.receiptId},
        p_serial_number => ${"SN-1"},
        p_index => ${1}::int,
        p_tracked_entity_id => ${null}::text,
        p_expiry_date => ${null}::text
      )`.execute(trx);
      split = splitReceiptLine(as.system({ pg: splitter }), {
        ...receipt,
        locationId: company.locationId,
        quantity: 1
      });
      await waitUntilBlocked(monitor, saverPid, splitterPid);
    });
    unwrap(await split!);

    // A split takes every serial off the line it splits, the one saved
    // while it waited included.
    expect(await serialsOf(company, receipt)).toEqual([]);
  });

  /** Runs a split of `quantity` that waits, holding the receipt and its
   *  line, until `during` has started a write that waits on it. */
  async function splitFirst(
    { as, company, connect, db }: SplitFixtures,
    receipt: Receipt,
    quantity: number,
    during: (ctx: ServiceContext) => Promise<unknown>
  ) {
    const key = 442_002;
    const [barrier, monitor, splitter, writer] = [
      await connect(),
      await connect(),
      await connect(),
      await connect()
    ];
    const [barrierPid, splitterPid, writerPid] = await Promise.all(
      [barrier, splitter, writer].map(backendPid)
    );
    // The split's insert of the new line waits on the advisory lock.
    return withTrigger(
      db,
      `split_${company.prefix}`,
      {
        table: "receiptLine",
        when: `NEW."receiptId" = '${receipt.receiptId}' AND NEW.id <> '${receipt.receiptLineId}'`,
        key
      },
      async () => {
        await sql`SELECT pg_advisory_lock(${key})`.execute(barrier);
        const split = splitReceiptLine(as.system({ pg: splitter }), {
          ...receipt,
          locationId: company.locationId,
          quantity
        });
        await waitUntilBlocked(monitor, barrierPid, splitterPid);
        const written = during(as.system({ pg: writer }));
        await waitUntilBlocked(monitor, splitterPid, writerPid);
        await sql`SELECT pg_advisory_unlock(${key})`.execute(barrier);
        unwrap(await split);
        return written;
      }
    );
  }

  test("a quantity edit that waited for a split sets the split line's quantity after it", async ({
    as,
    company,
    connect,
    db
  }) => {
    const fixtures = { as, company, connect, db };
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 10);

    const edited = await splitFirst(fixtures, receipt, 4, (ctx) =>
      setQuantity(ctx, receipt, 7)
    );

    expect(edited).toEqual({ ids: [receipt.receiptLineId] });
    // The split line keeps its four; the original takes the edit's seven.
    expect(await quantitiesOf(company, receipt)).toEqual([4, 7]);
  });

  test("a serial save that waited for a split lands in its box, which the post then refuses to drop", async ({
    as,
    company,
    connect,
    db
  }) => {
    const fixtures = { as, company, connect, db };
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(as.system(), receipt, ["SN-0"]);

    // Box 2 is past the line's quantity once the split takes two of three.
    const saved = await splitFirst(fixtures, receipt, 2, (ctx) =>
      setReceiptLineSerial(ctx, { ...receipt, index: 2, serialNumber: "SN-2" })
    );

    unwrap(saved as Awaited<ReturnType<typeof setReceiptLineSerial>>);
    expect(await quantitiesOf(company, receipt)).toEqual([1, 2]);
    const [unit] = await boxesOf(company, receipt);
    expect(await serialsOf(company, receipt)).toEqual([[2, "SN-2"]]);

    // Box 0 is empty: the post refuses and keeps the staged unit.
    const outcome = await postReceipt(as.system(), {
      receiptId: receipt.receiptId
    });
    expect(outcome).toBeRefused({ category: "rule" });
    expect(await boxesOf(company, receipt)).toEqual([unit]);
  });
});

type SplitFixtures = {
  as: { system(handles?: { pg?: Db }): ServiceContext };
  company: Company;
  connect: () => Promise<Db>;
  db: Db;
};

/** The receipt's line quantities, smallest first. */
async function quantitiesOf(company: Company, { receiptId }: Receipt) {
  const lines = await company.db
    .selectFrom("receiptLine")
    .select("receivedQuantity")
    .where("receiptId", "=", receiptId)
    .execute();
  return lines
    .map((line) => Number(line.receivedQuantity))
    .sort((a, b) => a - b);
}

/** Each filled box's serial and expiration date, in order. */
const datesOf = async (company: Company, { receiptLineId }: Receipt) =>
  (
    await company.db
      .selectFrom("trackedEntity")
      .select([
        "readableId",
        "expirationDate",
        sql<number>`(attributes ->> 'Receipt Line Index')::int`.as("index")
      ])
      .where("companyId", "=", company.companyId)
      .where(sql<boolean>`attributes ->> 'Receipt Line' = ${receiptLineId}`)
      .orderBy("index")
      .execute()
  ).map((box) => [box.index, box.readableId, box.expirationDate]);

describe("a serial's own expiration date", () => {
  test("a date set on one unit leaves the other units' dates", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 2);
    const save = async (index: number, serialNumber: string, date: string) =>
      unwrap(
        await setReceiptLineSerial(ctx, {
          ...receipt,
          index,
          serialNumber,
          expiryDate: date,
          expiryDateScope: "unit"
        })
      );

    await save(0, "SN-1", "2027-01-01");
    await save(1, "SN-2", "2027-02-01");
    await save(0, "SN-1", "2027-03-01");

    expect(await datesOf(company, receipt)).toEqual([
      [0, "SN-1", "2027-03-01"],
      [1, "SN-2", "2027-02-01"]
    ]);
  });

  test("a line-wide date from an older screen is refused while the line's units differ", async ({
    as,
    company
  }) => {
    // An older editor sends one date for the whole line with every blur:
    // over units dated apart, it would overwrite the date set on this one.
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, 2);
    for (const [index, date] of ["2027-01-01", "2027-02-01"].entries()) {
      unwrap(
        await setReceiptLineSerial(ctx, {
          ...receipt,
          index,
          serialNumber: `SN-${index + 1}`,
          expiryDate: date,
          expiryDateScope: "unit"
        })
      );
    }

    const outcome = await setReceiptLineSerial(ctx, {
      ...receipt,
      index: 1,
      serialNumber: "SN-2B",
      expiryDate: "2027-01-01"
    });

    expect(outcome).toBeRefused({ category: "conflict" });
    expect(await datesOf(company, receipt)).toEqual([
      [0, "SN-1", "2027-01-01"],
      [1, "SN-2", "2027-02-01"]
    ]);
  });

  test("a save with no date keeps the unit's date, even where shelf life would set another", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    await seed(company, (trx) =>
      trx
        .insertInto("itemShelfLife")
        .values({
          itemId: serialItemId(company),
          mode: "Fixed Duration",
          days: 30,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    const receipt = await draftReceipt(company, 1);
    unwrap(
      await setReceiptLineSerial(ctx, {
        ...receipt,
        index: 0,
        serialNumber: "SN-1",
        expiryDate: "2030-06-30",
        expiryDateScope: "unit"
      })
    );

    unwrap(
      await setReceiptLineSerial(ctx, {
        ...receipt,
        index: 0,
        serialNumber: "SN-1B"
      })
    );

    expect(await datesOf(company, receipt)).toEqual([
      [0, "SN-1B", "2030-06-30"]
    ]);
  });
});

describe("a receipt line's serial properties", () => {
  /** A batch property of the serial part, and a Draft receipt of 2 whose
   *  boxes hold SN-1 and SN-2. */
  async function serialLine(company: Company, ctx: ServiceContext) {
    await createSerialPart(company);
    const { id: propertyId } = await company.db
      .insertInto("batchProperty")
      .values({
        itemId: serialItemId(company),
        label: "Color",
        dataType: "text",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const receipt = await draftReceipt(company, 2);
    await fillBoxes(ctx, receipt, ["SN-1", "SN-2"]);
    return { propertyId, receipt };
  }

  /** Each serial of the line and its value of the property, by serial. */
  const propertyOf = async (
    company: Company,
    { receiptLineId }: Receipt,
    propertyId: string
  ) =>
    (
      await company.db
        .selectFrom("trackedEntity")
        .select([
          "readableId",
          sql<string | null>`attributes ->> ${propertyId}`.as("value")
        ])
        .where("companyId", "=", company.companyId)
        .where(sql<boolean>`attributes ->> 'Receipt Line' = ${receiptLineId}`)
        .orderBy("readableId")
        .execute()
    ).map((unit) => [unit.readableId, unit.value]);

  test("are saved on every serial of the line", async ({ as, company }) => {
    const ctx = as.system();
    const { propertyId, receipt } = await serialLine(company, ctx);

    const result = await setReceiptLineSerialProperties(ctx, {
      ...receipt,
      properties: { [propertyId]: "Blue" }
    });

    expect(result).toBeOk({ receiptLineId: receipt.receiptLineId });
    expect(await propertyOf(company, receipt, propertyId)).toEqual([
      ["SN-1", "Blue"],
      ["SN-2", "Blue"]
    ]);
  });

  test("a save the database refuses is refused and sets none of them", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { propertyId, receipt } = await serialLine(company, ctx);

    const result = await withRefusedWrites(
      company.db,
      "trackedEntity",
      sql`"attributes" ->> ${sql.lit(propertyId)} IS NOT NULL`,
      () =>
        setReceiptLineSerialProperties(ctx, {
          ...receipt,
          properties: { [propertyId]: "Blue" }
        })
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to update tracking"
    });
    expect(await propertyOf(company, receipt, propertyId)).toEqual([
      ["SN-1", null],
      ["SN-2", null]
    ]);
  });
});
