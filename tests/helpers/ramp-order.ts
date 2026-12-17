// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A received Carbon purchase order that Ramp knows, and bills for it, while
// another system holds Ramp's accounting connection.

import type { Database } from "@carbon/database";
import type { RampBill, RampIntegrationMetadata } from "@carbon/ee/ramp.server";
import { syncRampBillPayments } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import { syncRampOrderBills } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-order-bills";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stampCutover } from "./company";
import type { Db } from "./database";
import { receiveFromPurchaseOrder } from "./documents";
import { createRamp, type rampApi, storeRampSettings } from "./ramp";

/** An amount as Ramp states it. */
export const usd = (amount: number) => ({
  amount: Math.round(amount * 100),
  currency_code: "USD"
});

/** An account as Ramp offers it: by the other system's id. */
export const codedTo = (id: string, name: string) => [
  { external_id: id, name, category_info: { type: "GL_ACCOUNT" } }
];
const RECEIVED = codedTo("85", "Received not invoiced");

export type BillLine = NonNullable<RampBill["line_items"]>[number];

/**
 * 10 parts ordered and received at 10 each, the order known to Ramp, and an
 * accounting integration whose account 85 is Carbon's received-not-invoiced
 * and 90 its supplies.
 */
export async function createReceivedOrder(
  db: Db,
  client: SupabaseClient<Database>,
  api: ReturnType<typeof rampApi>
) {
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

  // A bill line for the order's line. With a null quantity it has an amount only.
  const orderLineOf = (
    amount: number,
    quantity: number | null = 10
  ): BillLine => ({
    amount: usd(amount),
    ...(quantity === null ? {} : { quantity }),
    memo: "Brackets",
    purchase_order_line_item_id: "remote-line",
    accounting_field_selections: RECEIVED
  });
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

  const ctx = (
    sync: Parameters<typeof f.pushOnly>[0] = {},
    settings: Partial<RampIntegrationMetadata> = {}
  ) =>
    f.contextOn(f.db, {
      metadata: f.pushOnly(
        { pullOrderBills: true, pullPaidBills: true, ...sync },
        { billPaymentBankAccountId: f.account("bank"), ...settings }
      )
    });
  return {
    ...f,
    orderId,
    remoteOrderId,
    orderLineOf,
    bill,
    sync: (
      sync?: Parameters<typeof f.pushOnly>[0],
      settings?: Partial<RampIntegrationMetadata>
    ) =>
      syncRampOrderBills(ctx(sync, settings), f.ramp, undefined, "quickbooks"),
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
