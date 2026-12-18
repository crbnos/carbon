// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Receipts of card charges matched to a Carbon purchase order while another
// system holds Ramp's accounting connection. That system books the charge, so
// Carbon stores the file and books nothing. Ramp's API is the one fake.

import type { RampIntegrationMetadata } from "@carbon/ee/ramp.server";
import { syncRampOrderCardReceipts } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-card-receipts";
import { withRefusedWrites } from "@tests/helpers/database";
import { rampApi } from "@tests/helpers/ramp";
import { createReceivedOrder } from "@tests/helpers/ramp-order";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

const RECEIPT_URL = "https://files.ramp.test/receipts/receipt.jpg?Signature=s";
const RECEIPT_NAME =
  "Ramp card receipt 0a1b2c3d-0000-0000-0000-000000000001 - receipt.jpg";

/** A received order known to Ramp, with one card charge matched to it in Ramp. */
async function chargedOrder(...args: Parameters<typeof createReceivedOrder>) {
  const t = await createReceivedOrder(...args);
  api.purchaseOrders.set(t.remoteOrderId, {
    ...(api.purchaseOrders.get(t.remoteOrderId) as object),
    transaction_ids: ["charge-1"]
  });
  api.receipts = [
    {
      id: "0a1b2c3d-0000-0000-0000-000000000001",
      transaction_id: "charge-1",
      receipt_url: RECEIPT_URL
    }
  ];
  api.files.set(RECEIPT_URL, "x".repeat(2048));
  const { supplierInteractionId, purchaseOrderId } = await t.db
    .selectFrom("purchaseOrder")
    .select(["supplierInteractionId", "purchaseOrderId"])
    .where("id", "=", t.orderId)
    .where("companyId", "=", t.companyId)
    .executeTakeFirstOrThrow();
  const folder = `${t.companyId}/supplier-interaction/${supplierInteractionId}`;
  return {
    ...t,
    folder,
    readableOrderId: purchaseOrderId,
    run: (sync: Partial<RampIntegrationMetadata["sync"]> = {}) =>
      syncRampOrderCardReceipts(
        t.ctx({ pullOrderCardReceipts: true, ...sync }),
        t.ramp,
        undefined
      ),
    documents: () =>
      t.db
        .selectFrom("document")
        .select([
          "path",
          "name",
          "type",
          "size",
          "sourceDocument",
          "sourceDocumentId"
        ])
        .where("companyId", "=", t.companyId)
        .orderBy("path")
        .execute(),
    journalLines: async () =>
      (
        await t.db
          .selectFrom("journalLine")
          .select((eb) => eb.fn.countAll<string>().as("count"))
          .where("companyId", "=", t.companyId)
          .executeTakeFirstOrThrow()
      ).count,
    /** What Sync Activity says about receipts. */
    activity: async () =>
      (
        await t.db
          .selectFrom("accountingSyncOperation")
          .select("errorMessage")
          .where("companyId", "=", t.companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "cardReceipt")
          .execute()
      ).map((row) => row.errorMessage),
    /** The Ramp reads this family made. */
    reads: () =>
      api.requests
        .map((request) => request.path)
        .filter(
          (path) =>
            path === "/developer/v1/purchase-orders" ||
            path === "/developer/v1/receipts"
        )
  };
}

describe("A card charge matched to a Carbon purchase order in Ramp", () => {
  test("puts its receipt in the order's files and books nothing for the charge", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);
    const linesBefore = await t.journalLines();

    expect(await t.run()).toEqual({ created: 1, reconfirmed: 0, failed: 0 });

    // Storage is addressed by URL, so the name's spaces arrive encoded.
    expect(api.uploads.map(decodeURIComponent)).toEqual([
      `${t.companyId}/${t.folder}/${RECEIPT_NAME}`
    ]);
    expect(await t.documents()).toEqual([
      {
        path: `${t.folder}/${RECEIPT_NAME}`,
        name: RECEIPT_NAME,
        type: "Image",
        size: 2,
        sourceDocument: "Purchase Order",
        sourceDocumentId: t.orderId
      }
    ]);
    // The other system books the charge against received-not-invoiced: Carbon
    // adds no invoice, cost, payable or payment of its own.
    expect(await t.invoices()).toEqual([]);
    expect(await t.journalLines()).toBe(linesBefore);
    expect(await t.balance("grni")).toBe(100);
    expect(await t.balance("payables")).toBe(0);
    expect(api.confirmations()).toEqual([]);
  });

  test("a second run stores nothing again", async ({ db, client }) => {
    const t = await chargedOrder(db, client, api);
    await t.run();

    expect(await t.run()).toEqual({ created: 0, reconfirmed: 1, failed: 0 });

    expect(api.uploads).toHaveLength(1);
    expect(await t.documents()).toHaveLength(1);
  });

  test("a receipt whose file was deleted in Carbon is not stored again", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);
    await t.run();
    await t.db
      .deleteFrom("document")
      .where("companyId", "=", t.companyId)
      .where("sourceDocumentId", "=", t.orderId)
      .execute();

    expect(await t.run()).toEqual({ created: 0, reconfirmed: 1, failed: 0 });
    expect(await t.documents()).toEqual([]);
  });

  test("a receipt added in Ramp after the first run is stored on the next", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);
    await t.run();
    const later = "https://files.ramp.test/receipts/second.pdf?Signature=s";
    api.files.set(later, "y".repeat(1024));
    api.receipts.push({
      id: "9f8e7d6c-0000-0000-0000-000000000002",
      transaction_id: "charge-1",
      receipt_url: later
    });

    expect(await t.run()).toEqual({ created: 1, reconfirmed: 1, failed: 0 });
    expect((await t.documents()).map((document) => document.name)).toEqual([
      RECEIPT_NAME,
      "Ramp card receipt 9f8e7d6c-0000-0000-0000-000000000002 - second.pdf"
    ]);
  });
});

