// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Bills paid in Ramp while another system holds its accounting connection:
// which are read, which account pays them, and what a reversal does. Ramp's
// API is the one fake.

import type { Database } from "@carbon/database";
import type { RampBill } from "@carbon/ee/ramp.server";
import { datetime } from "@carbon/utils/datetime";
import { syncRampBillPayments } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stampCutover, TIME_ZONE, unwrap } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import {
  draftSuppliesInvoice,
  paySupplierInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { createRamp, rampApi, storeRampSettings } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";
import {
  postPayment,
  postPurchaseInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

const cutoverIsToday = datetime.today(TIME_ZONE).day === 1;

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

/**
 * Two posted invoices of 60 that Ramp knows as bills, for one supplier,
 * posted today or, with `postedOn`, on the accounting cutover.
 */
async function createBilledInvoices(
  db: Db,
  client: SupabaseClient<Database>,
  { postedOn = "today" }: { postedOn?: "today" | "cutover" } = {}
) {
  const f = await createRamp(db, client);
  await stampCutover(f);
  await storeRampSettings(f, { syncMode: "push-only" });
  const postOnCutover = async (key: string) => {
    const invoiceId = await draftSuppliesInvoice(
      f,
      { dateIssued: f.cutoverDate },
      key
    );
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-purchase-invoice",
        { type: "post", invoiceId, postingDate: f.cutoverDate },
        postPurchaseInvoice
      )
    );
    return invoiceId;
  };
  const post =
    postedOn === "cutover"
      ? postOnCutover
      : (key: string) => postSuppliesInvoice(f, key);
  const invoiceIds = [await post("1"), await post("2")];
  const billIds = invoiceIds.map((id) => `bill-${id}`);
  for (const [index, id] of invoiceIds.entries()) {
    await f.mapping.link("bill", id, "ramp", billIds[index]!);
  }
  const paid = (
    index: 0 | 1,
    payment: Record<string, unknown> = {},
    overrides: Partial<RampBill> = {}
  ): RampBill =>
    ({
      id: billIds[index]!,
      status: "PAID",
      approval_status: "APPROVED",
      // What the other system's own export leaves behind.
      sync_status: "BILL_AND_PAYMENT_SYNCED",
      amount: usd(60),
      payment: {
        id: `payment-${f.prefix}-${index}`,
        amount: usd(60),
        payment_method: "ACH",
        payment_date: f.today,
        ...payment
      },
      ...overrides
    }) as RampBill;
  return {
    ...f,
    invoiceIds,
    paid,
    sync: (
      sync: Parameters<typeof f.pushOnly>[0] = { pullPaidBills: true },
      settings: Parameters<typeof f.pushOnly>[1] = {
        billPaymentBankAccountId: f.account("bank")
      }
    ) =>
      syncRampBillPayments(
        f.contextOn(f.db, { metadata: f.pushOnly(sync, settings) }),
        f.ramp,
        undefined
      ),
    balances: async () => {
      const rows = await f.db
        .selectFrom("purchaseInvoices")
        .select(["id", "balance"])
        .where("companyId", "=", f.companyId)
        .execute();
      return invoiceIds.map((id) =>
        Number(rows.find((row) => row.id === id)?.balance)
      );
    },
    payments: () =>
      f.db
        .selectFrom("payment")
        .select([
          "id",
          "paymentId",
          "status",
          "totalAmount",
          "bankAccount",
          "paymentDate"
        ])
        .where("companyId", "=", f.companyId)
        .orderBy("paymentId")
        .execute(),
    activity: async () =>
      (
        await f.db
          .selectFrom("accountingSyncOperation")
          .select("errorMessage")
          .where("companyId", "=", f.companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "billPayment")
          .execute()
      ).map((row) => row.errorMessage),
    voidInCarbon: async (paymentId: string) =>
      unwrap(
        await invokePosting(
          handlesOf(f.ctx),
          "post-payment",
          { type: "void", paymentId },
          postPayment
        )
      )
  };
}

