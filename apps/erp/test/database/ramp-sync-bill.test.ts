// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Ramp bills into purchase invoices: staging, resuming and the post behind it.
// Ramp's API is the one fake; the post is the app's own.

import type { Database } from "@carbon/database";
import type { RampBill } from "@carbon/ee/ramp.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { syncRampBills } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import {
  type RampBillDraft,
  stageOrResumeRampBill
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill-stage";
import { seed, USER } from "./fixtures/always-post";
import { withRefusedWrites } from "./fixtures/local-database";
import { postgrestTest } from "./fixtures/local-supabase";
import { loseNextOutcome, rampApi, rampFixture } from "./fixtures/ramp";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

const BILL_SYNC = "BILL_SYNC";

/** One coded bill of 100 USD in Ramp, and the Draft it stages. */
async function billFixture(client: SupabaseClient<Database>) {
  const f = await rampFixture(client);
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
      seed(f, (trx) =>
        trx
          .updateTable("purchaseInvoice")
          .set({ status })
          .where("companyId", "=", f.companyId)
          .where("id", "=", id)
          .execute()
      )
  };
}

type BillFixture = Awaited<ReturnType<typeof billFixture>>;

const billTest = (name: string, fn: (t: BillFixture) => Promise<void>) =>
  postgrestTest(name, async (client) => {
    const t = await billFixture(client);
    try {
      await fn(t);
    } finally {
      await t.cleanup();
    }
  });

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
  billTest(
    "keeps one mapped Draft after a posting failure, retries that same Draft, and posts it once",
    async (t) => {
      const { token, db, companyId } = t;
      await withRefusedWrites(
        db,
        "journal",
        sql`"companyId" = ${sql.lit(companyId)}`,
        async () => {
          for (let run = 0; run < 2; run++) {
            expect(await t.sync()).toMatchObject({ created: 0, failed: 1 });
          }
        }
      );
      const invoices = await t.invoices();
      expect(invoices).toEqual([{ id: expect.any(String), status: "Draft" }]);
      const { id } = invoices[0]!;
      expect(await t.mappedInvoice()).toBe(id);
      expect(await t.journalsOf(id)).toEqual([]);

      expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
      expect(await t.invoices()).toEqual([{ id, status: "Open" }]);
      expect(await t.journalsOf(id)).toHaveLength(1);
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
    }
  );

  billTest(
    "converges simultaneous deliveries of one source bill to one mapped invoice, posted once",
    async (t) => {
      const ctx = t.contextOn(t.pooled);
      await Promise.all([
        syncRampBills(ctx, t.ramp, undefined),
        syncRampBills(ctx, t.ramp, undefined)
      ]);
      const invoices = await t.invoices();
      expect(invoices).toEqual([{ id: expect.any(String), status: "Open" }]);
      expect(await t.mappedInvoice()).toBe(invoices[0]!.id);
      expect(await t.journalsOf(invoices[0]!.id)).toHaveLength(1);
    }
  );

  billTest(
    "rolls back the header, interaction, delivery and lines when the final mapping write fails",
    async (t) => {
      const { db, args, token, companyId, supplierId } = t;
      await withRefusedWrites(
        db,
        "externalIntegrationMapping",
        sql`"externalId" = ${sql.lit(token)}`,
        () =>
          expect(stageOrResumeRampBill(db, args)).rejects.toMatchObject({
            code: "44000"
          })
      );
      expect(await t.invoices()).toEqual([]);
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
      expect(await t.mappedInvoice()).toBeNull();
    }
  );

  billTest(
    "resumes a committed Draft after a crash and confirms only after an observed post",
    async (t) => {
      const staged = await stageOrResumeRampBill(t.db, t.args); // crash before posting
      loseNextOutcome("post-purchase-invoice");
      expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
      expect(api.confirmations()).toEqual([
        expect.objectContaining({
          sync_type: BILL_SYNC,
          successful_syncs: [expect.objectContaining({ id: t.token })]
        })
      ]);
      expect(api.confirmations()[0]).not.toHaveProperty("failed_syncs");
      expect(await t.mappedInvoice()).toBe(staged.invoiceRowId);
      expect(await t.journalsOf(staged.invoiceRowId)).toHaveLength(1);
    }
  );

  for (const status of ["Pending", "Voided"] as const) {
    billTest(
      `never posts or confirms a mapped ${status} invoice`,
      async (t) => {
        const staged = await stageOrResumeRampBill(t.db, t.args);
        await t.setStatus(staged.invoiceRowId, status);
        expect(await t.sync()).toMatchObject({
          created: 0,
          reconfirmed: 0,
          failed: 1
        });
        expect(api.confirmations()).toEqual([
          expect.objectContaining({
            failed_syncs: [expect.objectContaining({ id: t.token })]
          })
        ]);
        expect(api.confirmations()[0]).not.toHaveProperty("successful_syncs");
        expect(await t.invoices()).toEqual([
          { id: staged.invoiceRowId, status }
        ]);
        expect(await t.journalsOf(staged.invoiceRowId)).toEqual([]);
      }
    );
  }

  billTest(
    "adopts one exact legacy system Draft without changing its source mapping on collision",
    async (t) => {
      const { db, args, mapping } = t;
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
      expect(await t.mappedInvoice()).toBe(staged.invoiceRowId);
    }
  );

  billTest(
    "uses Ramp-covered PO amounts, removes uncovered PO lines and adds an exactly coded adjustment",
    async (t) => {
      const { po, poLines } = await orderBilled(t);
      t.bill.amount = { amount: 10500, currency_code: "USD" };
      expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
      const id = await t.mappedInvoice();
      const lines = await t.db
        .selectFrom("purchaseInvoiceLine")
        .selectAll()
        .where("companyId", "=", t.companyId)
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
        accountId: t.expenseAccountId,
        quantity: 1,
        supplierUnitPrice: 5
      });
    }
  );

  billTest(
    "posts multi-PO bills standalone with a memo, posting only that bill",
    async (t) => {
      const { remotePoId } = await orderBilled(t);
      t.bill.purchase_order_ids = [remotePoId, "another-po"];
      expect(await t.sync()).toMatchObject({ created: 1, failed: 0 });
      const id = await t.mappedInvoice();
      const invoice = await t.db
        .selectFrom("purchaseInvoice")
        .select("internalNotes")
        .where("companyId", "=", t.companyId)
        .where("id", "=", id!)
        .executeTakeFirstOrThrow();
      expect(JSON.stringify(invoice.internalNotes)).toContain(
        "posted standalone"
      );
      const lines = await t.db
        .selectFrom("purchaseInvoiceLine")
        .select("purchaseOrderId")
        .where("companyId", "=", t.companyId)
        .where("invoiceId", "=", id!)
        .execute();
      expect(lines).toEqual([{ purchaseOrderId: null }]);
      expect(
        api.requests.filter((request) =>
          request.path.includes("purchase-orders")
        )
      ).toEqual([]);
      expect(await t.invoices()).toEqual([{ id, status: "Open" }]);
    }
  );

  billTest(
    "does not adopt an unrelated Draft just because it references the same PO",
    async (t) => {
      const { po, poLines } = await orderBilled(t);
      const { args } = t;
      const unrelated = await stageOrResumeRampBill(t.db, {
        ...args,
        sourceId: `${args.sourceId}-unrelated`,
        supplierReference: "Other supplier reference",
        purchaseOrderId: po.id,
        lines: [{ ...args.lines[0]!, purchaseOrderLineId: poLines[1]!.id }]
      });
      await t.sync();
      expect(await t.mappedInvoice()).toEqual(expect.any(String));
      expect(await t.mappedInvoice()).not.toBe(unrelated.invoiceRowId);
      const preserved = await t.db
        .selectFrom("purchaseInvoice")
        .select(["supplierReference", "status"])
        .where("companyId", "=", t.companyId)
        .where("id", "=", unrelated.invoiceRowId)
        .executeTakeFirstOrThrow();
      expect(preserved).toEqual({
        supplierReference: "Other supplier reference",
        status: "Draft"
      });
    }
  );

  billTest(
    "rejects an incomplete legacy Draft instead of creating or confirming another invoice",
    async (t) => {
      const staged = await stageOrResumeRampBill(t.db, t.args);
      await t.mapping.unlink("bill", staged.invoiceRowId, "ramp");
      await t.db
        .deleteFrom("purchaseInvoiceDelivery")
        .where("companyId", "=", t.companyId)
        .where("id", "=", staged.invoiceRowId)
        .execute();
      expect(await t.sync()).toMatchObject({
        created: 0,
        reconfirmed: 0,
        failed: 1
      });
      expect(await t.mappedInvoice()).toBeNull();
      expect(await t.invoices()).toEqual([
        { id: staged.invoiceRowId, status: "Draft" }
      ]);
      expect(await t.journalsOf(staged.invoiceRowId)).toEqual([]);
      expect(api.confirmations()[0]).not.toHaveProperty("successful_syncs");
    }
  );

  billTest("refuses ambiguous matching legacy Drafts", async (t) => {
    const { db, args, mapping } = t;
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
      .where("companyId", "=", t.companyId)
      .where("id", "=", second.invoiceRowId)
      .execute();
    await expect(stageOrResumeRampBill(db, args)).rejects.toThrow(
      "Ambiguous legacy"
    );
    expect(await t.mappedInvoice()).toBeNull();
  });

  billTest(
    "allows only one of two concurrent source ids to adopt a valid legacy Draft",
    async (t) => {
      const { args, mapping, pooled } = t;
      const staged = await stageOrResumeRampBill(t.db, args);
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
    }
  );

  billTest(
    "refuses a mapped PO Draft whose equal total hides a different invoiced quantity",
    async (t) => {
      const { po, poLines } = await orderBilled(t);
      const { db, args } = t;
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
        .where("companyId", "=", t.companyId)
        .where("invoiceId", "=", staged.invoiceRowId)
        .execute();
      await expect(stageOrResumeRampBill(db, linked)).rejects.toThrow(
        "complete Ramp bill lines"
      );
    }
  );

  billTest(
    "does not adopt an unmapped posted invoice merely because supplier reference and total match",
    async (t) => {
      const { db, args } = t;
      const staged = await stageOrResumeRampBill(db, args);
      await t.mapping.unlink("bill", staged.invoiceRowId, "ramp");
      await db
        .updateTable("purchaseInvoiceLine")
        .set({ supplierUnitPrice: 50 })
        .where("companyId", "=", t.companyId)
        .where("invoiceId", "=", staged.invoiceRowId)
        .execute();
      await db
        .insertInto("purchaseInvoiceLine")
        .values({
          invoiceId: staged.invoiceRowId,
          companyId: t.companyId,
          createdBy: USER,
          invoiceLineType: "G/L Account",
          accountId: t.expenseAccountId,
          quantity: 1,
          supplierUnitPrice: 50,
          sortOrder: 2
        })
        .execute();
      await t.setStatus(staged.invoiceRowId, "Open");
      await expect(stageOrResumeRampBill(db, args)).rejects.toThrow(
        "not a valid legacy"
      );
      expect(await t.mappedInvoice()).toBeNull();
    }
  );

  billTest(
    "stores foreign principal in supplier fields and lets generated fields convert to base",
    async (t) => {
      const staged = await stageOrResumeRampBill(t.db, {
        ...t.args,
        currencyCode: "EUR",
        exchangeRate: 2
      });
      const line = await t.db
        .selectFrom("purchaseInvoiceLine")
        .select([
          "supplierUnitPrice",
          "unitPrice",
          "totalAmount",
          "exchangeRate"
        ])
        .where("companyId", "=", t.companyId)
        .where("invoiceId", "=", staged.invoiceRowId)
        .executeTakeFirstOrThrow();
      expect(line).toMatchObject({
        supplierUnitPrice: 100,
        unitPrice: 50,
        totalAmount: 50,
        exchangeRate: 2
      });
    }
  );

  billTest(
    "rejects a second bill reserving the same unposted PO line",
    async (t) => {
      const { po, poLines } = await orderBilled(t);
      const linked = {
        ...t.args,
        purchaseOrderId: po.id,
        lines: [{ ...t.args.lines[0]!, purchaseOrderLineId: poLines[0]!.id }]
      };
      await stageOrResumeRampBill(t.db, linked);
      await expect(
        stageOrResumeRampBill(t.db, {
          ...linked,
          sourceId: `${t.args.sourceId}-second`,
          supplierReference: "Another bill"
        })
      ).rejects.toThrow("already reserved");
    }
  );
});
