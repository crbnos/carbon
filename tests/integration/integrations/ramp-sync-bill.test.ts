// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Ramp bills into purchase invoices: staging, resuming and the post behind it.
// Ramp's API is the one fake; the post is the app's own.

import type { Database } from "@carbon/database";
import { createPaymentRequest } from "@carbon/database/payment-requests";
import {
  getRampBillLinkOptions,
  linkRampBillToInvoice,
  RAMP_BILL_LINK_UNCONFIRMED,
  type RampBill,
  unlinkRampBillFromInvoice
} from "@carbon/ee/ramp.server";
import { buildIntegrationTopology } from "@carbon/ee/sync";
import { datetime } from "@carbon/utils/datetime";
import { drainSyncOperations } from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import {
  syncRampBillPayments,
  syncRampBills
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import {
  type RampBillDraft,
  stageOrResumeRampBill
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill-stage";
import { resolveSyncProvider } from "@packages/jobs/src/inngest/functions/integrations/sync-provider";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  stampCutover,
  TIME_ZONE,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { type Db, withRefusedWrites } from "@tests/helpers/database";
import { loseNextOutcome, rampApi, createRamp } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, vi } from "vitest";
import { changePurchaseInvoicePostingDate } from "~/modules/invoicing/invoicing.service";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

const BILL_SYNC = "BILL_SYNC";

/** One coded bill of 100 USD in Ramp, and the Draft it stages. */
async function createBill(db: Db, client: SupabaseClient<Database>) {
  const f = await createRamp(db, client);
  const token = `RAMP-BILL-TEST-${crypto.randomUUID()}`;
  const supplierName = `${f.prefix} supplier`;
  const bill: RampBill = {
    id: token,
    invoice_number: token,
    issued_at: "2026-09-10",
    due_at: "2026-09-11",
    currency_code: "USD",
    amount: { amount: 10000, currency_code: "USD" },
    vendor: { name: supplierName },
    line_items: [
      {
        amount: { amount: 10000, currency_code: "USD" },
        memo: token,
        accounting_field_selections: [
          {
            external_id: f.expenseAccountId,
            category_info: { type: "GL_ACCOUNT" }
          }
        ]
      }
    ]
  };
  api.bills = [bill];
  const args: RampBillDraft = {
    companyId: f.companyId,
    sourceId: token,
    supplierId: f.supplierId,
    supplierReference: token,
    currencyCode: "USD",
    exchangeRate: 1,
    decimals: 2,
    totalAmount: 100,
    dateIssued: "2026-09-10",
    dateDue: "2026-09-11",
    lines: [
      {
        accountId: f.expenseAccountId,
        costCenterId: null,
        projectId: null,
        amount: 100,
        description: token
      }
    ]
  };
  const ctx = f.contextOn(f.db);
  return {
    ...f,
    token,
    bill,
    args,
    ctx,
    sync: () => syncRampBills(ctx, f.ramp, undefined),
    mappedInvoice: () => f.mapping.getEntityId("ramp", token, "bill"),
    invoices: () =>
      f.db
        .selectFrom("purchaseInvoice")
        .select(["id", "status"])
        .where("companyId", "=", f.companyId)
        .execute(),
    setStatus: (id: string, status: "Pending" | "Voided" | "Open") =>
      seedBatch(f, (trx) =>
        trx
          .updateTable("purchaseInvoice")
          .set({ status })
          .where("companyId", "=", f.companyId)
          .where("id", "=", id)
          .execute()
      )
  };
}

type BillFixture = Awaited<ReturnType<typeof createBill>>;

/** Ramp pays the bill in full by ACH on `paymentDate`, and its payments sync. */
function syncPaidInRamp(
  t: BillFixture,
  paymentDate: string,
  bill: Partial<RampBill> = {}
) {
  api.bills = [
    {
      ...t.bill,
      ...bill,
      status: "PAID",
      payment: {
        id: `payment-${t.bill.id}`,
        amount: t.bill.amount,
        payment_method: "ACH",
        payment_date: paymentDate
      }
    } as RampBill
  ];
  return syncRampBillPayments(
    t.contextOn(t.db, {
      metadata: {
        ...t.ctx.metadata,
        statementBankAccountId: t.account("bank")
      }
    }),
    t.ramp,
    undefined
  );
}

/** A purchase order of two lines of 10 at 20, known to Ramp, that the bill
 *  covers 5 of. */
async function orderBilled(t: BillFixture) {
  const { db, companyId, supplierId, bill, token } = t;
  const interaction = await db
    .insertInto("supplierInteraction")
    .values({ companyId, supplierId })
    .returning("id")
    .executeTakeFirstOrThrow();
  const po = await db
    .insertInto("purchaseOrder")
    .values({
      companyId,
      createdBy: USER,
      purchaseOrderId: token,
      supplierId,
      supplierInteractionId: interaction.id,
      currencyCode: "USD",
      status: "To Receive and Invoice"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // Every order made in the app has its delivery row.
  await db
    .insertInto("purchaseOrderDelivery")
    .values({ id: po.id, companyId, deliveryDate: "2026-09-12" })
    .execute();
  const poLines = await db
    .insertInto("purchaseOrderLine")
    .values(
      [1, 2].map((index) => ({
        companyId,
        createdBy: USER,
        purchaseOrderId: po.id,
        purchaseOrderLineType: "G/L Account" as const,
        purchaseQuantity: 10,
        supplierUnitPrice: 20,
        accountId: t.expenseAccountId,
        sortOrder: index
      }))
    )
    .returning("id")
    .execute();
  const remotePoId = `po-${token}`;
  await t.mapping.link("purchaseOrder", po.id, "ramp", remotePoId);
  bill.purchase_order_id = remotePoId;
  bill.line_items![0]!.purchase_order_line_item_id = "remote-line-1";
  api.purchaseOrders.set(remotePoId, {
    line_items: [{ id: "remote-line-1", external_id: poLines[0]!.id }]
  });
  return { po, poLines, remotePoId };
}

describe("Ramp bill staging (Postgres)", () => {
  test("keeps one mapped Draft after a posting failure, retries that same Draft, and posts it once", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { token, companyId } = bill;
    await withRefusedWrites(
      db,
      "journal",
      sql`"companyId" = ${sql.lit(companyId)}`,
      async () => {
        for (let run = 0; run < 2; run++) {
          expect(await bill.sync()).toMatchObject({ created: 0, failed: 1 });
        }
      }
    );
    const invoices = await bill.invoices();
    expect(invoices).toEqual([{ id: expect.any(String), status: "Draft" }]);
    const { id } = invoices[0]!;
    expect(await bill.mappedInvoice()).toBe(id);
    expect(await bill.journalsOf(id)).toEqual([]);

    expect(await bill.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await bill.invoices()).toEqual([{ id, status: "Open" }]);
    expect(await bill.journalsOf(id)).toHaveLength(1);
    expect(api.confirmations()).toEqual([
      ...[1, 2].map(() =>
        expect.objectContaining({
          sync_type: BILL_SYNC,
          failed_syncs: [expect.objectContaining({ id: token })]
        })
      ),
      expect.objectContaining({
        sync_type: BILL_SYNC,
        successful_syncs: [expect.objectContaining({ id: token })]
      })
    ]);
  });

  test("converges simultaneous deliveries of one source bill to one mapped invoice, posted once", async ({
    client,
    connect,
    db
  }) => {
    const pooled = await connect({ maxConnections: 4 });
    const bill = await createBill(db, client);
    const ctx = bill.contextOn(pooled);
    await Promise.all([
      syncRampBills(ctx, bill.ramp, undefined),
      syncRampBills(ctx, bill.ramp, undefined)
    ]);
    const invoices = await bill.invoices();
    expect(invoices).toEqual([{ id: expect.any(String), status: "Open" }]);
    expect(await bill.mappedInvoice()).toBe(invoices[0]!.id);
    expect(await bill.journalsOf(invoices[0]!.id)).toHaveLength(1);
  });

  test("rolls back the header, interaction, delivery and lines when the final mapping write fails", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { args, token, companyId, supplierId } = bill;
    await withRefusedWrites(
      db,
      "externalIntegrationMapping",
      sql`"externalId" = ${sql.lit(token)}`,
      () =>
        expect(stageOrResumeRampBill(db, args)).rejects.toMatchObject({
          code: "44000"
        })
    );
    expect(await bill.invoices()).toEqual([]);
    expect(
      await db
        .selectFrom("supplierInteraction")
        .select("id")
        .where("companyId", "=", companyId)
        .where("supplierId", "=", supplierId)
        .execute()
    ).toEqual([]);
    for (const table of [
      "purchaseInvoiceDelivery",
      "purchaseInvoiceLine"
    ] as const) {
      expect(
        await db
          .selectFrom(table)
          .select("id")
          .where("companyId", "=", companyId)
          .execute()
      ).toEqual([]);
    }
    expect(await bill.mappedInvoice()).toBeNull();
  });

  test("resumes a committed Draft after a crash and confirms only after an observed post", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const staged = await stageOrResumeRampBill(bill.db, bill.args); // crash before posting
    loseNextOutcome("post-purchase-invoice");
    expect(await bill.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(api.confirmations()).toEqual([
      expect.objectContaining({
        sync_type: BILL_SYNC,
        successful_syncs: [expect.objectContaining({ id: bill.token })]
      })
    ]);
    expect(api.confirmations()[0]).not.toHaveProperty("failed_syncs");
    expect(await bill.mappedInvoice()).toBe(staged.invoiceRowId);
    expect(await bill.journalsOf(staged.invoiceRowId)).toHaveLength(1);
  });

  for (const status of ["Pending", "Voided"] as const) {
    test(`never posts or confirms a mapped ${status} invoice`, async ({
      db,
      client
    }) => {
      const bill = await createBill(db, client);
      const staged = await stageOrResumeRampBill(bill.db, bill.args);
      await bill.setStatus(staged.invoiceRowId, status);
      expect(await bill.sync()).toMatchObject({
        created: 0,
        reconfirmed: 0,
        failed: 1
      });
      expect(api.confirmations()).toEqual([
        expect.objectContaining({
          failed_syncs: [expect.objectContaining({ id: bill.token })]
        })
      ]);
      expect(api.confirmations()[0]).not.toHaveProperty("successful_syncs");
      expect(await bill.invoices()).toEqual([
        { id: staged.invoiceRowId, status }
      ]);
      expect(await bill.journalsOf(staged.invoiceRowId)).toEqual([]);
    });
  }

  test("adopts one exact legacy system Draft without changing its source mapping on collision", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { args, mapping } = bill;
    const staged = await stageOrResumeRampBill(db, args);
    await mapping.unlink("bill", staged.invoiceRowId, "ramp");
    expect((await stageOrResumeRampBill(db, args)).invoiceRowId).toBe(
      staged.invoiceRowId
    );
    await expect(
      stageOrResumeRampBill(db, {
        ...args,
        sourceId: `${args.sourceId}-other`
      })
    ).rejects.toThrow("different Ramp bill");
    expect(await bill.mappedInvoice()).toBe(staged.invoiceRowId);
  });

  test("uses Ramp-covered PO amounts, removes uncovered PO lines and adds an exactly coded adjustment", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { po, poLines } = await orderBilled(bill);
    bill.bill.amount = { amount: 10500, currency_code: "USD" };
    expect(await bill.sync()).toMatchObject({ created: 1, failed: 0 });
    const id = await bill.mappedInvoice();
    const lines = await bill.db
      .selectFrom("purchaseInvoiceLine")
      .selectAll()
      .where("companyId", "=", bill.companyId)
      .where("invoiceId", "=", id!)
      .orderBy("sortOrder")
      .execute();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      purchaseOrderId: po.id,
      purchaseOrderLineId: poLines[0]!.id,
      quantity: 5,
      supplierUnitPrice: 20
    });
    expect(lines[1]).toMatchObject({
      purchaseOrderId: null,
      purchaseOrderLineId: null,
      accountId: bill.expenseAccountId,
      quantity: 1,
      supplierUnitPrice: 5
    });
  });

  test("posts multi-PO bills standalone with a memo, posting only that bill", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { remotePoId } = await orderBilled(bill);
    bill.bill.purchase_order_ids = [remotePoId, "another-po"];
    expect(await bill.sync()).toMatchObject({ created: 1, failed: 0 });
    const id = await bill.mappedInvoice();
    const invoice = await bill.db
      .selectFrom("purchaseInvoice")
      .select("internalNotes")
      .where("companyId", "=", bill.companyId)
      .where("id", "=", id!)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(invoice.internalNotes)).toContain(
      "posted standalone"
    );
    const lines = await bill.db
      .selectFrom("purchaseInvoiceLine")
      .select("purchaseOrderId")
      .where("companyId", "=", bill.companyId)
      .where("invoiceId", "=", id!)
      .execute();
    expect(lines).toEqual([{ purchaseOrderId: null }]);
    expect(
      api.requests.filter((request) => request.path.includes("purchase-orders"))
    ).toEqual([]);
    expect(await bill.invoices()).toEqual([{ id, status: "Open" }]);
  });

  test("resumes a bill Carbon pushed without a supplier reference, which Ramp names by Carbon's invoice number", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const staged = await stageOrResumeRampBill(bill.db, bill.args);
    const invoice = await seedBatch(bill, (trx) =>
      trx
        .updateTable("purchaseInvoice")
        .set({ supplierReference: null })
        .where("companyId", "=", bill.companyId)
        .where("id", "=", staged.invoiceRowId)
        .returning("invoiceId")
        .executeTakeFirstOrThrow()
    );

    const resumed = await stageOrResumeRampBill(bill.db, {
      ...bill.args,
      supplierReference: invoice.invoiceId
    });

    expect(resumed.invoiceRowId).toBe(staged.invoiceRowId);
    await expect(
      stageOrResumeRampBill(bill.db, {
        ...bill.args,
        supplierReference: "Another invoice"
      })
    ).rejects.toThrow("identity or currency does not match");
  });

  test("does not adopt an unrelated Draft just because it references the same PO", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { po, poLines } = await orderBilled(bill);
    const { args } = bill;
    const unrelated = await stageOrResumeRampBill(bill.db, {
      ...args,
      sourceId: `${args.sourceId}-unrelated`,
      supplierReference: "Other supplier reference",
      purchaseOrderId: po.id,
      lines: [{ ...args.lines[0]!, purchaseOrderLineId: poLines[1]!.id }]
    });
    await bill.sync();
    expect(await bill.mappedInvoice()).toEqual(expect.any(String));
    expect(await bill.mappedInvoice()).not.toBe(unrelated.invoiceRowId);
    const preserved = await bill.db
      .selectFrom("purchaseInvoice")
      .select(["supplierReference", "status"])
      .where("companyId", "=", bill.companyId)
      .where("id", "=", unrelated.invoiceRowId)
      .executeTakeFirstOrThrow();
    expect(preserved).toEqual({
      supplierReference: "Other supplier reference",
      status: "Draft"
    });
  });

  test("rejects an incomplete legacy Draft instead of creating or confirming another invoice", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const staged = await stageOrResumeRampBill(bill.db, bill.args);
    await bill.mapping.unlink("bill", staged.invoiceRowId, "ramp");
    await bill.db
      .deleteFrom("purchaseInvoiceDelivery")
      .where("companyId", "=", bill.companyId)
      .where("id", "=", staged.invoiceRowId)
      .execute();
    expect(await bill.sync()).toMatchObject({
      created: 0,
      reconfirmed: 0,
      failed: 1
    });
    expect(await bill.mappedInvoice()).toBeNull();
    expect(await bill.invoices()).toEqual([
      { id: staged.invoiceRowId, status: "Draft" }
    ]);
    expect(await bill.journalsOf(staged.invoiceRowId)).toEqual([]);
    expect(api.confirmations()[0]).not.toHaveProperty("successful_syncs");
  });

  test("refuses ambiguous matching legacy Drafts", async ({ db, client }) => {
    const bill = await createBill(db, client);
    const { args, mapping } = bill;
    const first = await stageOrResumeRampBill(db, args);
    const second = await stageOrResumeRampBill(db, {
      ...args,
      sourceId: `${args.sourceId}-second`,
      supplierReference: "Initially distinct"
    });
    await mapping.unlink("bill", first.invoiceRowId, "ramp");
    await mapping.unlink("bill", second.invoiceRowId, "ramp");
    await db
      .updateTable("purchaseInvoice")
      .set({ supplierReference: args.supplierReference })
      .where("companyId", "=", bill.companyId)
      .where("id", "=", second.invoiceRowId)
      .execute();
    await expect(stageOrResumeRampBill(db, args)).rejects.toThrow(
      "Ambiguous legacy"
    );
    expect(await bill.mappedInvoice()).toBeNull();
  });

  test("allows only one of two concurrent source ids to adopt a valid legacy Draft", async ({
    client,
    connect,
    db
  }) => {
    const pooled = await connect({ maxConnections: 4 });
    const bill = await createBill(db, client);
    const { args, mapping } = bill;
    const staged = await stageOrResumeRampBill(bill.db, args);
    await mapping.unlink("bill", staged.invoiceRowId, "ramp");
    const outcomes = await Promise.allSettled([
      stageOrResumeRampBill(pooled, args),
      stageOrResumeRampBill(pooled, {
        ...args,
        sourceId: `${args.sourceId}-other`
      })
    ]);
    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled")
    ).toHaveLength(1);
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    expect(failed?.reason.message).toContain("different Ramp bill");
  });

  test("refuses a mapped PO Draft whose equal total hides a different invoiced quantity", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { po, poLines } = await orderBilled(bill);
    const { args } = bill;
    const linked = {
      ...args,
      purchaseOrderId: po.id,
      lines: [
        {
          ...args.lines[0]!,
          purchaseOrderLineId: poLines[0]!.id,
          quantity: 5
        }
      ]
    };
    const staged = await stageOrResumeRampBill(db, linked);
    await db
      .updateTable("purchaseInvoiceLine")
      .set({ quantity: 10, supplierUnitPrice: 10 })
      .where("companyId", "=", bill.companyId)
      .where("invoiceId", "=", staged.invoiceRowId)
      .execute();
    await expect(stageOrResumeRampBill(db, linked)).rejects.toThrow(
      "complete Ramp bill lines"
    );
  });

  test("does not adopt an unmapped posted invoice merely because supplier reference and total match", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { args } = bill;
    const staged = await stageOrResumeRampBill(db, args);
    await bill.mapping.unlink("bill", staged.invoiceRowId, "ramp");
    await db
      .updateTable("purchaseInvoiceLine")
      .set({ supplierUnitPrice: 50 })
      .where("companyId", "=", bill.companyId)
      .where("invoiceId", "=", staged.invoiceRowId)
      .execute();
    await db
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId: staged.invoiceRowId,
        companyId: bill.companyId,
        createdBy: USER,
        invoiceLineType: "G/L Account",
        accountId: bill.expenseAccountId,
        quantity: 1,
        supplierUnitPrice: 50,
        sortOrder: 2
      })
      .execute();
    await bill.setStatus(staged.invoiceRowId, "Open");
    await expect(stageOrResumeRampBill(db, args)).rejects.toThrow(
      "already has this bill's number"
    );
    expect(await bill.mappedInvoice()).toBeNull();
  });

  test("stores foreign principal in supplier fields and lets generated fields convert to base", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const staged = await stageOrResumeRampBill(bill.db, {
      ...bill.args,
      currencyCode: "EUR",
      exchangeRate: 2
    });
    const line = await bill.db
      .selectFrom("purchaseInvoiceLine")
      .select(["supplierUnitPrice", "unitPrice", "totalAmount", "exchangeRate"])
      .where("companyId", "=", bill.companyId)
      .where("invoiceId", "=", staged.invoiceRowId)
      .executeTakeFirstOrThrow();
    expect(line).toMatchObject({
      supplierUnitPrice: 100,
      unitPrice: 50,
      totalAmount: 50,
      exchangeRate: 2
    });
  });

  test("rejects a second bill reserving the same unposted PO line", async ({
    db,
    client
  }) => {
    const bill = await createBill(db, client);
    const { po, poLines } = await orderBilled(bill);
    const linked = {
      ...bill.args,
      purchaseOrderId: po.id,
      lines: [{ ...bill.args.lines[0]!, purchaseOrderLineId: poLines[0]!.id }]
    };
    await stageOrResumeRampBill(bill.db, linked);
    await expect(
      stageOrResumeRampBill(bill.db, {
        ...linked,
        sourceId: `${bill.args.sourceId}-second`,
        supplierReference: "Another bill"
      })
    ).rejects.toThrow("already reserved");
  });
});

