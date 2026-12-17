// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// What QuickBooks is sent for an invoice whose bill Ramp posted there. Ramp's
// and QuickBooks' HTTP APIs are the fakes; the receipt, the invoice, its void
// and the plan for each journal are the app's own.

import { ProviderID } from "@carbon/ee/accounting";
import { linkRampBillToInvoice, type RampBill } from "@carbon/ee/ramp.server";
import { qboProvider } from "@packages/ee/src/accounting/providers/provider-test-fixture";
import { drainSyncOperations } from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import { syncRampBillPayments } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import type { ReconcileRef } from "@packages/jobs/src/inngest/functions/integrations/reconcile";
import { reconcileEntities } from "@packages/jobs/src/inngest/functions/integrations/reconcile-executor";
import { loadIntegrationTopology } from "@packages/jobs/src/inngest/functions/integrations/topology";
import { USER } from "@tests/helpers/company";
import { rampApi, storeRampSettings } from "@tests/helpers/ramp";
import {
  type BillLine,
  codedTo,
  createReceivedOrder,
  usd
} from "@tests/helpers/ramp-order";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, vi } from "vitest";

type QboEntry = {
  PrivateNote?: string;
  Line: {
    Amount: number;
    Description?: string;
    JournalEntryLineDetail: {
      PostingType: "Debit" | "Credit";
      AccountRef: { value: string };
    };
  }[];
};

let api: ReturnType<typeof rampApi>;
/** Journal entries QuickBooks was sent. */
let entries: QboEntry[];
/** Everything else QuickBooks was asked to write. */
let otherWrites: string[];
/** Ramp's bills in QuickBooks, by their id there. */
let ledgerBills: Record<string, object>;

beforeEach(() => {
  api = rampApi();
  entries = [];
  otherWrites = [];
  ledgerBills = {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith("quickbooks.api.intuit.com"))
      return api.fetch(input, init);
    const billId = /\/bill\/([^/]+)$/.exec(url.pathname)?.[1];
    if (billId && (init?.method ?? "GET") === "GET") {
      const Bill = ledgerBills[billId];
      return Bill
        ? Response.json({ Bill })
        : Response.json(
            {
              Fault: {
                Error: [{ Message: "Object Not Found", code: "610" }],
                type: "ValidationFault"
              }
            },
            { status: 400 }
          );
    }
    if ((init?.method ?? "GET") === "GET")
      return Response.json({ QueryResponse: {} });
    if (!url.pathname.endsWith("/journalentry")) {
      otherWrites.push(url.pathname);
      return Response.json({});
    }
    entries.push(JSON.parse(String(init!.body)) as QboEntry);
    return Response.json({ JournalEntry: { Id: `je-${entries.length}` } });
  });
});
afterEach(() => vi.restoreAllMocks());

/** The entry's lines as [account, amount], debits positive. */
const booked = (entry: QboEntry | undefined) =>
  entry?.Line.map((line) => [
    line.JournalEntryLineDetail.AccountRef.value,
    line.JournalEntryLineDetail.PostingType === "Debit"
      ? line.Amount
      : -line.Amount
  ]);

/** A received order in Ramp and Carbon, and QuickBooks connected to Carbon. */
async function connected(
  args: Parameters<typeof createReceivedOrder>,
  { adjust = "true", provider = ProviderID.QUICKBOOKS as string } = {}
) {
  const t = await createReceivedOrder(...args);
  const { db, companyId } = t;
  const metadata = { settings: { syncEnabled: true } };
  await db
    .insertInto("companyIntegration")
    .values({
      id: provider,
      companyId,
      active: true,
      metadata: metadata as never,
      updatedBy: "system"
    })
    .execute();
  if (adjust) await storeRampSettings(t, { pushBillAdjustments: adjust });
  await t.mapping.link("account", t.account("inventory"), provider, "81");
  await t.mapping.link("account", t.account("payables"), provider, "33");

  let run = 0;
  const topology = () => loadIntegrationTopology(args[1], companyId);
  const reconcile = async (refs: ReconcileRef[]) =>
    reconcileEntities({
      client: args[1],
      database: db,
      companyId,
      providerId: provider,
      integrationMetadata: metadata,
      topology: await topology(),
      createdBy: USER,
      scope: `run-${++run}`,
      refs
    });
  /** Plan every posted journal not yet planned, as the event path does. */
  const plan = async () => {
    const journals = await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", companyId)
      .where("sourceType", "=", "Purchase Invoice")
      .where("status", "=", "Posted")
      .execute();
    return reconcile(
      journals.map(({ id }) => ({ entityType: "journalEntry", entityId: id }))
    );
  };
  const send = async () =>
    drainSyncOperations({
      client: args[1],
      database: db,
      companyId,
      integration: provider,
      provider: qboProvider({ companyId }),
      integrationMetadata: metadata,
      topology: await topology()
    });
  return {
    ...t,
    reconcile,
    plan,
    send,
    syncBills: () => t.sync({ pushBillAdjustments: adjust === "true" }),
    /** Ramp's bills come in, and what they posted goes to QuickBooks. */
    run: async () => {
      const bills = await t.sync({ pushBillAdjustments: adjust === "true" });
      await plan();
      await send();
      return bills;
    },
    operations: (entityType = "journalEntry") =>
      db
        .selectFrom("accountingSyncOperation")
        .select(["status", "errorCode", "errorMessage"])
        .where("companyId", "=", companyId)
        .where("integration", "=", provider)
        .where("entityType", "=", entityType)
        .orderBy("createdAt")
        .execute()
  };
}