describe("What stays out of Carbon", () => {
  // Off unless someone turns it on, so an install from before the switch reads
  // nothing new from Ramp.
  test("with the switch off, nothing is read from Ramp and nothing is stored", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);

    expect(await t.run({ pullOrderCardReceipts: false })).toEqual({
      created: 0,
      reconfirmed: 0,
      failed: 0
    });
    expect(t.reads()).toEqual([]);
    expect(await t.documents()).toEqual([]);
  });

  test("a charge on an order Carbon did not push stays in Ramp", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);
    api.purchaseOrders.set(t.remoteOrderId, {
      ...(api.purchaseOrders.get(t.remoteOrderId) as object),
      transaction_ids: []
    });
    api.purchaseOrders.set("made-in-ramp", {
      id: "made-in-ramp",
      transaction_ids: ["charge-1"]
    });

    expect(await t.run()).toEqual({ created: 0, reconfirmed: 0, failed: 0 });
    expect(await t.documents()).toEqual([]);
  });

  // Ramp's receipt filter is unverified live. Ignored, it would put every
  // receipt in the business on the order.
  test("only the charge's own receipts are stored, even when Ramp ignores the filter", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);
    api.ignoresReceiptFilter = true;
    api.receipts.push(
      {
        id: "11111111-0000-0000-0000-000000000003",
        transaction_id: "another-charge",
        receipt_url: RECEIPT_URL
      },
      {
        id: "22222222-0000-0000-0000-000000000004",
        transaction_id: null,
        receipt_url: RECEIPT_URL
      }
    );

    expect(await t.run()).toEqual({ created: 1, reconfirmed: 0, failed: 0 });
    expect((await t.documents()).map((document) => document.name)).toEqual([
      RECEIPT_NAME
    ]);
  });
});

describe("A receipt that could not be stored", () => {
  test("is reported in Sync Activity and stored on a later run, which clears the report", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);
    api.expiredFiles.add(RECEIPT_URL);

    expect(await t.run()).toEqual({ created: 0, reconfirmed: 0, failed: 1 });
    expect(await t.activity()).toEqual([
      `The receipt of a card charge on purchase order ${t.readableOrderId} was not stored: Ramp's file link answered 403`
    ]);
    expect(await t.documents()).toEqual([]);

    api.expiredFiles.delete(RECEIPT_URL);
    expect(await t.run()).toEqual({ created: 1, reconfirmed: 0, failed: 0 });
    expect(await t.activity()).toEqual([]);
  });

  // The document and the mark that the receipt is stored are written together.
  test("leaves no mark when its document is not saved, so the next run stores it", async ({
    db,
    client
  }) => {
    const t = await chargedOrder(db, client, api);

    await withRefusedWrites(
      db,
      "document",
      sql`"companyId" = ${sql.lit(t.companyId)}`,
      async () => {
        expect(await t.run()).toEqual({
          created: 0,
          reconfirmed: 0,
          failed: 1
        });
      }
    );

    expect(await t.run()).toEqual({ created: 1, reconfirmed: 0, failed: 0 });
    expect(await t.documents()).toHaveLength(1);
    // The retry writes over the first run's file rather than leaving a second.
    const path = `${t.companyId}/${t.folder}/${RECEIPT_NAME}`;
    expect(api.uploads.map(decodeURIComponent)).toEqual([path, path]);
  });
});