describe("Ramp bills in Sync Activity", () => {
  /** The company's Ramp rows of one entity type. */
  const activity = (t: BillFixture, entityType: string) =>
    t.db
      .selectFrom("accountingSyncOperation")
      .select(["entityId", "status", "errorCode", "errorMessage"])
      .where("companyId", "=", t.companyId)
      .where("integration", "=", "ramp")
      .where("entityType", "=", entityType)
      .execute();

  /** A bill no line of which is coded, which fails until `recode`. */
  async function createUncodedBill(db: Db, client: SupabaseClient<Database>) {
    const t = await createBill(db, client);
    const line = t.bill.line_items![0]!;
    const coding = line.accounting_field_selections;
    line.accounting_field_selections = [];
    return {
      ...t,
      recode: () => {
        line.accounting_field_selections = coding;
      },
      /** The bill's row, as a click or an older drain left it. */
      leaveRow: (set: {
        status: "Pending" | "Failed";
        errorMessage?: string;
      }) =>
        t.db
          .updateTable("accountingSyncOperation")
          .set(set)
          .where("companyId", "=", t.companyId)
          .where("entityType", "=", "bill")
          .where("entityId", "=", t.token)
          .execute()
    };
  }

  test("a retried bill row reaches the bill family and clears when the bill imports", async ({
    db,
    client
  }) => {
    const t = await createUncodedBill(db, client);
    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
    await t.leaveRow({ status: "Pending" });

    // The push drain of the same run: the row is a pull, so it is not its work.
    const resolved = (await resolveSyncProvider(client, t.companyId, "ramp"))!;
    const drained = await drainSyncOperations({
      client,
      database: t.db,
      companyId: t.companyId,
      integration: "ramp",
      provider: resolved.provider,
      integrationMetadata: resolved.metadata,
      topology: buildIntegrationTopology([], []),
      only: resolved.drainOnly
    });

    expect(drained).toMatchObject({ claimed: 0, failed: 0 });
    expect(await activity(t, "bill")).toEqual([
      expect.objectContaining({ entityId: t.token, status: "Pending" })
    ]);

    t.recode();
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await activity(t, "bill")).toEqual([]);
  });

  test("a stale failed row is replaced by the current reason", async ({
    db,
    client
  }) => {
    const t = await createUncodedBill(db, client);
    await t.sync();
    const reason = (await activity(t, "bill"))[0]?.errorMessage;
    expect(reason).not.toBe("An older failure");
    await t.leaveRow({ status: "Failed", errorMessage: "An older failure" });

    await t.sync();

    expect(await activity(t, "bill")).toEqual([
      expect.objectContaining({
        entityId: t.token,
        status: "Warning",
        errorMessage: reason
      })
    ]);

    await t.leaveRow({ status: "Failed" });
    t.recode();
    await t.sync();
    expect(await activity(t, "bill")).toEqual([]);
  });

  test("a request bill whose request is gone fails by name", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    t.bill.remote_id = "preq_gone";

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.invoices()).toEqual([]);
    expect(await activity(t, "bill")).toEqual([
      expect.objectContaining({
        entityId: t.token,
        errorMessage: "Payment request preq_gone no longer exists"
      })
    ]);
  });

  test("a bill whose remote id names no invoice of this company imports as a Ramp bill", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    t.bill.remote_id = "an-id-another-system-wrote";

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    const invoices = await t.invoices();
    expect(invoices).toEqual([{ id: expect.any(String), status: "Open" }]);
    expect(await t.mappedInvoice()).toBe(invoices[0]!.id);
    expect(await activity(t, "bill")).toEqual([]);
  });

  test("shows a family Ramp refuses for a missing scope until it runs again", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url).pathname === "/developer/v1/bills") {
        return Response.json(
          {
            error_v2: {
              error_code: "DEVELOPER_7100",
              message: "These scopes are not allowed for this token"
            }
          },
          { status: 403 }
        );
      }
      return api.fetch(input, init);
    });

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
    expect(await activity(t, "rampFamily")).toEqual([
      expect.objectContaining({
        entityId: "bills",
        status: "Warning",
        errorCode: "RAMP_SCOPE_MISSING"
      })
    ]);

    vi.mocked(globalThis.fetch).mockImplementation(api.fetch);
    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
    expect(await activity(t, "rampFamily")).toEqual([]);
  });

  /** The posted invoice's dates, and the note Sync Activity keeps about them. */
  const dated = async (t: BillFixture) => ({
    invoice: await t.db
      .selectFrom("purchaseInvoice")
      .select([
        sql<string>`"postingDate"::text`.as("postingDate"),
        sql<string>`"dateIssued"::text`.as("dateIssued")
      ])
      .where("companyId", "=", t.companyId)
      .executeTakeFirstOrThrow(),
    notes: (await activity(t, "billPostingDate")).map((row) => row.errorMessage)
  });

  // The accountant sets the bill's period in Ramp; the sync day is an accident.
  test("a bill posts on the accounting date Ramp gives it, and keeps its invoice date", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    await stampCutover(t);
    t.bill.accounting_date = t.cutoverDate;

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    expect(await dated(t)).toEqual({
      invoice: { postingDate: t.cutoverDate, dateIssued: "2026-09-10" },
      notes: []
    });
  });

  // Before the cutover a past date would load an opening invoice, which is
  // not what a synced bill is.
  test("a bill before accounting is enabled posts today and leaves no note", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    expect(await dated(t)).toEqual({
      invoice: { postingDate: t.today, dateIssued: "2026-09-10" },
      notes: []
    });
  });

  test("a bill dated before the cutover posts today and says why", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    await stampCutover(t);

    expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });

    expect(await dated(t)).toEqual({
      invoice: { postingDate: t.today, dateIssued: "2026-09-10" },
      notes: [
        expect.stringMatching(
          /posted today, not on 2026-09-10: .*before the accounting cutover/
        )
      ]
    });
  });
  // A bill that fell back to today is moved once its period is open. The move
  // must not cost the bill its invoice, or Ramp's payment its target.
  test("a bill moved to another posting date stays the bill's one invoice, is confirmed again and is paid by Ramp's payment", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    await stampCutover(t);
    await t.sync();
    const [invoice] = await t.invoices();
    if (!invoice) throw new Error("The bill staged no invoice");

    await changePurchaseInvoicePostingDate(t.service, {
      invoiceId: invoice.id,
      postingDate: t.cutoverDate
    });

    expect(await t.sync()).toMatchObject({ created: 0, failed: 0 });
    expect((await t.invoices()).map((row) => row.id)).toEqual([invoice.id]);
    expect(await t.mappedInvoice()).toBe(invoice.id);
    expect((await dated(t)).invoice.postingDate).toBe(t.cutoverDate);

    expect(await syncPaidInRamp(t, t.today)).toMatchObject({
      created: 1,
      failed: 0
    });
    const { balance } = await t.db
      .selectFrom("purchaseInvoices")
      .select("balance")
      .where("id", "=", invoice.id)
      .where("companyId", "=", t.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(balance)).toBe(0);
  });

  // Here Carbon posts the payment to the ledger itself, so the day Ramp
  // started it stands; only an install where another system books Ramp's
  // payables takes the day it completed. On the first of a month the two
  // days would be the same.
  test.skipIf(datetime.today(TIME_ZONE).day === 1)(
    "a payment Carbon books itself keeps the day Ramp started it",
    async ({ db, client }) => {
      const t = await createBill(db, client);
      await stampCutover(t);
      await t.sync();
      const [invoice] = await t.invoices();
      if (!invoice) throw new Error("The bill staged no invoice");
      await changePurchaseInvoicePostingDate(t.service, {
        invoiceId: invoice.id,
        postingDate: t.cutoverDate
      });

      expect(
        await syncPaidInRamp(t, t.cutoverDate, {
          paid_at: `${t.today}T15:00:00+00:00`
        })
      ).toMatchObject({ created: 1, failed: 0 });
      const payments = await t.db
        .selectFrom("payment")
        .select("paymentDate")
        .where("companyId", "=", t.companyId)
        .execute();
      expect(payments).toEqual([{ paymentDate: t.cutoverDate }]);
    }
  );
});

