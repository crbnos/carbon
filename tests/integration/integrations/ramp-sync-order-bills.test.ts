// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Bills for Carbon's purchase orders while another system holds Ramp's
// accounting connection. Ramp's API is the one fake; receipts, invoices and
// voids post through the app.

import type { Database } from "@carbon/database";
import { linkRampBillToInvoice, type RampBill } from "@carbon/ee/ramp.server";
import {
  syncRampBillPayments,
  syncRampBills
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import { syncRampOrderBills } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-order-bills";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stampCutover } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { receiveFromPurchaseOrder } from "@tests/helpers/documents";
import { createRamp, rampApi, storeRampSettings } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

const usd = (amount: number) => ({
  amount: Math.round(amount * 100),
  currency_code: "USD"
});

/** An account as Ramp offers it: by the other system's id. */
const codedTo = (id: string, name: string) => [
  { external_id: id, name, category_info: { type: "GL_ACCOUNT" } }
];
const RECEIVED = codedTo("85", "Received not invoiced");

type BillLine = NonNullable<RampBill["line_items"]>[number];

/**
 * 10 parts ordered and received at 10 each, the order known to Ramp, and an
 * accounting integration whose account 85 is Carbon's received-not-invoiced
 * and 90 its supplies.
 */
async function createReceivedOrder(db: Db, client: SupabaseClient<Database>) {
  const f = await createRamp(db, client);
  await stampCutover(f);
  await storeRampSettings(f, {
    syncMode: "push-only",
    pullOrderBills: "true"
  });
  await receiveFromPurchaseOrder(f);
  const orderId = `${f.prefix}-po-1`;
  const orderLine = await f.db
    .selectFrom("purchaseOrderLine")
    .select("id")
    .where("purchaseOrderId", "=", orderId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const remoteOrderId = `ramp-${orderId}`;
  const vendorId = `vendor-${f.prefix}`;
  await f.mapping.link("purchaseOrder", orderId, "ramp", remoteOrderId);
  await f.mapping.link("vendor", f.supplierId, "ramp", vendorId);
  await f.mapping.link("account", f.account("grni"), "quickbooks", "85");
  await f.mapping.link("account", f.account("supplies"), "quickbooks", "90");
  api.purchaseOrders.set(remoteOrderId, {
    id: remoteOrderId,
    line_items: [{ id: "remote-line", external_id: orderLine.id }]
  });

  const orderLineOf = (amount: number, quantity = 10): BillLine =>
    ({
      amount: usd(amount),
      quantity,
      memo: "Brackets",
      purchase_order_line_item_id: "remote-line",
      accounting_field_selections: RECEIVED
    }) as BillLine;
  const bill = (
    lines: BillLine[] = [orderLineOf(100)],
    overrides: Partial<RampBill> = {}
  ): RampBill => ({
    id: `bill-${f.prefix}`,
    invoice_number: "INV-7",
    approval_status: "APPROVED",
    status: "OPEN",
    issued_at: f.today,
    due_at: f.today,
    amount: {
      amount: lines.reduce(
        (sum, line) => sum + (line.amount as { amount: number }).amount,
        0
      ),
      currency_code: "USD"
    },
    vendor: { id: vendorId, name: "As named in Ramp" },
    purchase_order_id: remoteOrderId,
    line_items: lines,
    ...overrides
  });

  const ctx = (sync: Parameters<typeof f.pushOnly>[0] = {}) =>
    f.contextOn(f.db, {
      metadata: f.pushOnly(
        { pullOrderBills: true, pullPaidBills: true, ...sync },
        { billPaymentBankAccountId: f.account("bank") }
      )
    });
  return {
    ...f,
    orderId,
    remoteOrderId,
    orderLineOf,
    bill,
    sync: (sync?: Parameters<typeof f.pushOnly>[0]) =>
      syncRampOrderBills(ctx(sync), f.ramp, undefined, "quickbooks"),
    syncPayments: () => syncRampBillPayments(ctx(), f.ramp, undefined),
    providerContext: () => f.contextOn(f.db),
    ctx,
    invoices: () =>
      f.db
        .selectFrom("purchaseInvoice")
        .select(["id", "invoiceId", "status", "supplierId", "postingDate"])
        .where("companyId", "=", f.companyId)
        .orderBy("invoiceId")
        .execute(),
    lines: (invoiceId: string) =>
      f.db
        .selectFrom("purchaseInvoiceLine")
        .select([
          "invoiceLineType",
          "itemId",
          "accountId",
          "purchaseOrderId",
          "quantity",
          "supplierUnitPrice"
        ])
        .where("companyId", "=", f.companyId)
        .where("invoiceId", "=", invoiceId)
        .orderBy("sortOrder")
        .execute(),
    /** What Sync Activity says about bills. */
    activity: async () =>
      (
        await f.db
          .selectFrom("accountingSyncOperation")
          .select("errorMessage")
          .where("companyId", "=", f.companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "bill")
          .execute()
      ).map((row) => row.errorMessage),
    /** An account's balance, credits positive. */
    balance: async (name: Parameters<typeof f.account>[0]) => {
      const rows = await f.db
        .selectFrom("journalLine")
        .select("amount")
        .where("companyId", "=", f.companyId)
        .where("accountId", "=", f.account(name))
        .execute();
      return rows.reduce((sum, row) => sum + Number(row.amount), 0);
    },
    orderStatus: async () =>
      (
        await f.db
          .selectFrom("purchaseOrder")
          .select("status")
          .where("id", "=", orderId)
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).status,
    order: () =>
      f.db
        .selectFrom("purchaseOrderLine")
        .select("quantityInvoiced")
        .where("id", "=", orderLine.id)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
  };
}

describe("A bill matched to a Carbon purchase order", () => {
  test("posts an invoice on the order's lines and clears what was received", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    expect(await t.balance("grni")).toBe(100);
    api.bills = [t.bill()];

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    const [invoice] = await t.invoices();
    // The order's supplier, not one made from Ramp's spelling of the name.
    expect(invoice).toMatchObject({
      status: "Open",
      supplierId: t.supplierId,
      postingDate: t.today
    });
    expect(await t.lines(invoice!.id)).toEqual([
      {
        invoiceLineType: "Part",
        itemId: t.partId,
        accountId: null,
        purchaseOrderId: t.orderId,
        quantity: 10,
        supplierUnitPrice: 10
      }
    ]);
    expect(await t.balance("grni")).toBe(0);
    expect(await t.balance("payables")).toBe(100);
    expect(await t.orderStatus()).toBe("Completed");
    expect(api.confirmations()).toEqual([]);
  });

  test("a second run changes nothing", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];
    await t.sync();

    expect(await t.sync()).toMatchObject({
      created: 0,
      reconfirmed: 1,
      failed: 0
    });

    expect(await t.invoices()).toHaveLength(1);
    expect(await t.balance("payables")).toBe(100);
  });

  test("two bills split the order, and a third for more than is left is refused with the reason", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [
      t.bill([t.orderLineOf(40, 4)], { id: "bill-a", invoice_number: "A" }),
      t.bill([t.orderLineOf(60, 6)], { id: "bill-b", invoice_number: "B" }),
      t.bill([t.orderLineOf(10, 1)], { id: "bill-c", invoice_number: "C" })
    ];

    expect(await t.sync()).toMatchObject({ created: 2, failed: 1 });

    expect(await t.order()).toEqual({ quantityInvoiced: 10 });
    expect(await t.activity()).toEqual([
      "Cannot invoice a Completed purchase order"
    ]);
  });

  test("a freight line posts to the Carbon account its Ramp account is mapped to", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [
      t.bill([
        t.orderLineOf(100),
        {
          amount: usd(15),
          memo: "Freight",
          accounting_field_selections: codedTo("90", "Freight in")
        } as BillLine
      ])
    ];

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    const [invoice] = await t.invoices();
    expect((await t.lines(invoice!.id))[1]).toMatchObject({
      invoiceLineType: "G/L Account",
      accountId: t.account("supplies"),
      purchaseOrderId: null
    });
    expect(await t.balance("supplies")).toBe(15);
    expect(await t.balance("payables")).toBe(115);
  });

  test("a freight line whose account is not mapped is refused by name, and comes in once it is mapped", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [
      t.bill([
        t.orderLineOf(100),
        {
          amount: usd(15),
          accounting_field_selections: codedTo("91", "Customs duty")
        } as BillLine
      ])
    ];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
    expect(await t.invoices()).toEqual([]);
    expect(await t.activity()).toEqual([
      "A bill line is coded to Customs duty, which is not mapped to a Carbon account. Map it on the accounting integration's Accounts tab."
    ]);

    await t.mapping.link("account", t.account("scrap"), "quickbooks", "91");
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await t.activity()).toEqual([]);
  });

  test("a bill matched to the order but to none of its lines is refused", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    const line = t.orderLineOf(100);
    delete line.purchase_order_line_item_id;
    api.bills = [t.bill([line])];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.activity()).toEqual([
      "No line of this bill is matched to a line of PO-1. Match the lines in Ramp."
    ]);
  });

  test("a bill from another vendor than the order's supplier is refused", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [
      t.bill(undefined, { vendor: { id: "vendor-other", name: "Other Ltd" } })
    ];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.activity()).toEqual([
      "The bill's vendor Other Ltd is not the supplier of PO-1"
    ]);
  });

  test("an invoice entered by hand stays the only one, and its hand link is accepted", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    const id = crypto.randomUUID();
    api.bills = [t.bill(undefined, { id })];
    await t.sync();
    const [invoice] = await t.invoices();
    // As if a person had entered it: no mapping.
    await t.mapping.unlink("bill", invoice!.id, "ramp");

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
    expect(await t.invoices()).toHaveLength(1);

    await linkRampBillToInvoice(t.db, {
      companyId: t.companyId,
      userId: "system",
      invoiceId: invoice!.id,
      rampBill: id
    });
    expect(await t.sync()).toMatchObject({ reconfirmed: 1, failed: 0 });
    expect(await t.invoices()).toHaveLength(1);
    expect(await t.activity()).toEqual([]);
  });
});