test("a bill both sides book alike sends nothing, and says so", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [t.bill()];

  expect(await t.run()).toMatchObject({ created: 1, failed: 0 });

  expect(entries).toEqual([]);
  expect(otherWrites).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({
      status: "Skipped",
      errorMessage: expect.stringContaining("nothing to adjust")
    })
  ]);
});

test("a price above the order's moves from the coded account to stock", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [t.bill([t.orderLineOf(110)])];

  expect(await t.run()).toMatchObject({ created: 1, failed: 0 });

  expect(entries).toHaveLength(1);
  expect(booked(entries[0])).toEqual([
    ["81", 10],
    ["85", -10]
  ]);
  expect(otherWrites).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({ status: "Completed" })
  ]);
});

test("a bill coded to the wrong account is moved to received-not-invoiced", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [
    t.bill([
      {
        ...t.orderLineOf(100),
        // Not an account Carbon is mapped to.
        accounting_field_selections: codedTo("62", "Job materials")
      } as BillLine
    ])
  ];

  expect(await t.run()).toMatchObject({ created: 1, failed: 0 });

  expect(booked(entries[0])).toEqual([
    ["85", 100],
    ["62", -100]
  ]);
});

test("freight coded to the account Carbon posts it to sends nothing", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [
    t.bill([
      t.orderLineOf(100),
      {
        amount: usd(15),
        accounting_field_selections: codedTo("90", "Freight in")
      } as BillLine
    ])
  ];

  expect(await t.run()).toMatchObject({ created: 1, failed: 0 });

  expect(entries).toEqual([]);
});

test("a bill that changes is adjusted once for what it was, once back and once for what it is", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [t.bill([t.orderLineOf(110)])];
  await t.run();
  api.bills = [t.bill([t.orderLineOf(120)])];

  await t.run();

  expect(entries.map(booked)).toEqual([
    [
      ["81", 10],
      ["85", -10]
    ],
    expect.arrayContaining([
      ["81", -10],
      ["85", 10]
    ]),
    [
      ["81", 20],
      ["85", -20]
    ]
  ]);
});

test("a bill deleted in Ramp takes its adjustment back", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [t.bill([t.orderLineOf(110)])];
  await t.run();
  api.bills = [];

  await t.run();

  expect(entries).toHaveLength(2);
  const total = new Map<string, number>();
  for (const [account, amount] of entries.flatMap((e) => booked(e) ?? []))
    total.set(
      String(account),
      (total.get(String(account)) ?? 0) + Number(amount)
    );
  expect([...total.values()]).toEqual([0, 0]);
});

test("a second run sends nothing again", async ({ db, client }) => {
  const t = await connected([db, client, api]);
  api.bills = [t.bill([t.orderLineOf(110)])];
  await t.run();

  await t.run();

  expect(entries).toHaveLength(1);
});

test("an invoice linked by hand after it was recorded as excluded is adjusted", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  const id = crypto.randomUUID();
  api.bills = [t.bill([t.orderLineOf(110)], { id })];
  await t.syncBills();
  const [invoice] = await t.invoices();
  // As if a person had entered it: no mapping.
  await t.mapping.unlink("bill", invoice!.id, "ramp");
  await t.plan();
  expect(await t.operations()).toEqual([
    expect.objectContaining({ status: "Excluded", errorCode: "FAMILY_OFF" })
  ]);

  await linkRampBillToInvoice(t.db, {
    companyId: t.companyId,
    userId: USER,
    invoiceId: invoice!.id,
    rampBill: id
  });
  await t.run();

  expect(entries.map(booked)).toEqual([
    [
      ["81", 10],
      ["85", -10]
    ]
  ]);
});

test.for([
  ["the switch was never saved", undefined],
  ["the switch is off", "false"]
] as const)("nothing is sent while %s", async ([, adjust], { db, client }) => {
  const t = await connected([db, client, api], { adjust: adjust ?? "" });
  api.bills = [t.bill([t.orderLineOf(110)])];

  expect(await t.run()).toMatchObject({ created: 1 });

  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({ status: "Excluded", errorCode: "FAMILY_OFF" })
  ]);
});