describe("A posted invoice linked by hand to its Ramp bill", () => {
  /**
   * A posted invoice with no Ramp bill, whose supplier, reference and total
   * are the bill's: what a person entered in Carbon is to the next sync. The
   * bill sync made it, and its mapping was then removed. The bill's id is a
   * UUID, as Ramp's are.
   */
  async function createEnteredInvoice(
    db: Db,
    client: SupabaseClient<Database>
  ) {
    const t = await createBill(db, client);
    const { companyId } = t;
    t.bill.id = crypto.randomUUID();
    await t.sync();
    const invoice = await t.db
      .selectFrom("purchaseInvoice")
      .select(["id", "invoiceId"])
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    await t.mapping.unlink("bill", invoice.id, "ramp");
    const link = (rampBill = t.bill.id, invoiceId = invoice.id) =>
      linkRampBillToInvoice(t.db, {
        companyId,
        userId: USER,
        invoiceId,
        rampBill
      });
    return {
      ...t,
      invoice,
      link,
      unlink: () =>
        unlinkRampBillFromInvoice(t.db, { companyId, invoiceId: invoice.id }),
      options: () =>
        getRampBillLinkOptions(t.db, { companyId, invoiceId: invoice.id }),
      linkedBill: () => t.mapping.getExternalId("bill", invoice.id, "ramp"),
      /** What Sync Activity says about the bill. */
      activity: () =>
        t.db
          .selectFrom("accountingSyncOperation")
          .select(["entityId", "errorMessage"])
          .where("companyId", "=", companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "bill")
          .execute(),
      /** The outcome Carbon last reported to Ramp. */
      lastConfirmation: () => api.confirmations().at(-1),
      syncPayment: () => syncPaidInRamp(t, "2026-11-30"),
      /** What is still owed on the invoice, of its 100. */
      balance: async () =>
        Number(
          (
            await t.db
              .selectFrom("purchaseInvoices")
              .select("balance")
              .where("id", "=", invoice.id)
              .where("companyId", "=", companyId)
              .executeTakeFirstOrThrow()
          ).balance
        ),
      /** What Sync Activity says about the bill's payment. */
      paymentActivity: () =>
        t.db
          .selectFrom("accountingSyncOperation")
          .select(["entityId", "errorMessage"])
          .where("companyId", "=", companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "billPayment")
          .execute()
    };
  }

  test("Ramp's payment of a linked bill pays the invoice once the bill sync has confirmed the link", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();
    await t.sync();

    expect(await t.syncPayment()).toMatchObject({ created: 1, failed: 0 });

    expect(await t.balance()).toBe(0);
  });

  // Nothing has compared the invoice with Ramp's bill: a wrong link would
  // settle another supplier's invoice.
  test("Ramp's payment of a hand link the bill sync has not confirmed is not applied", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();

    expect(await t.syncPayment()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.balance()).toBe(100);
    expect(await t.paymentActivity()).toEqual([
      { entityId: t.bill.id, errorMessage: RAMP_BILL_LINK_UNCONFIRMED }
    ]);
    expect(await t.options()).toEqual({ canLink: false, canUnlink: true });
  });

  test("a posted invoice linked by hand to its Ramp bill is confirmed without a second invoice", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    // Unlinked, the sync refuses to guess and says so.
    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
    expect(await t.activity()).toHaveLength(1);
    expect(await t.options()).toEqual({ canLink: true, canUnlink: false });

    expect(
      await t.link(`https://app.ramp.com/bill-pay/bills/${t.bill.id}`)
    ).toEqual({ billId: t.bill.id, linked: true });
    expect(await t.options()).toEqual({ canLink: false, canUnlink: true });

    expect(await t.sync()).toMatchObject({
      created: 0,
      reconfirmed: 1,
      failed: 0
    });
    expect(await t.invoices()).toEqual([{ id: t.invoice.id, status: "Open" }]);
    expect(await t.journalsOf(t.invoice.id)).toHaveLength(1);
    expect(t.lastConfirmation()).toEqual({
      sync_type: BILL_SYNC,
      idempotency_key: expect.any(String),
      successful_syncs: [
        expect.objectContaining({
          id: t.bill.id,
          reference_id: t.invoice.invoiceId
        })
      ]
    });
    expect(await t.activity()).toEqual([]);
  });

  // Ramp already holds the invoice as this bill: an unsent request would
  // reach Ramp as a second bill for it.
  test("linking cancels the invoice's payment request that Ramp does not hold yet", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    const { request } = await createPaymentRequest(t.db, {
      companyId: t.companyId,
      userId: USER,
      target: { purchaseInvoiceId: t.invoice.id },
      status: "Ready",
      amount: 100,
      dueDate: "2026-09-11",
      isAutomatic: true
    });

    await t.link();

    expect(
      await t.db
        .selectFrom("paymentRequest")
        .select(["id", "status"])
        .where("companyId", "=", t.companyId)
        .execute()
    ).toEqual([{ id: request.id, status: "Cancelled" }]);
  });

  test("linking the same invoice and bill again changes nothing", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();

    expect(await t.link()).toEqual({ billId: t.bill.id, linked: false });
    expect(await t.linkedBill()).toBe(t.bill.id);
  });

  test("a bill linked to an invoice with another number is reported, naming what differs, and stays unconfirmed", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();
    t.bill.invoice_number = "ANOTHER-NUMBER";

    expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });

    expect(await t.activity()).toEqual([
      {
        entityId: t.bill.id,
        errorMessage:
          "Existing Ramp bill invoice identity or currency does not match: its invoice number differs from the Ramp bill"
      }
    ]);
    expect(t.lastConfirmation()).toEqual({
      sync_type: BILL_SYNC,
      idempotency_key: expect.any(String),
      failed_syncs: [expect.objectContaining({ id: t.bill.id })]
    });
    // A wrong link can be taken back while the sync has not accepted it.
    expect(await t.unlink()).toEqual({ unlinked: true });
    expect(await t.linkedBill()).toBeNull();
    expect(await t.unlink()).toEqual({ unlinked: false });
  });

  test("a link the sync has accepted is not removed", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();
    await t.sync();

    // Ramp now holds the bill as synced to this invoice.
    expect(await t.options()).toEqual({ canLink: false, canUnlink: false });
    await expect(t.unlink()).rejects.toThrow("has not yet accepted");
    expect(await t.linkedBill()).toBe(t.bill.id);
  });

  test("a bill the sync brought in is not unlinked from its invoice", async ({
    db,
    client
  }) => {
    const t = await createBill(db, client);
    await t.sync();
    const [invoice] = await t.invoices();

    await expect(
      unlinkRampBillFromInvoice(t.db, {
        companyId: t.companyId,
        invoiceId: invoice!.id
      })
    ).rejects.toThrow("has not yet accepted");
    expect(await t.mappedInvoice()).toBe(invoice!.id);
  });

  test("a Draft invoice is not linked to a Ramp bill", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    const draft = await stageOrResumeRampBill(t.db, {
      ...t.args,
      sourceId: crypto.randomUUID(),
      supplierReference: `${t.token}-draft`
    });
    await t.mapping.unlink("bill", draft.invoiceRowId, "ramp");

    await expect(t.link(t.bill.id, draft.invoiceRowId)).rejects.toThrow(
      "Only a posted invoice"
    );
    expect(await t.mapping.getEntityId("ramp", t.bill.id, "bill")).toBeNull();
  });

  test("a bill already linked to another invoice is refused, naming that invoice", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();
    const second = await stageOrResumeRampBill(t.db, {
      ...t.args,
      sourceId: crypto.randomUUID(),
      supplierReference: `${t.token}-second`
    });
    await t.mapping.unlink("bill", second.invoiceRowId, "ramp");
    await t.setStatus(second.invoiceRowId, "Open");

    await expect(t.link(t.bill.id, second.invoiceRowId)).rejects.toThrow(
      `already linked to ${t.invoice.invoiceId}`
    );
    expect(await t.linkedBill()).toBe(t.bill.id);
  });

  test("an invoice already linked to a Ramp bill is not linked to another", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await t.link();

    await expect(t.link(crypto.randomUUID())).rejects.toThrow(
      `already linked to Ramp bill ${t.bill.id}`
    );
    expect(await t.linkedBill()).toBe(t.bill.id);
  });

  test("no invoice is linked while Ramp does not send its bills to Carbon", async ({
    db,
    client
  }) => {
    const t = await createEnteredInvoice(db, client);
    await seedBatch(t, (trx) =>
      trx
        .updateTable("companyIntegration")
        .set({ metadata: JSON.stringify({ pullBills: "false" }) })
        .where("companyId", "=", t.companyId)
        .where("id", "=", "ramp")
        .execute()
    );

    await expect(t.link()).rejects.toThrow("does not send its bills");
    expect(await t.options()).toEqual({ canLink: false, canUnlink: false });
    expect(await t.linkedBill()).toBeNull();
  });
});