describe("A bill paid in Ramp and already synced by the other system", () => {
  test("pays its Carbon invoice from the bill payment bank account, once", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0)];

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await t.sync()).toMatchObject({ created: 0, reconfirmed: 1 });

    expect(await t.payments()).toEqual([
      expect.objectContaining({
        status: "Posted",
        totalAmount: 60,
        bankAccount: t.account("bank")
      })
    ]);
    expect(await t.balances()).toEqual([0, 60]);
    expect(api.confirmations()).toEqual([]);
  });

  test("by card, pays its Carbon invoice from the card account and books no charge", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    await t.db
      .updateTable("account")
      .set({ accountType: "Credit Card" })
      .where("id", "=", t.cardAccountId)
      .execute();
    api.bills = [
      t.paid(0, {
        payment_method: "CARD",
        details: { transaction_ids: ["card-transaction"] }
      })
    ];
    const bank = { billPaymentBankAccountId: t.account("bank") };

    // A bank account alone does not say which card paid.
    expect(await t.sync({ pullPaidBills: true }, bank)).toMatchObject({
      created: 0
    });
    expect(await t.activity()).toEqual([
      expect.stringContaining("has no bill payment card account")
    ]);

    expect(
      await t.sync(
        { pullPaidBills: true },
        { ...bank, billPaymentCardAccountId: t.cardAccountId }
      )
    ).toMatchObject({ created: 1, failed: 0 });
    expect(await t.payments()).toEqual([
      expect.objectContaining({
        status: "Posted",
        totalAmount: 60,
        bankAccount: t.cardAccountId
      })
    ]);
    expect(await t.balances()).toEqual([0, 60]);
    expect(await t.activity()).toEqual([]);
    expect(
      await t.db
        .selectFrom("charge")
        .select("id")
        .where("companyId", "=", t.companyId)
        .execute()
    ).toEqual([]);
  });

  test("is not read while the switch is off: the listing is the one it always was", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    const listed: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === "/developer/v1/bills") listed.push(url.search);
      return api.fetch(input, init);
    });

    await t.sync({});

    expect(listed).toHaveLength(1);
    const query = new URLSearchParams(listed[0]);
    expect(query.get("sync_ready")).toBe("true");
    expect(query.get("sync_status")).toBe("BILL_SYNCED");
    expect(query.has("payment_status")).toBe(false);
  });

  test("a paid bill Carbon does not know is left alone without a word", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0, {}, { id: "rent" })];

    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    expect(await t.payments()).toEqual([]);
    expect(await t.activity()).toEqual([]);
  });

  test("with no bank account chosen, the bill is named and paid on a later run", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0)];

    expect(await t.sync({ pullPaidBills: true }, {})).toMatchObject({
      created: 0
    });
    expect(await t.activity()).toEqual([
      "Ramp paid this bill from a bank account, but the Ramp integration has no bill payment bank account. Set one in the Ramp settings."
    ]);

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await t.activity()).toEqual([]);
  });

  test("marked as paid by hand, is left to a person until Carbon has the payment", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0, { payment_method: "PAID_MANUALLY" })];

    await t.sync();
    expect(await t.payments()).toEqual([]);
    expect(await t.activity()).toEqual([
      expect.stringContaining("Record the payment of")
    ]);

    await paySupplierInvoice(t, {
      supplierId: t.supplierId,
      invoiceId: t.invoiceIds[0]!,
      amount: 60
    });
    await t.sync();
    expect(await t.activity()).toEqual([]);
  });

  test("one payment for two bills settles both, and is created once", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    const batch = { id: `payment-${t.prefix}-batch`, amount: usd(120) };
    api.bills = [t.paid(0, batch), t.paid(1, batch)];

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await t.sync()).toMatchObject({
      created: 0,
      reconfirmed: 1,
      failed: 0
    });

    expect(await t.payments()).toHaveLength(1);
    expect(await t.balances()).toEqual([0, 0]);
  });

  // Ramp posts the payment to the other system's ledger on the day it
  // completed; dated by its start, Carbon's payables and bank would differ
  // from that ledger whenever a payment runs over a month end. On the first
  // of a month the cutover is today, so the two days cannot differ.
  describe.skipIf(cutoverIsToday)(
    "is booked on the day Ramp completed it, not the day it started",
    () => {
      const dates = (t: { cutoverDate: string; today: string }) => ({
        started: { effective_date: `${t.cutoverDate}T00:00:00+00:00` },
        // 15:00 UTC is the same day in New York, the company's time zone.
        completed: { paid_at: `${t.today}T15:00:00+00:00` }
      });

      test("for one bill", async ({ db, client }) => {
        const t = await createBilledInvoices(db, client, {
          postedOn: "cutover"
        });
        const { started, completed } = dates(t);
        api.bills = [t.paid(0, started, completed)];

        expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
        expect((await t.payments()).map((row) => row.paymentDate)).toEqual([
          t.today
        ]);
      });

      test("for two bills paid together", async ({ db, client }) => {
        const t = await createBilledInvoices(db, client, {
          postedOn: "cutover"
        });
        const { started, completed } = dates(t);
        const batch = {
          id: `payment-${t.prefix}-batch`,
          amount: usd(120),
          ...started
        };
        api.bills = [t.paid(0, batch, completed), t.paid(1, batch, completed)];

        expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
        expect((await t.payments()).map((row) => row.paymentDate)).toEqual([
          t.today
        ]);
      });
    }
  );
});

