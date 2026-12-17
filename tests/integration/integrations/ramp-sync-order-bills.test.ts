// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Bills for Carbon's purchase orders while another system holds Ramp's
// accounting connection. Ramp's API is the one fake; receipts, invoices and
// voids post through the app.

import { linkRampBillToInvoice, type RampBill } from "@carbon/ee/ramp.server";
import { syncRampBills } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import { withRefusedWrites } from "@tests/helpers/database";
import { rampApi } from "@tests/helpers/ramp";
import {
  type BillLine,
  codedTo,
  createReceivedOrder,
  usd
} from "@tests/helpers/ramp-order";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

describe("A bill matched to a Carbon purchase order", () => {
  test("posts an invoice on the order's lines and clears what was received", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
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

  test("puts the bill's file where the invoice's Files card lists it", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
    const url = "https://files.ramp.test/invoice.pdf?signature=s";
    api.files.set(url, "x".repeat(2048));
    api.bills = [t.bill(undefined, { invoice_urls: [url] })];

    await t.sync();

    const [invoice] = await t.invoices();
    const { supplierInteractionId } = await t.db
      .selectFrom("purchaseInvoice")
      .select("supplierInteractionId")
      .where("id", "=", invoice!.id)
      .where("companyId", "=", t.companyId)
      .executeTakeFirstOrThrow();
    const path = `${t.companyId}/supplier-interaction/${supplierInteractionId}/invoice.pdf`;
    expect(api.uploads).toEqual([`${t.companyId}/${path}`]);
    expect(
      await t.db
        .selectFrom("document")
        .select(["path", "size", "sourceDocument", "sourceDocumentId"])
        .where("companyId", "=", t.companyId)
        .execute()
    ).toEqual([
      {
        path,
        size: 2,
        sourceDocument: "Purchase Invoice",
        sourceDocumentId: invoice!.id
      }
    ]);
  });

  // An order for a supplier with no currency stores none.
  test("posts for an order in the company's own currency that names none", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
    await t.db
      .updateTable("purchaseOrder")
      .set({ currencyCode: null })
      .where("id", "=", t.orderId)
      .where("companyId", "=", t.companyId)
      .execute();
    api.bills = [t.bill()];

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
  });

  test("a second run changes nothing", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
    api.bills = [
      t.bill([t.orderLineOf(40, 4)], { id: "bill-a", invoice_number: "A" }),
      t.bill([t.orderLineOf(60, 6)], { id: "bill-b", invoice_number: "B" }),
      t.bill([t.orderLineOf(10, 1)], { id: "bill-c", invoice_number: "C" })
    ];

    expect(await t.sync()).toMatchObject({ created: 2, failed: 1 });

    expect(await t.order()).toEqual({ quantityInvoiced: 10 });
    expect(await t.activity()).toEqual([
      "Bill C from As named in Ramp: Cannot invoice a Completed purchase order"
    ]);
  });

  test.for([
    [110, { quantity: 10, supplierUnitPrice: 11 }, "Completed"],
    [80, { quantity: 8, supplierUnitPrice: 10 }, "To Invoice"]
  ] as const)(
    "a line of %i with no quantity bills the order's units it pays for",
    async ([amount, line, status], { db, client }) => {
      const t = await createReceivedOrder(db, client, api);
      api.bills = [t.bill([t.orderLineOf(amount, null)])];

      expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

      const [invoice] = await t.invoices();
      expect((await t.lines(invoice!.id))[0]).toMatchObject(line);
      expect(await t.order()).toEqual({ quantityInvoiced: line.quantity });
      expect(await t.orderStatus()).toBe(status);
    }
  );

  test("a freight line posts to the Carbon account its Ramp account is mapped to", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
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
      "Bill INV-7 from As named in Ramp: A bill line is coded to Customs duty, which is not mapped to a Carbon account. Map it on the accounting integration's Accounts tab."
    ]);

    await t.mapping.link("account", t.account("scrap"), "quickbooks", "91");
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await t.activity()).toEqual([]);
  });

  test("a freight line is refused when Ramp's accounting connection is another system", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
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

    expect(
      await t.sync(undefined, { accountingConnectionProvider: "Xero" })
    ).toMatchObject({ created: 0, failed: 1 });

    expect(await t.invoices()).toEqual([]);
    expect(await t.activity()).toEqual([
      "Bill INV-7 from As named in Ramp: A bill line is coded to Freight in, and Ramp's accounting connection is not an accounting integration in Carbon, so Carbon cannot read the account. Match the line to an order line in Ramp."
    ]);
  });

  test("a bill matched to the order but to none of its lines is refused", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
    const line = t.orderLineOf(100);
    delete line.purchase_order_line_item_id;
    api.bills = [t.bill([line])];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.activity()).toEqual([
      "Bill INV-7 from As named in Ramp: No line of this bill is matched to a line of PO-1. Match the lines in Ramp."
    ]);
  });

  test("a bill from another vendor than the order's supplier is refused", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
    api.bills = [
      t.bill(undefined, { vendor: { id: "vendor-other", name: "Other Ltd" } })
    ];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.activity()).toEqual([
      "Bill INV-7 from Other Ltd: The bill's vendor Other Ltd is not the supplier of PO-1"
    ]);
  });

  test("an invoice entered by hand stays the only one, and its hand link is accepted", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
    api.bills = [t.bill(undefined, { approval_status: "PENDING" })];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect(await t.invoices()).toEqual([]);
  });

  test("nothing is read until the switch is on", async ({ db, client }) => {
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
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
    // Ramp answers a deleted bill with archived_at and a payment without an id.
    [
      "archived",
      {
        archived_at: "2026-10-01T00:00:00Z",
        payment: { id: null, payment_method: "PAID_MANUALLY" }
      }
    ],
    ["rejected", { approval_status: "REJECTED" }]
  ] as const)(
    "is voided when it is %s in Ramp",
    async ([, change], { db, client }) => {
      const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
    api.bills = [t.bill()];
    await t.sync();

    api.bills = [];
    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Voided"
    ]);
  });

  test("leaves no trace when it is deleted before its invoice could post", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
    api.bills = [t.bill()];
    await withRefusedWrites(
      db,
      "journal",
      sql`"companyId" = ${sql.lit(t.companyId)}`,
      async () => {
        expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
      }
    );
    const [draft] = await t.invoices();
    expect(draft).toMatchObject({ status: "Draft" });
    const { supplierInteractionId } = await t.db
      .selectFrom("purchaseInvoice")
      .select("supplierInteractionId")
      .where("id", "=", draft!.id)
      .where("companyId", "=", t.companyId)
      .executeTakeFirstOrThrow();

    api.bills = [];
    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect(await t.invoices()).toEqual([]);
    expect(
      await t.db
        .selectFrom("supplierInteraction")
        .select("id")
        .where("id", "=", supplierInteractionId)
        .where("companyId", "=", t.companyId)
        .execute()
    ).toEqual([]);
  });

  test("keeps its invoice when Ramp answers for it in a form Carbon cannot read, and the rest still sync", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
    api.bills = [t.bill(undefined, { invoice_number: "A" })];
    await t.sync();

    const unreadable = t.bill(undefined, {
      invoice_number: "A",
      vendor: "not a vendor" as unknown as RampBill["vendor"]
    });
    api.bills = [unreadable];
    const result = await t.sync();

    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(result.error).toBeUndefined();
    expect((await t.invoices()).map((invoice) => invoice.status)).toEqual([
      "Open"
    ]);
    expect(await t.activity()).toEqual([
      expect.stringContaining("Carbon cannot read Ramp's answer for this bill")
    ]);
  });

  test.for(["deleted", "lowered"] as const)(
    "gives its quantity back when it is %s, before the bill that takes it",
    async (change, { db, client }) => {
      const t = await createReceivedOrder(db, client, api);
      api.bills = [t.bill()];
      await t.sync();

      const left = change === "deleted" ? 0 : 4;
      const next = t.bill([t.orderLineOf((10 - left) * 10, 10 - left)], {
        id: "bill-next",
        invoice_number: "NEXT"
      });
      // Ramp lists the newest bill first.
      api.bills = left ? [next, t.bill([t.orderLineOf(40, 4)])] : [next];

      expect(await t.sync()).toMatchObject({ failed: 0 });
      expect(await t.balance("grni")).toBe(0);
      expect(await t.balance("payables")).toBe(100);
    }
  );

  test("keeps its invoice while it is in approval again", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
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
    const t = await createReceivedOrder(db, client, api);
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
      /^Bill INV-7 .*: This bill changed in Ramp\. Carbon could not void .*: .*payment/i
    );
  });

  test("a bill whose invoice was voided in Carbon is named, not brought in twice", async ({
    db,
    client
  }) => {
    const t = await createReceivedOrder(db, client, api);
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
      `Bill INV-7 from As named in Ramp: ${invoice!.invoiceId} for this bill was voided in Carbon, and Ramp still has the bill. Correct the bill in Ramp and Carbon brings it in again, or archive it there.`
    ]);
  });
});