describe("Bills that are not Carbon's", () => {
  test("a bill with no order, or with an order Carbon does not have, is left in Ramp without a word", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [
      t.bill(undefined, { id: "rent", purchase_order_id: null }),
      t.bill(undefined, { id: "other", purchase_order_id: "made-in-ramp" })
    ];

    expect(await t.sync()).toMatchObject({
      created: 0,
      reconfirmed: 0,
      failed: 0
    });

    expect(await t.invoices()).toEqual([]);
    expect(await t.activity()).toEqual([]);
  });

  test("a bill still in approval is not brought in", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill(undefined, { approval_status: "PENDING" })];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect(await t.invoices()).toEqual([]);
  });

  test("nothing is read until the switch is on", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];

    expect(await t.sync({ pullOrderBills: false })).toMatchObject({
      created: 0,
      failed: 0
    });

    expect(await t.invoices()).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  test("the seat holder's bill import never runs for this install", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];

    await syncRampBills(t.ctx(), t.ramp, undefined);

    expect(await t.invoices()).toEqual([]);
    expect(api.requests).toEqual([]);
  });
});

describe("A bill that changes after Carbon brought it in", () => {
  test("is voided and brought in again at its new amount", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];
    await t.sync();

    api.bills = [t.bill([t.orderLineOf(90)])];
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Voided",
      "Open"
    ]);
    expect(await t.balance("payables")).toBe(90);
    expect(await t.balance("grni")).toBe(0);
    expect(await t.order()).toEqual({ quantityInvoiced: 10 });
    expect(await t.sync()).toMatchObject({ created: 0, reconfirmed: 1 });
  });

  test("can change twice", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client);
    for (const amount of [100, 90, 95]) {
      api.bills = [t.bill([t.orderLineOf(amount)])];
      expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    }
    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Voided",
      "Voided",
      "Open"
    ]);
    expect(await t.balance("payables")).toBe(95);
  });

  test.for([
    ["archived", { archived_at: "2026-10-01T00:00:00Z" }],
    ["rejected", { approval_status: "REJECTED" }]
  ] as const)(
    "is voided when it is %s in Ramp",
    async ([, change], { db, client }) => {
      const t = await createReceivedOrder(db, client);
      api.bills = [t.bill()];
      await t.sync();

      api.bills = [t.bill(undefined, change)];
      expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

      expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
        "Voided"
      ]);
      expect(await t.balance("grni")).toBe(100);
      expect(await t.balance("payables")).toBe(0);
      expect(await t.orderStatus()).toBe("To Invoice");
      // Nothing more to ask Ramp about.
      const asked = api.requests.length;
      await t.sync();
      expect(api.requests.length).toBe(asked + 1);
    }
  );

  test("is voided when it is deleted in Ramp", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];
    await t.sync();

    api.bills = [];
    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Voided"
    ]);
  });

  test("keeps its invoice while it is in approval again", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];
    await t.sync();

    api.bills = [t.bill(undefined, { approval_status: "PENDING" })];
    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Open"
    ]);
  });

  test("is left to a person once Carbon recorded its payment", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    const paid = {
      status: "PAID",
      payment: {
        id: `payment-${t.prefix}`,
        amount: usd(100),
        payment_method: "ACH",
        payment_date: t.today
      }
    } as Partial<RampBill>;
    api.bills = [t.bill(undefined, paid)];
    await t.sync();
    expect(await t.syncPayments()).toMatchObject({ created: 1, failed: 0 });

    api.bills = [t.bill([t.orderLineOf(90)], paid)];
    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Open"
    ]);
    const [message] = await t.activity();
    expect(message).toMatch(
      /^This bill changed in Ramp\. Carbon could not void .*: .*payment/i
    );
  });

  test("a bill whose invoice was voided in Carbon is named, not brought in twice", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client);
    api.bills = [t.bill()];
    await t.sync();
    const [invoice] = await t.invoices();
    await t.db
      .updateTable("purchaseInvoice")
      .set({ status: "Voided" })
      .where("companyId", "=", t.companyId)
      .where("id", "=", invoice!.id)
      .execute();

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.invoices()).toHaveLength(1);
    expect(await t.activity()).toEqual([
      `${invoice!.invoiceId} for this bill was voided in Carbon, and Ramp still has the bill. Correct the bill in Ramp and Carbon brings it in again, or archive it there.`
    ]);
  });
});