test("a bill deleted in Ramp after the switch was turned off takes its adjustment back", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  api.bills = [t.bill([t.orderLineOf(110)])];
  await t.run();
  await storeRampSettings(t, { pushBillAdjustments: "false" });
  api.bills = [];

  await t.sync({ pushBillAdjustments: false });
  await t.plan();
  await t.send();

  expect(entries.map(booked)).toEqual([
    [
      ["81", 10],
      ["85", -10]
    ],
    [
      ["81", -10],
      ["85", 10]
    ]
  ]);
});

test("a bill deleted in Ramp while the switch was never on sends nothing", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api], { adjust: "" });
  api.bills = [t.bill([t.orderLineOf(110)])];
  await t.run();
  api.bills = [];

  await t.run();

  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({ status: "Excluded", errorCode: "FAMILY_OFF" }),
    expect.objectContaining({ status: "Excluded", errorCode: "FAMILY_OFF" })
  ]);
});

test("a line the bill leaves uncoded parks the adjustment with the reason", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  const line = t.orderLineOf(110);
  delete line.accounting_field_selections;
  api.bills = [t.bill([line])];

  await t.run();

  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({
      status: "Warning",
      errorMessage: expect.stringContaining("had no account")
    })
  ]);
});

/**
 * The order in euros, which Carbon converts at 1, and its bill of 100.
 * `sendBill` is Ramp putting the bill in QuickBooks.
 */
async function connectedInEuros(
  ...args: Parameters<typeof createReceivedOrder>
) {
  const t = await connected(args);
  await t.db
    .updateTable("purchaseOrder")
    .set({ currencyCode: "EUR" })
    .where("id", "=", t.orderId)
    .where("companyId", "=", t.companyId)
    .execute();
  await t.db
    .insertInto("exchangeRateOverride")
    .values({
      companyId: t.companyId,
      currencyCode: "EUR",
      rate: 1,
      createdBy: USER
    })
    .execute();
  await t.db
    .updateTable("accountDefault")
    .set({
      realizedExchangeGainAccount: t.account("sales-discount"),
      realizedExchangeLossAccount: t.account("adjustment-variance")
    })
    .where("companyId", "=", t.companyId)
    .execute();
  await t.mapping.link(
    "account",
    t.account("sales-discount"),
    "quickbooks",
    "70"
  );
  await t.mapping.link(
    "account",
    t.account("adjustment-variance"),
    "quickbooks",
    "71"
  );
  const euros = (amount: number) => ({
    amount: amount * 100,
    currency_code: "EUR"
  });
  const bill = t.bill(
    [{ ...t.orderLineOf(100), amount: euros(100) } as BillLine],
    { amount: euros(100) }
  );
  api.bills = [bill];
  return {
    ...t,
    /** Ramp puts the bill in QuickBooks, which then holds `amount` of it. */
    sendBill: (amount: number, currency: object = {}) => {
      ledgerBills["932"] = {
        Id: "932",
        ...currency,
        Line: [
          {
            Amount: amount,
            DetailType: "AccountBasedExpenseLineDetail",
            AccountBasedExpenseLineDetail: { AccountRef: { value: "85" } }
          }
        ]
      };
      api.bills = [{ ...bill, remote_id: "932" } as RampBill];
    }
  };
}

const IN_EUROS = { CurrencyRef: { value: "EUR" }, ExchangeRate: 1.034 };

test.for([
  ["in dollars at more than Carbon", [103.4], "71", 3.4],
  ["in dollars at less than Carbon", [98.6], "70", -1.4],
  ["in euros", [100, IN_EUROS], "71", 3.4]
] as const)(
  "a foreign bill that is in QuickBooks %s",
  async ([, [inBooks, currency], account, amount], { db, client }) => {
    const t = await connectedInEuros(db, client, api);
    t.sendBill(inBooks, currency);

    expect(await t.run()).toMatchObject({ created: 1, failed: 0 });

    expect(entries).toHaveLength(1);
    expect(booked(entries[0])).toEqual([
      ["85", -amount],
      [account, amount]
    ]);
  }
);

test("a foreign bill that is not in QuickBooks yet is adjusted after it arrives", async ({
  db,
  client
}) => {
  const t = await connectedInEuros(db, client, api);

  expect(await t.run()).toMatchObject({ created: 1, failed: 0 });
  await t.run();
  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({
      status: "Warning",
      errorMessage: expect.stringContaining("is not in QuickBooks Online yet")
    })
  ]);

  t.sendBill(103.4);
  await t.run();
  expect(entries).toHaveLength(1);
  expect(booked(entries[0])).toEqual([
    ["85", -3.4],
    ["71", 3.4]
  ]);
  await t.run();
  expect(entries).toHaveLength(1);
});

