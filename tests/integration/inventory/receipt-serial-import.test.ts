// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A receiver imports a supplier's serial file onto a Draft purchase order
// receipt: Preview writes nothing, Apply stages the reviewed serials and
// quantities on the draft at once, and posting stays the inventory event.
// Storage is stubbed (CI runs none): uploads live in a map keyed by bucket and
// path, so a file is found only in its own company's bucket. All data is
// synthetic.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  recordedLogs,
  recordLogs
} from "@packages/logger/src/log-test-fixture";
import { clientPausingAfter } from "@tests/helpers/callers";
import { type Company, seed, USER, unwrap } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, vi } from "vitest";
import {
  applyReceiptSerialImport,
  postReceipt,
  previewReceiptSerialImport,
  setReceiptLineSerial,
  splitReceiptLine,
  updateReceiptLines,
  voidReceipt
} from "~/modules/inventory/inventory.server";
import { invokeCreate } from "~/modules/shared/shared.service";

const uploads = new Map<string, string>();

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    const prefix = "/storage/v1/object/";
    if (!pathname.startsWith(prefix)) return network(input, init);
    const body = uploads.get(decodeURIComponent(pathname.slice(prefix.length)));
    return body === undefined
      ? Response.json(
          {
            statusCode: "404",
            error: "not_found",
            message: "Object not found"
          },
          { status: 400 }
        )
      : new Response(body);
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** Stores `text` as the company's upload and returns its path. */
function upload(company: Company, text: string, path?: string) {
  const filePath =
    path ??
    `${company.companyId}/imports/${crypto.randomUUID().replaceAll("-", "")}.csv`;
  uploads.set(`${company.companyId}/${filePath}`, text);
  return filePath;
}

const MAPPING = { partNumber: "Part", serialNumber: "Serial" };

const partOf = (company: Company) => `00${company.prefix}`;

/** A supplier file of `serials` for the company's serial part. */
const fileOf = (company: Company, serials: string[]) =>
  ["Part,Serial", ...serials.map((s) => `${partOf(company)},${s}`)].join("\n");

const serialsFrom = (company: Company, from: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `0${company.prefix}-${String(from + i).padStart(4, "0")}`
  );