describe("A payment Ramp took back", () => {
  test("is voided in Carbon, which reopens the invoice, and a new payment pays it", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0)];
    await t.sync();

    // The transfer was returned.
    api.bills = [t.paid(0, {}, { status: "OPEN", payment: null })];
    expect(await t.sync()).toMatchObject({
      created: 0,
      failed: 0,
      reversed: 1
    });
    expect((await t.payments()).map((payment) => payment.status)).toEqual([
      "Voided"
    ]);
    expect(await t.balances()).toEqual([60, 60]);
    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });

    api.bills = [t.paid(0, { id: `payment-${t.prefix}-again` })];
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect((await t.payments()).map((payment) => payment.status)).toEqual([
      "Voided",
      "Posted"
    ]);
    expect(await t.balances()).toEqual([0, 60]);
  });

  test("replaced in one step by another payment, is voided before the new one is recorded", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0)];
    await t.sync();

    api.bills = [t.paid(0, { id: `payment-${t.prefix}-new` })];
    expect(await t.sync()).toMatchObject({
      created: 1,
      failed: 0,
      reversed: 1
    });

    expect(await t.balances()).toEqual([0, 60]);
  });

  test("paid again under the same payment id, is recorded again", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0)];
    await t.sync();
    api.bills = [t.paid(0, {}, { status: "OPEN", payment: null })];
    await t.sync();

    api.bills = [t.paid(0)];
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    expect((await t.payments()).map((payment) => payment.status)).toEqual([
      "Posted"
    ]);
    expect(await t.balances()).toEqual([0, 60]);
  });

  test("for one of the two bills it paid, is left to a person", async ({
    db,
    client
  }) => {
    const t = await createBilledInvoices(db, client);
    const batch = { id: `payment-${t.prefix}-batch`, amount: usd(120) };
    api.bills = [t.paid(0, batch), t.paid(1, batch)];
    await t.sync();

    api.bills = [
      t.paid(0, {}, { status: "OPEN", payment: null }),
      t.paid(1, batch)
    ];
    expect(await t.sync()).toMatchObject({ failed: 1 });

    expect((await t.payments()).map((payment) => payment.status)).toEqual([
      "Posted"
    ]);
    expect((await t.activity())[0]).toMatch(/^Ramp took back part of PAY-/);
  });

  test("is left alone while the switch is off", async ({ db, client }) => {
    const t = await createBilledInvoices(db, client);
    api.bills = [t.paid(0)];
    await t.sync();

    api.bills = [];
    await t.sync({});

    expect((await t.payments()).map((payment) => payment.status)).toEqual([
      "Posted"
    ]);
  });
});

test("a payment voided in Carbon is not recorded again while Ramp shows it as paid", async ({
  db,
  client
}) => {
  const t = await createBilledInvoices(db, client);
  api.bills = [t.paid(0)];
  await t.sync();
  const [payment] = await t.payments();
  await t.voidInCarbon(payment!.id);

  expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

  expect((await t.payments()).map((row) => row.status)).toEqual(["Voided"]);
  expect(await t.activity()).toEqual([
    `Ramp shows this bill as paid, but its payment ${payment!.paymentId} was voided in Carbon. Record the payment again in Carbon if the void was a mistake.`
  ]);
});