test("a foreign bill QuickBooks holds at an old amount waits for the new one", async ({
  db,
  client
}) => {
  const t = await connectedInEuros(db, client, api);
  t.sendBill(10.34);

  await t.run();
  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({
      status: "Warning",
      errorMessage: expect.stringContaining("10.34")
    })
  ]);

  t.sendBill(103.4);
  await t.run();
  expect(entries).toHaveLength(1);
});

// 95 euros is 98.23 dollars, close enough to Carbon's 100 to pass for a rate.
test("a foreign bill QuickBooks holds in euros before an edit waits for the edit", async ({
  db,
  client
}) => {
  const t = await connectedInEuros(db, client, api);
  t.sendBill(95, IN_EUROS);

  await t.run();
  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({
      status: "Warning",
      errorCode: "DEPENDENCY_FAILED"
    })
  ]);

  t.sendBill(100, IN_EUROS);
  await t.run();
  expect(entries).toHaveLength(1);
});

test("a foreign bill whose tax QuickBooks books outside its lines parks with the reason", async ({
  db,
  client
}) => {
  const t = await connectedInEuros(db, client, api);
  t.sendBill(80, {
    ...IN_EUROS,
    GlobalTaxCalculation: "TaxExcluded",
    TxnTaxDetail: { TotalTax: 20, TaxLine: [] },
    TotalAmt: 100
  });

  await t.run();

  expect(entries).toEqual([]);
  expect(await t.operations()).toEqual([
    expect.objectContaining({
      status: "Warning",
      errorCode: "UNMAPPED_ACCOUNTS",
      errorMessage: expect.stringContaining("tax outside its lines")
    })
  ]);
});

test("a deleted foreign bill gives back what was sent, though QuickBooks no longer has it", async ({
  db,
  client
}) => {
  const t = await connectedInEuros(db, client, api);
  t.sendBill(103.4);
  await t.run();

  api.bills = [];
  ledgerBills = {};
  await t.run();

  expect(entries).toHaveLength(2);
  expect(booked(entries[1])).toEqual([
    ["85", 3.4],
    ["71", -3.4]
  ]);
});

test("a foreign bill deleted before it reached QuickBooks is never adjusted", async ({
  db,
  client
}) => {
  const t = await connectedInEuros(db, client, api);
  await t.run();

  api.bills = [];
  await t.run();
  await t.run();

  expect(entries).toEqual([]);
  expect((await t.operations()).map(({ status }) => status)).toEqual([
    "Skipped",
    "Skipped"
  ]);
});

test("the payment of a bill Ramp posted is not sent, and a retry does not send the bill", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api]);
  const bill = t.bill();
  api.bills = [bill];
  await t.run();
  api.bills = [
    {
      ...bill,
      status: "PAID",
      payment: {
        id: `payment-${t.prefix}`,
        amount: usd(100),
        payment_method: "ACH",
        payment_date: t.today
      }
    } as RampBill
  ];
  const paid = await syncRampBillPayments(
    t.contextOn(db, {
      metadata: t.pushOnly(
        { pullPaidBills: true },
        { billPaymentBankAccountId: t.account("bank") }
      )
    }),
    t.ramp,
    undefined
  );
  expect(paid).toMatchObject({ created: 1, failed: 0 });
  const { id: paymentId } = await db
    .selectFrom("payment")
    .select("id")
    .where("companyId", "=", t.companyId)
    .where("status", "=", "Posted")
    .executeTakeFirstOrThrow();

  expect(
    await t.reconcile([{ entityType: "payment", entityId: paymentId }])
  ).toMatchObject({ enqueued: 0, nothing: 1 });

  // A row left from before another system took payables over.
  await db
    .insertInto("accountingSyncOperation")
    .values({
      companyId: t.companyId,
      integration: ProviderID.QUICKBOOKS,
      entityType: "payment",
      entityId: paymentId,
      direction: "push-to-accounting",
      trigger: "manual",
      status: "Pending",
      idempotencyKey: `retry-${paymentId}`,
      createdBy: USER
    })
    .execute();
  await t.send();

  expect(otherWrites).toEqual([]);
  expect(await t.operations("payment")).toEqual([
    {
      status: "Warning",
      errorCode: "UNSYNCED_DOCUMENT",
      errorMessage: expect.stringContaining("another connected system posts it")
    }
  ]);
});

test("another accounting provider is not sent the adjustment", async ({
  db,
  client
}) => {
  const t = await connected([db, client, api], { provider: ProviderID.XERO });
  api.bills = [t.bill([t.orderLineOf(110)])];
  await t.syncBills();

  await t.plan();

  expect(await t.operations()).toEqual([
    expect.objectContaining({ status: "Excluded", errorCode: "FAMILY_OFF" })
  ]);
});