async function createSerialPart(company: Company) {
  await seed(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: `${company.prefix}-serial`,
        readableId: partOf(company),
        name: "Sensor",
        type: "Part",
        itemTrackingType: "Serial",
        replenishmentSystem: "Buy",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return `${company.prefix}-serial`;
}

type OrderLine = {
  quantity: number;
  price?: number;
  conversionFactor?: number;
};

/** A Draft receipt of a new order of the serial part, one receipt line per
 *  order line, each at its outstanding quantity. */
async function draftReceipt(
  company: Company,
  key: string,
  orderLines: OrderLine[] = [{ quantity: 10, price: 9 }]
) {
  const itemId = `${company.prefix}-serial`;
  const purchaseOrderId = `${company.prefix}-po-${key}`;
  await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: `PO-${company.prefix}-${key}`,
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
    for (const [i, line] of orderLines.entries()) {
      await trx
        .insertInto("purchaseOrderLine")
        .values({
          purchaseOrderId,
          purchaseOrderLineType: "Part",
          itemId,
          purchaseQuantity: line.quantity,
          supplierUnitPrice: line.price ?? 9,
          exchangeRate: 1,
          conversionFactor: line.conversionFactor ?? 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId: company.locationId,
          sortOrder: i + 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  const lines = await company.db
    .selectFrom("receiptLine as rl")
    .innerJoin("purchaseOrderLine as pol", "pol.id", "rl.lineId")
    .select(["rl.id", "rl.lineId"])
    .where("rl.receiptId", "=", receipt.id)
    .orderBy("pol.sortOrder")
    .execute();
  return {
    receiptId: receipt.id,
    purchaseOrderId,
    lineIds: lines.map((line) => line.id),
    orderLineIds: lines.map((line) => line.lineId!)
  };
}

type Receipt = Awaited<ReturnType<typeof draftReceipt>>;

/** Splits `quantity` off the receipt's first line into a line that sorts
 *  after it (a split copies its original's creation time) and returns the
 *  new line's id. */
async function splitOff(
  ctx: ServiceContext,
  company: Company,
  receipt: Receipt,
  quantity: number
) {
  unwrap(
    await splitReceiptLine(ctx, {
      receiptId: receipt.receiptId,
      receiptLineId: receipt.lineIds[0]!,
      locationId: company.locationId,
      quantity
    })
  );
  const split = await company.db
    .selectFrom("receiptLine")
    .select("id")
    .where("receiptId", "=", receipt.receiptId)
    .where("id", "<>", receipt.lineIds[0]!)
    .executeTakeFirstOrThrow();
  await seed(company, (trx) =>
    trx
      .updateTable("receiptLine")
      .set({ createdAt: sql`"createdAt" + interval '1 second'` })
      .where("id", "=", split.id)
      .execute()
  );
  return split.id;
}

async function setQuantity(ctx: ServiceContext, lineId: string, value: number) {
  unwrap(
    await updateReceiptLines(ctx, {
      ids: [lineId],
      field: "receivedQuantity",
      value: String(value)
    })
  );
}

/** Everything an import or a refusal could change for a receipt. */
async function stateOf(company: Company, { receiptId, orderLineIds }: Receipt) {
  const [receipt, lines, units, ledger, orderLines] = await Promise.all([
    company.db
      .selectFrom("receipt")
      .select("status")
      .where("id", "=", receiptId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("receiptLine")
      .select(["id", "receivedQuantity"])
      .where("receiptId", "=", receiptId)
      .orderBy("id")
      .execute(),
    company.db
      .selectFrom("trackedEntity")
      .select([
        "id",
        "readableId",
        "status",
        "quantity",
        sql<string | null>`"expirationDate"::text`.as("expirationDate"),
        "attributes"
      ])
      .where("companyId", "=", company.companyId)
      .where(sql<string>`attributes->>'Receipt'`, "=", receiptId)
      .orderBy(sql`(attributes->>'Receipt Line Index')::int`)
      .execute(),
    company.db
      .selectFrom("itemLedger")
      .select(["trackedEntityId", "quantity", "documentType"])
      .where("documentId", "=", receiptId)
      .execute(),
    company.db
      .selectFrom("purchaseOrderLine")
      .select(["id", "quantityReceived"])
      .where("id", "in", orderLineIds)
      .orderBy("id")
      .execute()
  ]);
  return { status: receipt.status, lines, units, ledger, orderLines };
}

async function preview(
  ctx: ServiceContext,
  receipt: Receipt,
  filePath: string,
  mapping: Record<string, string> = MAPPING
) {
  return previewReceiptSerialImport(ctx, {
    receiptId: receipt.receiptId,
    filePath,
    mapping: mapping as typeof MAPPING
  });
}

/** Previews `filePath` and returns what Apply needs, failing unless ready. */
async function reviewed(
  ctx: ServiceContext,
  receipt: Receipt,
  filePath: string
) {
  const result = unwrap(await preview(ctx, receipt, filePath));
  if (result.status !== "ready") {
    throw new Error(`Not ready: ${JSON.stringify(result.issues)}`);
  }
  return {
    receiptId: receipt.receiptId,
    filePath,
    mapping: MAPPING,
    confirmation: result.confirmation,
    preview: result
  };
}

describe("a supplier file of six serials for ten ordered at $9", () => {
  test("previewing writes nothing; Apply stages six units and quantity six; Post receives them at $54 and leaves four open", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const itemId = await createSerialPart(company);
    const receipt = await draftReceipt(company, "six");
    await setQuantity(ctx, receipt.lineIds[0]!, 0);
    const serials = serialsFrom(company, 1, 6);
    const filePath = upload(company, fileOf(company, serials));
    const before = await stateOf(company, receipt);

    // Preview, then cancel: nothing changes.
    const review = await reviewed(ctx, receipt, filePath);
    expect(review.preview.lines).toEqual([
      expect.objectContaining({
        openQuantity: 10,
        currentQuantity: 0,
        proposedQuantity: 6,
        remainingOpen: 4
      })
    ]);
    expect(await stateOf(company, receipt)).toEqual(before);

    const applied = unwrap(await applyReceiptSerialImport(ctx, review));
    expect(applied).toEqual({
      status: "applied",
      receiptId: receipt.receiptId,
      staged: 6,
      lines: [{ receiptLineId: receipt.lineIds[0], receivedQuantity: 6 }]
    });
    const staged = await stateOf(company, receipt);
    expect(staged.status).toBe("Draft");
    expect(staged.lines).toEqual([
      { id: receipt.lineIds[0], receivedQuantity: 6 }
    ]);
    expect(
      staged.units.map((unit) => [
        unit.readableId,
        unit.status,
        Number(unit.quantity)
      ])
    ).toEqual(serials.map((serial) => [serial, "On Hold", 1]));
    expect(new Set(staged.units.map((unit) => unit.id)).size).toBe(6);
    // Staging is not receiving: no movement, nothing received on the order.
    expect(staged.ledger).toEqual([]);
    expect(
      staged.orderLines.map((line) => Number(line.quantityReceived ?? 0))
    ).toEqual([0]);

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));
    const posted = await stateOf(company, receipt);
    expect(posted.status).toBe("Posted");
    expect(
      posted.ledger
        .map((row) => [
          row.documentType,
          Number(row.quantity),
          row.trackedEntityId
        ])
        .sort()
    ).toEqual(
      staged.units.map((unit) => ["Purchase Receipt", 1, unit.id]).sort()
    );
    expect(
      posted.orderLines.map((line) => Number(line.quantityReceived))
    ).toEqual([6]);
    const cost = await company.db
      .selectFrom("costLedger")
      .select(sql<number>`sum(cost)`.as("total"))
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", itemId)
      .executeTakeFirstOrThrow();
    expect(Number(cost.total)).toBe(54);
    // Each unit leads back through its receipt line to the order line.
    const traced = await company.db
      .selectFrom("trackedEntity as te")
      .innerJoin("receiptLine as rl", (join) =>
        join.on(sql`rl.id = te.attributes->>'Receipt Line'`)
      )
      .select(["te.id", "rl.lineId"])
      .where(
        "te.id",
        "in",
        staged.units.map((unit) => unit.id)
      )
      .execute();
    expect(traced.map((row) => row.lineId)).toEqual(
      Array(6).fill(receipt.orderLineIds[0])
    );
  });

  test("an imported unit is stored as a serial entered by hand is", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const byFile = await draftReceipt(company, "file", [{ quantity: 1 }]);
    const byHand = await draftReceipt(company, "hand", [{ quantity: 1 }]);
    unwrap(
      await applyReceiptSerialImport(
        ctx,
        await reviewed(ctx, byFile, upload(company, fileOf(company, ["SN-F"])))
      )
    );
    unwrap(
      await setReceiptLineSerial(ctx, {
        receiptId: byHand.receiptId,
        receiptLineId: byHand.lineIds[0]!,
        index: 0,
        serialNumber: "SN-H"
      })
    );
    const unitOf = async (receipt: Receipt) => {
      const unit = await company.db
        .selectFrom("trackedEntity")
        .selectAll()
        .where(sql<string>`attributes->>'Receipt'`, "=", receipt.receiptId)
        .executeTakeFirstOrThrow();
      const attributes = unit.attributes as Record<string, unknown>;
      return {
        quantity: Number(unit.quantity),
        status: unit.status,
        sourceDocument: unit.sourceDocument,
        sourceDocumentId: unit.sourceDocumentId,
        sourceDocumentReadableId: unit.sourceDocumentReadableId,
        itemId: unit.itemId,
        expirationDate: unit.expirationDate,
        attributeKeys: Object.keys(attributes).sort(),
        index: attributes["Receipt Line Index"],
        supplier: attributes.Supplier
      };
    };
    expect(await unitOf(byFile)).toEqual(await unitOf(byHand));
  });
});

describe("what a confirmation applies", () => {
  test("a lost response retried twice changes nothing; after a quantity edit the old confirmation is stale", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "replay");
    await setQuantity(ctx, receipt.lineIds[0]!, 0);
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, serialsFrom(company, 1, 6)))
    );
    expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
      "applied"
    );
    const once = await stateOf(company, receipt);

    for (let retry = 0; retry < 2; retry++) {
      expect(unwrap(await applyReceiptSerialImport(ctx, review))).toEqual({
        status: "unchanged",
        receiptId: receipt.receiptId,
        lines: [{ receiptLineId: receipt.lineIds[0], receivedQuantity: 6 }]
      });
      expect(await stateOf(company, receipt)).toEqual(once);
    }

    await setQuantity(ctx, receipt.lineIds[0]!, 7);
    const edited = await stateOf(company, receipt);
    const stale = unwrap(await applyReceiptSerialImport(ctx, review));
    expect(stale.status).toBe("stale");
    expect(await stateOf(company, receipt)).toEqual(edited);
  });

  test("an edited confirmation, another receipt's, a copy of the file and a file replaced at the same path apply nothing", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "tamper");
    const other = await draftReceipt(company, "tamper-other");
    const filePath = upload(
      company,
      fileOf(company, serialsFrom(company, 1, 2))
    );
    const review = await reviewed(ctx, receipt, filePath);
    const before = await stateOf(company, receipt);
    const otherBefore = await stateOf(company, other);

    const [body, mac] = review.confirmation.split(".");
    const forged = `${body}.${mac!.slice(0, -2)}${mac!.endsWith("AA") ? "BB" : "AA"}`;
    expect(
      (await applyReceiptSerialImport(ctx, { ...review, confirmation: forged }))
        .error?.category
    ).toBe("validation");
    expect(
      (
        await applyReceiptSerialImport(ctx, {
          ...review,
          receiptId: other.receiptId
        })
      ).error?.category
    ).toBe("validation");

    // The same bytes uploaded again are another file.
    const copy = upload(company, fileOf(company, serialsFrom(company, 1, 2)));
    expect(
      unwrap(await applyReceiptSerialImport(ctx, { ...review, filePath: copy }))
        .status
    ).toBe("stale");

    upload(company, fileOf(company, serialsFrom(company, 50, 2)), filePath);
    const replaced = unwrap(await applyReceiptSerialImport(ctx, review));
    expect(replaced.status).toBe("stale");

    expect(await stateOf(company, receipt)).toEqual(before);
    expect(await stateOf(company, other)).toEqual(otherBefore);

    // Previewed on its own, the copy applies.
    expect(
      unwrap(
        await applyReceiptSerialImport(ctx, await reviewed(ctx, receipt, copy))
      ).status
    ).toBe("applied");
  });

  test("a serial cleared and entered again by hand is another record: an all-match confirmation for the old one is stale", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "rekey");
    await setQuantity(ctx, receipt.lineIds[0]!, 1);
    const [serial] = serialsFrom(company, 1, 1) as [string];
    const box = {
      receiptId: receipt.receiptId,
      receiptLineId: receipt.lineIds[0]!,
      index: 0
    };
    unwrap(await setReceiptLineSerial(ctx, { ...box, serialNumber: serial }));
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, [serial]))
    );
    const [original] = (await stateOf(company, receipt)).units;

    // Lowering the quantity releases the box's unit; the serial entered
    // again is another record.
    await setQuantity(ctx, receipt.lineIds[0]!, 0);
    await setQuantity(ctx, receipt.lineIds[0]!, 1);
    unwrap(await setReceiptLineSerial(ctx, { ...box, serialNumber: serial }));
    const replaced = await stateOf(company, receipt);
    expect(replaced.units.map((unit) => unit.readableId)).toEqual([serial]);
    expect(replaced.units[0]!.id).not.toBe(original!.id);

    expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
      "stale"
    );
    expect(await stateOf(company, receipt)).toEqual(replaced);
  });

  test("an import of a matched and a new serial keeps both records on every retry, and is stale once the new one is entered again", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "retry-ids");
    await setQuantity(ctx, receipt.lineIds[0]!, 1);
    const [kept, added] = serialsFrom(company, 1, 2) as [string, string];
    unwrap(
      await setReceiptLineSerial(ctx, {
        receiptId: receipt.receiptId,
        receiptLineId: receipt.lineIds[0]!,
        index: 0,
        serialNumber: kept
      })
    );
    const keptId = (await stateOf(company, receipt)).units[0]!.id;
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, [kept, added]))
    );
    expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
      "applied"
    );
    const once = await stateOf(company, receipt);
    expect(once.units.map((unit) => unit.readableId)).toEqual([kept, added]);
    expect(once.units[0]!.id).toBe(keptId);

    for (let retry = 0; retry < 2; retry++) {
      expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
        "unchanged"
      );
      expect(await stateOf(company, receipt)).toEqual(once);
    }

    const box = {
      receiptId: receipt.receiptId,
      receiptLineId: receipt.lineIds[0]!,
      index: 1
    };
    await setQuantity(ctx, receipt.lineIds[0]!, 1);
    await setQuantity(ctx, receipt.lineIds[0]!, 2);
    unwrap(await setReceiptLineSerial(ctx, { ...box, serialNumber: added }));
    const reentered = await stateOf(company, receipt);
    expect(reentered.units[1]!.id).not.toBe(once.units[1]!.id);
    expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
      "stale"
    );
    expect(await stateOf(company, receipt)).toEqual(reentered);
  });

  test("a write that fails after units were inserted leaves the draft exactly as it was", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "rollback");
    await setQuantity(ctx, receipt.lineIds[0]!, 0);
    unwrap(
      await setReceiptLineSerial(ctx, {
        receiptId: receipt.receiptId,
        receiptLineId: receipt.lineIds[0]!,
        index: 0,
        serialNumber: "SN-KEPT"
      })
    );
    await setQuantity(ctx, receipt.lineIds[0]!, 1);
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, serialsFrom(company, 1, 6)))
    );
    const before = await stateOf(company, receipt);

    // The units insert, then the quantity update is refused.
    const { error } = await withRefusedWrites(
      company.db,
      "receiptLine",
      sql`"receivedQuantity" = 7`,
      () => applyReceiptSerialImport(ctx, review)
    );
    expect(error?.category).toBe("internal");
    expect(await stateOf(company, receipt)).toEqual(before);
  });

  test("a failed write reports no value from the file, in its answer or its logs", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "quiet");
    const serial = `QUIET-${company.prefix}-7731`;
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, [serial]))
    );
    recordLogs();
    // The refused row, serial included, is in Postgres's error detail.
    const { error } = await withRefusedWrites(
      company.db,
      "trackedEntity",
      sql`"readableId" = ${sql.lit(serial)}`,
      () => applyReceiptSerialImport(ctx, review)
    );
    expect(error?.category).toBe("internal");
    expect(JSON.stringify(error)).not.toContain(serial);
    const failures = recordedLogs().filter(
      (record) =>
        record.rawMessage === "Service function failed: {message}: {error}"
    );
    expect(failures.map((record) => record.properties.error)).toEqual([
      { code: "44000", constraint: null, table: null, column: null }
    ]);
    expect(
      JSON.stringify(recordedLogs().map((record) => record.properties))
    ).not.toContain(serial);
  });

  test("another delivery taking the order's balance after the preview makes it stale with the overflow named", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "balance");
    await setQuantity(ctx, receipt.lineIds[0]!, 0);
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, serialsFrom(company, 1, 6)))
    );
    // A second receipt of the same order receives six.
    const second = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "receiptFromPurchaseOrder",
        purchaseOrderId: receipt.purchaseOrderId,
        locationId: company.locationId
      })
    );
    const secondLine = await company.db
      .selectFrom("receiptLine")
      .select("id")
      .where("receiptId", "=", second.id)
      .executeTakeFirstOrThrow();
    await setQuantity(ctx, secondLine.id, 6);
    for (const [index, serialNumber] of serialsFrom(
      company,
      100,
      6
    ).entries()) {
      unwrap(
        await setReceiptLineSerial(ctx, {
          receiptId: second.id,
          receiptLineId: secondLine.id,
          index,
          serialNumber
        })
      );
    }
    unwrap(await postReceipt(ctx, { receiptId: second.id }));
    const before = await stateOf(company, receipt);

    const result = unwrap(await applyReceiptSerialImport(ctx, review));
    expect(result.status === "stale" && result.preview).toMatchObject({
      status: "invalid",
      issues: [
        expect.objectContaining({ line: 6 }),
        expect.objectContaining({ line: 7 })
      ]
    });
    expect(await stateOf(company, receipt)).toEqual(before);
  });
});

describe("allocation on a real order", () => {
  test("four units against order lines open for two and three go 2 + 2, each at its own price", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "spread", [
      { quantity: 2, price: 9 },
      { quantity: 3, price: 11 }
    ]);
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, serialsFrom(company, 1, 4)))
    );
    unwrap(await applyReceiptSerialImport(ctx, review));
    const lines = await company.db
      .selectFrom("receiptLine")
      .select(["id", "receivedQuantity", "unitPrice"])
      .where("receiptId", "=", receipt.receiptId)
      .execute();
    expect(
      receipt.lineIds.map((id) => {
        const line = lines.find((l) => l.id === id)!;
        return [Number(line.receivedQuantity), Number(line.unitPrice)];
      })
    ).toEqual([
      [2, 9],
      [2, 11]
    ]);
  });

  test.for([
    [4, [2, 2]],
    [3, [2, 1]]
  ] as const)(
    "%s units for an order line of four split into two bins of two with empty boxes post as %j, each in its split's bin",
    async ([count, perBin], { as, company }) => {
      const ctx = as.system();
      await createSerialPart(company);
      const receipt = await draftReceipt(company, `bins-${count}`, [
        { quantity: 4 }
      ]);
      const [binA, binB] = [
        `${company.prefix}-bin-a`,
        `${company.prefix}-bin-b`
      ];
      await seed(company, (trx) =>
        trx
          .insertInto("storageUnit")
          .values(
            [binA, binB].map((id) => ({
              id,
              name: id,
              locationId: company.locationId,
              companyId: company.companyId,
              createdBy: USER
            }))
          )
          .execute()
      );
      const later = await splitOff(ctx, company, receipt, 2);
      const lines = [{ id: receipt.lineIds[0]! }, { id: later }];
      const binOf = new Map([
        [lines[0]!.id, binA],
        [lines[1]!.id, binB]
      ]);
      await seed(company, async (trx) => {
        for (const [id, storageUnitId] of binOf) {
          await trx
            .updateTable("receiptLine")
            .set({ storageUnitId })
            .where("id", "=", id)
            .execute();
        }
      });

      const review = await reviewed(
        ctx,
        receipt,
        upload(company, fileOf(company, serialsFrom(company, 1, count)))
      );
      unwrap(await applyReceiptSerialImport(ctx, review));
      const staged = await stateOf(company, receipt);
      expect(
        lines.map(
          (line) =>
            staged.lines.find((staged) => staged.id === line.id)!
              .receivedQuantity
        )
      ).toEqual(perBin);
      unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

      const posted = await stateOf(company, receipt);
      const lineOf = new Map(
        posted.units.map((unit) => [
          unit.id,
          (unit.attributes as Record<string, unknown>)["Receipt Line"] as string
        ])
      );
      const moves = await company.db
        .selectFrom("itemLedger")
        .select(["trackedEntityId", "storageUnitId"])
        .where("documentId", "=", receipt.receiptId)
        .execute();
      expect(moves).toHaveLength(count);
      expect(
        moves.every(
          (move) =>
            move.storageUnitId === binOf.get(lineOf.get(move.trackedEntityId!)!)
        )
      ).toBe(true);
      expect(
        [binA, binB].map(
          (bin) => moves.filter((move) => move.storageUnitId === bin).length
        )
      ).toEqual(perBin);
      expect(
        posted.orderLines.map((line) => Number(line.quantityReceived))
      ).toEqual([count]);
    }
  );

  test("units the first split has room for are refused, naming the sibling, when its own quantity leaves the order line none, and nothing is staged", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "sibling");
    // Ten ordered: split into 2 + 8 in its own bin, the first set to nothing.
    const eight = await splitOff(ctx, company, receipt, 8);
    const bin = `${company.prefix}-overflow`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("storageUnit")
        .values({
          id: bin,
          name: "Overflow shelf",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("receiptLine")
        .set({ storageUnitId: bin })
        .where("id", "=", eight)
        .execute();
    });
    await setQuantity(ctx, receipt.lineIds[0]!, 0);
    // Another receipt of the order receives one.
    const other = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "receiptFromPurchaseOrder",
        purchaseOrderId: receipt.purchaseOrderId,
        locationId: company.locationId
      })
    );
    const otherLine = await company.db
      .selectFrom("receiptLine")
      .select("id")
      .where("receiptId", "=", other.id)
      .executeTakeFirstOrThrow();
    await setQuantity(ctx, otherLine.id, 1);
    unwrap(
      await setReceiptLineSerial(ctx, {
        receiptId: other.id,
        receiptLineId: otherLine.id,
        index: 0,
        serialNumber: `${company.prefix}-other`
      })
    );
    unwrap(await postReceipt(ctx, { receiptId: other.id }));
    const before = await stateOf(company, receipt);

    // Two fit the first split; with the eight beside them, eleven of ten.
    const serials = serialsFrom(company, 1, 2);
    const result = unwrap(
      await preview(ctx, receipt, upload(company, fileOf(company, serials)))
    );
    expect(result).toEqual(
      expect.objectContaining({
        status: "invalid",
        issues: [
          {
            line: 3,
            partNumber: partOf(company),
            serialNumber: serials[1],
            message: `Serial ${serials[1]} goes over part ${partOf(company)}'s purchase order line (1 over in all): the line in Overflow shelf already receives 8. Adjust that line or the file and preview again`
          }
        ]
      })
    );
    expect(await stateOf(company, receipt)).toEqual(before);
  });

  test("six units of a line bought as three cases of four post as 1.5 cases received", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "cases", [
      { quantity: 3, price: 36, conversionFactor: 4 }
    ]);
    unwrap(
      await applyReceiptSerialImport(
        ctx,
        await reviewed(
          ctx,
          receipt,
          upload(company, fileOf(company, serialsFrom(company, 1, 6)))
        )
      )
    );
    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));
    const after = await stateOf(company, receipt);
    expect(after.lines.map((line) => Number(line.receivedQuantity))).toEqual([
      6
    ]);
    expect(
      after.orderLines.map((line) => Number(line.quantityReceived))
    ).toEqual([1.5]);
  });
});

describe("who and what may import", () => {
  test("another company's receipt and files are not found, and nothing of theirs changes", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.system();
    await createSerialPart(otherCompany);
    const theirs = await draftReceipt(otherCompany, "theirs");
    const theirFile = upload(otherCompany, fileOf(otherCompany, ["SN-T"]));
    const before = await stateOf(otherCompany, theirs);

    expect(
      (
        await preview(
          ctx,
          theirs,
          upload(company, fileOf(otherCompany, ["SN-T"]))
        )
      ).error?.category
    ).toBe("notFound");
    await createSerialPart(company);
    const mine = await draftReceipt(company, "mine");
    // Their path is outside our import folder; a copy of it under our
    // company's name is not in our bucket.
    expect((await preview(ctx, mine, theirFile)).error?.category).toBe(
      "validation"
    );
    const ours = theirFile.replace(otherCompany.companyId, company.companyId);
    expect((await preview(ctx, mine, ours)).error?.category).toBe("notFound");
    expect(await stateOf(otherCompany, theirs)).toEqual(before);
  });

  test("View alone cannot import, Create without Edit can fill boxes but not change a quantity, even replaying one, and a refusal writes nothing", async ({
    as,
    company
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "perm", [{ quantity: 4 }]);
    const system = as.system();
    await setQuantity(system, receipt.lineIds[0]!, 2);
    const viewer = as.employee({ "inventory.receipts": ["view"] });
    const creator = as.employee({ "inventory.receipts": ["view", "create"] });
    // The same user, later granted Edit.
    const editor = as.employee({
      "inventory.receipts": ["view", "create", "update"]
    });

    const fill = upload(company, fileOf(company, serialsFrom(company, 1, 2)));
    expect((await preview(viewer, receipt, fill)).error?.category).toBe(
      "forbidden"
    );

    // Two serials fill the two boxes the receiver already has.
    const review = await reviewed(creator, receipt, fill);
    expect(review.preview.changesQuantity).toBe(false);
    expect(unwrap(await applyReceiptSerialImport(creator, review)).status).toBe(
      "applied"
    );
    const filled = await stateOf(company, receipt);
    expect(filled.units).toHaveLength(2);

    // Three serials would make the quantity three: Edit is needed.
    const more = await reviewed(
      creator,
      receipt,
      upload(company, fileOf(company, serialsFrom(company, 1, 3)))
    );
    expect(more.preview.changesQuantity).toBe(true);
    expect(
      (await applyReceiptSerialImport(creator, more)).error?.category
    ).toBe("forbidden");
    expect(await stateOf(company, receipt)).toEqual(filled);

    // Once applied with Edit, replaying it writes nothing but still needs Edit.
    expect(unwrap(await applyReceiptSerialImport(editor, more)).status).toBe(
      "applied"
    );
    const changed = await stateOf(company, receipt);
    expect(changed.lines.map((line) => Number(line.receivedQuantity))).toEqual([
      3
    ]);
    expect(
      (await applyReceiptSerialImport(creator, more)).error?.category
    ).toBe("forbidden");
    expect(unwrap(await applyReceiptSerialImport(editor, more)).status).toBe(
      "unchanged"
    );
    expect(await stateOf(company, receipt)).toEqual(changed);
  });

  test.for(["Pending", "Posted", "Voided"] as const)(
    "a %s receipt is refused and left as it was",
    async (status, { as, company }) => {
      const ctx = as.system();
      await createSerialPart(company);
      const receipt = await draftReceipt(company, `status-${status}`);
      const filePath = upload(company, fileOf(company, ["SN-1"]));
      const review = await reviewed(ctx, receipt, filePath);
      await seed(company, (trx) =>
        trx
          .updateTable("receipt")
          .set({ status })
          .where("id", "=", receipt.receiptId)
          .execute()
      );
      const before = await stateOf(company, receipt);
      expect((await preview(ctx, receipt, filePath)).error?.category).toBe(
        "rule"
      );
      expect(
        (await applyReceiptSerialImport(ctx, review)).error?.category
      ).toBe("rule");
      expect(await stateOf(company, receipt)).toEqual(before);
    }
  );

  test("a receipt that is not from a purchase order is refused", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "type");
    await seed(company, (trx) =>
      trx
        .updateTable("receipt")
        .set({ sourceDocument: "Inbound Transfer" })
        .where("id", "=", receipt.receiptId)
        .execute()
    );
    const { error } = await preview(
      ctx,
      receipt,
      upload(company, fileOf(company, ["SN-1"]))
    );
    expect(error?.category).toBe("rule");
  });
});

describe("competing writers", () => {
  const claimKey = (company: Company, serial: string) =>
    `receipt-serial:${company.companyId}:${company.prefix}-serial:${serial}`;

  test.for(["import", "manual"] as const)(
    "an import and a hand entry on another receipt race for one absent serial: the %s that goes first keeps it",
    async (first, { as, company, connect }) => {
      await createSerialPart(company);
      const imported = await draftReceipt(company, `race-i-${first}`);
      const entered = await draftReceipt(company, `race-m-${first}`);
      const serial = `RACE-${company.prefix}-${first}`;
      const review = await reviewed(
        as.system(),
        imported,
        upload(company, fileOf(company, [serial]))
      );

      const barrier = await connect();
      const monitor = await connect();
      const [a, b] = [await connect(), await connect()];
      const [barrierPid, aPid, bPid] = await Promise.all(
        [barrier, a, b].map(backendPid)
      );
      const runImport = (pg: typeof a) =>
        applyReceiptSerialImport(as.system({ pg }), review);
      const runManual = (pg: typeof a) =>
        setReceiptLineSerial(as.system({ pg }), {
          receiptId: entered.receiptId,
          receiptLineId: entered.lineIds[0]!,
          index: 0,
          serialNumber: serial
        });

      // Both wait on the serial's claim, then take it in the order they came.
      await sql`SELECT pg_advisory_lock(hashtextextended(${claimKey(company, serial)}, 0))`.execute(
        barrier
      );
      let importRun: ReturnType<typeof runImport>;
      let manualRun: ReturnType<typeof runManual>;
      if (first === "import") {
        importRun = runImport(a);
        await waitUntilBlocked(monitor, barrierPid, aPid);
        manualRun = runManual(b);
      } else {
        manualRun = runManual(a);
        await waitUntilBlocked(monitor, barrierPid, aPid);
        importRun = runImport(b);
      }
      await waitUntilBlocked(monitor, barrierPid, bPid);
      await sql`SELECT pg_advisory_unlock(hashtextextended(${claimKey(company, serial)}, 0))`.execute(
        barrier
      );
      const [importResult, manualResult] = await Promise.all([
        importRun,
        manualRun
      ]);

      const holders = await company.db
        .selectFrom("trackedEntity")
        .select(sql<string>`attributes->>'Receipt'`.as("receiptId"))
        .where("companyId", "=", company.companyId)
        .where("readableId", "=", serial)
        .execute();
      if (first === "import") {
        expect(unwrap(importResult)).toMatchObject({
          status: "applied"
        });
        expect(manualResult.error?.category).toBe("conflict");
        expect(holders).toEqual([{ receiptId: imported.receiptId }]);
      } else {
        unwrap(manualResult);
        expect(unwrap(importResult)).toMatchObject({
          status: "stale",
          preview: {
            status: "invalid",
            issues: [
              expect.objectContaining({
                message: `Serial ${serial} is on another receipt`
              })
            ]
          }
        });
        expect(holders).toEqual([{ receiptId: entered.receiptId }]);
      }
    }
  );

  test("two receipts importing the same serials in opposite orders end with each serial on one receipt", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const one = await draftReceipt(company, "opp-1");
    const two = await draftReceipt(company, "opp-2");
    const [x, y] = serialsFrom(company, 900, 2) as [string, string];
    const reviewOne = await reviewed(
      as.system(),
      one,
      upload(company, fileOf(company, [x, y]))
    );
    const reviewTwo = await reviewed(
      as.system(),
      two,
      upload(company, fileOf(company, [y, x]))
    );

    const beforeOne = await stateOf(company, one);
    const beforeTwo = await stateOf(company, two);

    // Both wait on the first serial's claim, so each must then take X before
    // Y: one that took Y first would deadlock with the other.
    const barrier = await connect();
    const monitor = await connect();
    const [a, b] = [await connect(), await connect()];
    const [barrierPid, aPid, bPid] = await Promise.all(
      [barrier, a, b].map(backendPid)
    );
    const first = `receipt-serial:${company.companyId}:${company.prefix}-serial:${x}`;
    await sql`SELECT pg_advisory_lock(hashtextextended(${first}, 0))`.execute(
      barrier
    );
    const applyingOne = applyReceiptSerialImport(
      as.system({ pg: a }),
      reviewOne
    );
    await waitUntilBlocked(monitor, barrierPid, aPid);
    const applyingTwo = applyReceiptSerialImport(
      as.system({ pg: b }),
      reviewTwo
    );
    await waitUntilBlocked(monitor, barrierPid, bPid);
    await sql`SELECT pg_advisory_unlock(hashtextextended(${first}, 0))`.execute(
      barrier
    );
    const results = await Promise.all([applyingOne, applyingTwo]);
    const statuses = results.map((result) => unwrap(result).status).sort();
    expect(statuses).toEqual(["applied", "stale"]);
    const holders = await company.db
      .selectFrom("trackedEntity")
      .select([
        "readableId",
        sql<string>`attributes->>'Receipt'`.as("receiptId")
      ])
      .where("companyId", "=", company.companyId)
      .where("readableId", "in", [x, y])
      .execute();
    expect(holders).toHaveLength(2);
    expect(new Set(holders.map((holder) => holder.receiptId)).size).toBe(1);
    const [winner, loser, loserBefore] =
      holders[0]!.receiptId === one.receiptId
        ? [one, two, beforeTwo]
        : [two, one, beforeOne];
    expect(unwrap(results[winner === one ? 0 : 1]!).status).toBe("applied");
    expect(
      (await stateOf(company, winner)).units
        .map((unit) => unit.readableId)
        .sort()
    ).toEqual([x, y]);
    expect(await stateOf(company, loser)).toEqual(loserBefore);
  });

  test.for(["edit", "split"] as const)(
    "a quantity %s arriving while Apply holds the receipt waits for it and acts on what it staged",
    async (writer, { as, company, connect }) => {
      await createSerialPart(company);
      const receipt = await draftReceipt(company, `during-${writer}`);
      const system = as.system();
      await setQuantity(system, receipt.lineIds[0]!, 0);
      const serials = serialsFrom(company, 1, 6);
      const review = await reviewed(
        system,
        receipt,
        upload(company, fileOf(company, serials))
      );
      const barrier = await connect();
      const monitor = await connect();
      const [a, b] = [await connect(), await connect()];
      const [barrierPid, aPid, bPid] = await Promise.all(
        [barrier, a, b].map(backendPid)
      );

      // Apply takes the receipt, then waits on one serial's claim.
      const key = `receipt-serial:${company.companyId}:${company.prefix}-serial:${serials[0]}`;
      await sql`SELECT pg_advisory_lock(hashtextextended(${key}, 0))`.execute(
        barrier
      );
      const applying = applyReceiptSerialImport(as.system({ pg: a }), review);
      await waitUntilBlocked(monitor, barrierPid, aPid);
      const writing =
        writer === "edit"
          ? updateReceiptLines(as.system({ pg: b }), {
              ids: [receipt.lineIds[0]!],
              field: "receivedQuantity",
              value: "3"
            })
          : splitReceiptLine(as.system({ pg: b }), {
              receiptId: receipt.receiptId,
              receiptLineId: receipt.lineIds[0]!,
              locationId: company.locationId,
              quantity: 2
            });
      await waitUntilBlocked(monitor, aPid, bPid);
      await sql`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`.execute(
        barrier
      );
      expect(unwrap(await applying).status).toBe("applied");
      expect((await writing).error ?? null).toBeNull();

      const after = await stateOf(company, receipt);
      const quantities = after.lines.map((line) =>
        Number(line.receivedQuantity)
      );
      // The writer saw the six staged units: an edit to three keeps the first
      // three, a split of two leaves four and two.
      expect(quantities.sort()).toEqual(writer === "edit" ? [3] : [2, 4]);
      const positions = after.units.map((unit) => {
        const attributes = unit.attributes as Record<string, unknown>;
        const line = after.lines.find(
          (l) => l.id === attributes["Receipt Line"]
        );
        return {
          inRange:
            !!line &&
            Number(attributes["Receipt Line Index"]) <
              Number(line.receivedQuantity),
          key: `${attributes["Receipt Line"]}:${attributes["Receipt Line Index"]}`
        };
      });
      expect(positions.every((position) => position.inRange)).toBe(true);
      expect(new Set(positions.map((position) => position.key)).size).toBe(
        positions.length
      );
      if (writer === "edit") {
        expect(after.units.map((unit) => unit.readableId)).toEqual(
          serials.slice(0, 3)
        );
      }
    }
  );

  test("an Apply arriving while a quantity edit holds the receipt waits for it and stages nothing stale", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "after-edit");
    const system = as.system();
    await setQuantity(system, receipt.lineIds[0]!, 0);
    const review = await reviewed(
      system,
      receipt,
      upload(company, fileOf(company, serialsFrom(company, 1, 6)))
    );
    const editor = await connect();
    const monitor = await connect();
    const importer = await connect();

    // The edit holds the receipt and its line as `updateReceiptLines` does.
    let applying: ReturnType<typeof applyReceiptSerialImport> | undefined;
    await editor.transaction().execute(async (trx) => {
      await trx
        .selectFrom("receipt")
        .select("id")
        .where("id", "=", receipt.receiptId)
        .forShare()
        .execute();
      await trx
        .updateTable("receiptLine")
        .set({ receivedQuantity: 7 })
        .where("id", "=", receipt.lineIds[0]!)
        .execute();
      applying = applyReceiptSerialImport(as.system({ pg: importer }), review);
      await waitUntilBlocked(
        monitor,
        await backendPid(trx),
        await backendPid(importer)
      );
    });
    expect(unwrap(await applying!).status).toBe("stale");
    const after = await stateOf(company, receipt);
    expect(after.lines.map((line) => Number(line.receivedQuantity))).toEqual([
      7
    ]);
    expect(after.units).toEqual([]);
  });

  test.for(["purchase order", "fixed asset line"] as const)(
    "a change to the receipt's %s in flight when Apply reads it is waited for and makes the preview stale",
    async (changed, { as, company, connect }) => {
      await createSerialPart(company);
      const receipt = await draftReceipt(company, `held-${changed}`);
      const asset = `${company.prefix}-fa-${changed.replaceAll(" ", "-")}`;
      await seed(company, (trx) =>
        trx
          .insertInto("receiptFixedAssetLine")
          .values({
            id: asset,
            receiptId: receipt.receiptId,
            purchaseOrderLineId: receipt.orderLineIds[0],
            serialNumber: "FA-1",
            received: false,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute()
      );
      const review = await reviewed(
        as.system(),
        receipt,
        upload(company, fileOf(company, serialsFrom(company, 1, 2)))
      );
      const editor = await connect();
      const monitor = await connect();
      const importer = await connect();

      let applying: ReturnType<typeof applyReceiptSerialImport> | undefined;
      await editor.transaction().execute(async (trx) => {
        if (changed === "purchase order") {
          await trx
            .updateTable("purchaseOrder")
            .set({ status: "Closed" })
            .where("id", "=", receipt.purchaseOrderId)
            .execute();
        } else {
          await trx
            .updateTable("receiptFixedAssetLine")
            .set({ received: true })
            .where("id", "=", asset)
            .execute();
        }
        applying = applyReceiptSerialImport(
          as.system({ pg: importer }),
          review
        );
        await waitUntilBlocked(
          monitor,
          await backendPid(trx),
          await backendPid(importer)
        );
      });
      const result = unwrap(await applying!);
      expect(result.status).toBe("stale");
      if (result.status === "stale" && changed === "fixed asset line") {
        expect(
          result.preview.status === "ready" && result.preview.alsoPosting
        ).toEqual([
          { type: "fixedAsset", fixedAssetLineId: asset, serialNumber: "FA-1" }
        ]);
      }
      expect((await stateOf(company, receipt)).units).toEqual([]);
    }
  );

  test("an Apply that commits while a post has read the draft is never posted unchecked or dropped", async ({
    as,
    company,
    connect
  }) => {
    await createSerialPart(company);
    const receipt = await draftReceipt(company, "post-race");
    const system = as.system();
    await setQuantity(system, receipt.lineIds[0]!, 0);
    const serials = serialsFrom(company, 1, 6);
    const review = await reviewed(
      system,
      receipt,
      upload(company, fileOf(company, serials))
    );
    let applied = false;
    const importer = as.system({ pg: await connect() });
    const poster = as.system({
      system: clientPausingAfter(
        (request) =>
          request.method === "GET" &&
          request.path === "receiptLine" &&
          request.query.includes(`receiptId=eq.${receipt.receiptId}`),
        async () => {
          expect(
            unwrap(await applyReceiptSerialImport(importer, review)).status
          ).toBe("applied");
          applied = true;
        }
      )
    });

    const posted = await postReceipt(poster, { receiptId: receipt.receiptId });
    expect(applied).toBe(true);
    if (posted.error) {
      const kept = await stateOf(company, receipt);
      expect(kept.status).toBe("Draft");
      expect(kept.units.map((unit) => unit.readableId)).toEqual(serials);
      unwrap(await postReceipt(system, { receiptId: receipt.receiptId }));
    }
    const received = await stateOf(company, receipt);
    expect(received.status).toBe("Posted");
    expect(received.ledger.map((row) => row.trackedEntityId).sort()).toEqual(
      received.units.map((unit) => unit.id).sort()
    );
    expect(received.units).toHaveLength(6);
  });
});

describe("what is already on the draft", () => {
  test.for([
    "a unit with no serial",
    "a matched unit with stock history"
  ] as const)(
    "%s on the line refuses the whole file and changes nothing",
    async (occupant, { as, company }) => {
      const ctx = as.system();
      const itemId = await createSerialPart(company);
      const receipt = await draftReceipt(
        company,
        `occupant-${occupant.length}`
      );
      await setQuantity(ctx, receipt.lineIds[0]!, 1);
      const [held, valid] = serialsFrom(company, 1, 2) as [string, string];
      const unitId = `${company.prefix}-occupant-${occupant.length}`;
      await seed(company, async (trx) => {
        await trx
          .insertInto("trackedEntity")
          .values({
            id: unitId,
            quantity: 1,
            status: "On Hold",
            sourceDocument: "Item",
            sourceDocumentId: itemId,
            itemId,
            readableId: occupant === "a unit with no serial" ? null : held,
            attributes: JSON.stringify({
              Receipt: receipt.receiptId,
              "Receipt Line": receipt.lineIds[0],
              "Receipt Line Index": 0
            }),
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
        if (occupant === "a matched unit with stock history") {
          await trx
            .insertInto("itemLedger")
            .values({
              entryType: "Positive Adjmt.",
              itemId,
              quantity: 1,
              locationId: company.locationId,
              trackedEntityId: unitId,
              postingDate: "2026-12-01",
              companyId: company.companyId
            })
            .execute();
        }
      });
      const before = await stateOf(company, receipt);
      const result = unwrap(
        await preview(
          ctx,
          receipt,
          upload(company, fileOf(company, [held, valid]))
        )
      );
      expect(result.status).toBe("invalid");
      expect(
        result.status === "invalid" &&
          result.issues.map((issue) => issue.message)
      ).toContain(
        occupant === "a unit with no serial"
          ? `The receipt line for part ${partOf(company)} has a box with no serial; clear that box on the receipt and preview again`
          : `Serial ${held} already belongs to a unit with stock history`
      );
      expect(await stateOf(company, receipt)).toEqual(before);
    }
  );

  test("a unit known only by its item source is matched, not entered twice", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const itemId = await createSerialPart(company);
    const receipt = await draftReceipt(company, "legacy");
    await setQuantity(ctx, receipt.lineIds[0]!, 1);
    const [legacy, added] = serialsFrom(company, 1, 2) as [string, string];
    const legacyId = `${company.prefix}-legacy`;
    await seed(company, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id: legacyId,
          quantity: 1,
          status: "On Hold",
          sourceDocument: "Item",
          sourceDocumentId: itemId,
          itemId: null,
          readableId: legacy,
          attributes: JSON.stringify({
            Receipt: receipt.receiptId,
            "Receipt Line": receipt.lineIds[0],
            "Receipt Line Index": 0
          }),
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    const review = await reviewed(
      ctx,
      receipt,
      upload(company, fileOf(company, [legacy, added]))
    );
    expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
      "applied"
    );
    const after = await stateOf(company, receipt);
    expect(
      after.units.map((unit) => [unit.readableId, unit.id === legacyId])
    ).toEqual([
      [legacy, true],
      [added, false]
    ]);
    expect(after.lines.map((line) => Number(line.receivedQuantity))).toEqual([
      2
    ]);
  });
});

describe("units with a history", () => {
  test("serials of a voided receipt are taken back under their own ids, and a received one is refused", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const serials = serialsFrom(company, 1, 2);
    const first = await draftReceipt(company, "void-1", [{ quantity: 2 }]);
    unwrap(
      await applyReceiptSerialImport(
        ctx,
        await reviewed(ctx, first, upload(company, fileOf(company, serials)))
      )
    );
    unwrap(await postReceipt(ctx, { receiptId: first.receiptId }));
    const firstUnits = (await stateOf(company, first)).units.map((u) => u.id);
    unwrap(await voidReceipt(ctx, { receiptId: first.receiptId }));

    const again = await draftReceipt(company, "void-2", [{ quantity: 2 }]);
    unwrap(
      await applyReceiptSerialImport(
        ctx,
        await reviewed(ctx, again, upload(company, fileOf(company, serials)))
      )
    );
    const staged = await stateOf(company, again);
    expect(
      staged.units.map((u) => [u.id, u.status, Number(u.quantity)])
    ).toEqual(firstUnits.map((id) => [id, "On Hold", 1]));
    unwrap(await postReceipt(ctx, { receiptId: again.receiptId }));
    expect(
      (await stateOf(company, again)).ledger
        .map((row) => row.trackedEntityId)
        .sort()
    ).toEqual([...firstUnits].sort());

    // Now received on a live receipt: a third receipt cannot take it.
    const third = await draftReceipt(company, "void-3", [{ quantity: 2 }]);
    const refused = unwrap(
      await preview(ctx, third, upload(company, fileOf(company, [serials[0]!])))
    );
    expect(refused).toMatchObject({
      status: "invalid",
      issues: [
        {
          line: 2,
          message: `Serial ${serials[0]} already belongs to a unit with stock history`
        }
      ]
    });
  });

  test("an import for a part inspected on receipt opens no lot; Post holds the units in the inspection bin", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const itemId = await createSerialPart(company);
    const inspectionUnit = `${company.prefix}-qc`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("storageUnit")
        .values({
          id: inspectionUnit,
          name: inspectionUnit,
          locationId: company.locationId,
          nettable: false,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("location")
        .set({ inspectionStorageUnitId: inspectionUnit })
        .where("id", "=", company.locationId)
        .where("companyId", "=", company.companyId)
        .execute();
      await trx
        .insertInto("sequence")
        .values({
          table: "inspection",
          name: "Inspection",
          prefix: "INS-",
          companyId: company.companyId
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
      const document = await trx
        .insertInto("inspectionDocument")
        .values({
          partId: itemId,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("itemInspectionDocumentAssignment")
        .values({
          itemId,
          usage: "Receipt",
          inspectionDocumentId: document.id,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const receipt = await draftReceipt(company, "inspect", [{ quantity: 3 }]);
    const lots = () =>
      company.db
        .selectFrom("inspection")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("sourceDocumentId", "=", receipt.receiptId)
        .execute();

    unwrap(
      await applyReceiptSerialImport(
        ctx,
        await reviewed(
          ctx,
          receipt,
          upload(company, fileOf(company, serialsFrom(company, 1, 3)))
        )
      )
    );
    expect(await lots()).toEqual([]);
    expect((await stateOf(company, receipt)).ledger).toEqual([]);

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));
    expect(await lots()).toHaveLength(1);
    const bins = await company.db
      .selectFrom("itemLedger")
      .select(["storageUnitId", "trackedEntityId"])
      .where("documentId", "=", receipt.receiptId)
      .execute();
    expect(bins.map((row) => row.storageUnitId)).toEqual(
      Array(3).fill(inspectionUnit)
    );
    expect(
      (await stateOf(company, receipt)).units.map((unit) => unit.status)
    ).toEqual(["On Hold", "On Hold", "On Hold"]);
  });
});

test("an import of 600 serials takes about as many database statements as one of 6", async ({
  as,
  company
}) => {
  await createSerialPart(company);
  const statements = async (count: number, key: string) => {
    let executed = 0;
    const counted = company.db.withPlugin({
      transformQuery: (args) => {
        executed++;
        return args.node;
      },
      transformResult: async (args) => args.result
    });
    const ctx = as.system({ pg: counted });
    const receipt = await draftReceipt(company, key, [{ quantity: count }]);
    const review = await reviewed(
      ctx,
      receipt,
      upload(
        company,
        fileOf(company, serialsFrom(company, 10_000 * count, count))
      )
    );
    executed = 0;
    expect(unwrap(await applyReceiptSerialImport(ctx, review)).status).toBe(
      "applied"
    );
    return executed;
  };
  const small = await statements(6, "rt-6");
  const large = await statements(600, "rt-600");
  // Batches of 500: the second batch of claim locks, history reads and
  // inserts is all a hundredfold larger file adds.
  expect(large - small).toBeLessThanOrEqual(6);
});
