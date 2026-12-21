// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Staging a Ramp bill payment, and the card transactions a card-paid bill
// claims.

import {
  CARD_BILL_PAYMENT_ENTITY,
  stageRampPaymentDraft
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-payment";
import { USER } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { createRampCompany } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

async function createPayable(db: Db) {
  const f = await createRampCompany(db);
  return {
    db: f.db,
    fixture: {
      companyId: f.companyId,
      currencyCode: "EUR",
      actorId: USER,
      bankAccount: f.account("bank"),
      supplierId: f.supplierId,
      accountId: f.account("supplies")
    }
  };
}

type Scope = Awaited<ReturnType<typeof createPayable>>;

/** A Draft purchase invoice of 100 EUR, the bill `token` in Ramp. */
async function stageInvoice(
  { db, fixture }: Scope,
  token: string
): Promise<{ invoiceRowId: string }> {
  const interaction = await db
    .insertInto("supplierInteraction")
    .values({
      companyId: fixture.companyId,
      supplierId: fixture.supplierId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const invoice = await db
    .insertInto("purchaseInvoice")
    .values({
      invoiceId: `PINV-TEST-${crypto.randomUUID()}`,
      status: "Draft",
      supplierId: fixture.supplierId,
      supplierReference: token,
      currencyCode: fixture.currencyCode,
      exchangeRate: 1.25,
      dateIssued: "2026-09-10",
      dateDue: "2026-09-11",
      supplierInteractionId: interaction.id,
      companyId: fixture.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("purchaseInvoiceDelivery")
    .values({
      id: invoice.id,
      companyId: fixture.companyId,
      supplierShippingCost: 0
    })
    .execute();
  await db
    .insertInto("purchaseInvoiceLine")
    .values({
      invoiceId: invoice.id,
      invoiceLineType: "G/L Account",
      accountId: fixture.accountId,
      description: "Ramp integration test",
      quantity: 1,
      supplierUnitPrice: 100,
      exchangeRate: 1.25,
      companyId: fixture.companyId,
      createdBy: fixture.actorId
    })
    .execute();
  // `upsertLocalPaymentDraft` resolves the settled document through its Ramp
  // mapping, so the invoice must be anchored to the token the payment cites.
  await db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: "bill",
      entityId: invoice.id,
      integration: "ramp",
      externalId: token,
      companyId: fixture.companyId,
      createdBy: fixture.actorId
    })
    .execute();
  return { invoiceRowId: invoice.id };
}

describe("Ramp payment staging (Postgres)", () => {
  test("resumes a real mapped Draft payment without changing its FX snapshot", async ({
    db
  }) => {
    const payable = await createPayable(db);
    const { fixture } = payable;
    const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
    const invoice = await stageInvoice(payable, token);
    const paymentId = `pay_test_${crypto.randomUUID()}`;
    await db.transaction().execute(async (tx) => {
      await tx
        .insertInto("payment")
        .values({
          id: paymentId,
          paymentId: `PAY-TEST-${token.slice(-8)}`,
          paymentType: "Disbursement",
          status: "Draft",
          supplierId: fixture.supplierId,
          paymentDate: "2026-09-11",
          postingDate: "2026-09-11",
          currencyCode: fixture.currencyCode,
          exchangeRate: 1.1,
          totalAmount: 50,
          bankAccount: fixture.bankAccount,
          reference: `${token}:payment`,
          companyId: fixture.companyId,
          createdBy: fixture.actorId
        })
        .execute();
      await tx
        .insertInto("invoiceSettlement")
        .values({
          paymentId,
          targetPurchaseInvoiceId: invoice.invoiceRowId,
          appliedAmount: 40,
          sourceAmount: 50,
          sourceExchangeRate: 1.1,
          targetExchangeRate: 1.25,
          appliedDate: "2026-09-11",
          companyId: fixture.companyId,
          createdBy: fixture.actorId
        })
        .execute();
      await tx
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: "payment",
          entityId: paymentId,
          integration: "ramp",
          externalId: `${token}:payment`,
          companyId: fixture.companyId,
          createdBy: fixture.actorId
        })
        .execute();
    });

    const result = await stageRampPaymentDraft(db, {
      companyId: fixture.companyId,
      actorId: fixture.actorId,
      bankAccount: fixture.bankAccount,
      paymentMappingId: `${token}:payment`,
      normalized: {
        family: "ap",
        documentRemoteId: token,
        paymentRemoteId: `${token}:payment`,
        amount: 100,
        currencyCode: fixture.currencyCode,
        exchangeRate: 1.2,
        paidDate: "2026-09-11",
        reference: `${token}:payment`,
        status: "settled"
      }
    });

    expect(result).toEqual({ paymentRowId: paymentId, postAction: "post" });
    const [payment, settlements, mappings] = await Promise.all([
      db
        .selectFrom("payment")
        .select(["exchangeRate", "totalAmount"])
        .where("id", "=", paymentId)
        .where("companyId", "=", fixture.companyId)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom("invoiceSettlement")
        .select(["sourceExchangeRate", "targetExchangeRate", "sourceAmount"])
        .where("paymentId", "=", paymentId)
        .where("companyId", "=", fixture.companyId)
        .execute(),
      db
        .selectFrom("externalIntegrationMapping")
        .select("id")
        .where("externalId", "=", `${token}:payment`)
        .where("companyId", "=", fixture.companyId)
        .execute()
    ]);
    expect(payment).toEqual({ exchangeRate: 1.1, totalAmount: 100 });
    expect(settlements).toEqual([
      { sourceExchangeRate: 1.1, targetExchangeRate: 1.25, sourceAmount: 100 }
    ]);
    expect(mappings).toHaveLength(1);
  });

  test("stages one payment for a Ramp ACH that paid two bills, and resumes it", async ({
    db
  }) => {
    const payable = await createPayable(db);
    const { fixture } = payable;
    const tokens = [1, 2].map(
      (n) => `RAMP-BATCH-TEST-${n}-${crypto.randomUUID()}`
    );
    const invoices = await Promise.all(
      tokens.map((token) => stageInvoice(payable, token))
    );
    const achId = `ach_test_${crypto.randomUUID()}`;
    const stage = () =>
      stageRampPaymentDraft(db, {
        companyId: fixture.companyId,
        actorId: fixture.actorId,
        bankAccount: fixture.bankAccount,
        paymentMappingId: achId,
        localDocumentIds: new Map(
          tokens.map((token, i) => [token, invoices[i]!.invoiceRowId])
        ),
        normalized: {
          family: "ap",
          documentRemoteId: tokens[0]!,
          paymentRemoteId: achId,
          amount: 200,
          currencyCode: fixture.currencyCode,
          exchangeRate: 1.2,
          paidDate: "2026-09-11",
          reference: `Ramp bill payment ${achId}`,
          status: "settled",
          linkedDocuments: tokens.map((remoteId) => ({ remoteId, amount: 100 }))
        }
      });

    const first = await stage();
    const second = await stage();

    expect(second).toEqual(first);
    const [payment, settlements, mappings] = await Promise.all([
      db
        .selectFrom("payment")
        .select(["totalAmount", "status"])
        .where("id", "=", first.paymentRowId)
        .where("companyId", "=", fixture.companyId)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom("invoiceSettlement")
        .select(["targetPurchaseInvoiceId", "sourceAmount"])
        .where("paymentId", "=", first.paymentRowId)
        .where("companyId", "=", fixture.companyId)
        .execute(),
      db
        .selectFrom("externalIntegrationMapping")
        .select("entityId")
        .where("integration", "=", "ramp")
        .where("entityType", "=", "payment")
        .where("externalId", "=", achId)
        .where("companyId", "=", fixture.companyId)
        .execute()
    ]);
    expect(payment).toEqual({ totalAmount: 200, status: "Draft" });
    expect(
      settlements.sort((a, b) =>
        a.targetPurchaseInvoiceId!.localeCompare(b.targetPurchaseInvoiceId!)
      )
    ).toEqual(
      invoices
        .map(({ invoiceRowId }) => ({
          targetPurchaseInvoiceId: invoiceRowId,
          sourceAmount: 100
        }))
        .sort((a, b) =>
          a.targetPurchaseInvoiceId.localeCompare(b.targetPurchaseInvoiceId)
        )
    );
    expect(mappings).toEqual([{ entityId: first.paymentRowId }]);
  });

  test("rolls back a newly inserted payment when its mapping write conflicts", async ({
    db
  }) => {
    const payable = await createPayable(db);
    const { fixture } = payable;
    const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
    await stageInvoice(payable, token);
    await db
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "payment",
        entityId: `pay_missing_${crypto.randomUUID()}`,
        integration: "ramp",
        externalId: `${token}:broken`,
        companyId: fixture.companyId,
        createdBy: fixture.actorId
      })
      .execute();

    await expect(
      stageRampPaymentDraft(db, {
        companyId: fixture.companyId,
        actorId: fixture.actorId,
        bankAccount: fixture.bankAccount,
        paymentMappingId: `${token}:broken`,
        normalized: {
          family: "ap",
          documentRemoteId: token,
          paymentRemoteId: `${token}:broken`,
          amount: 100,
          currencyCode: fixture.currencyCode,
          exchangeRate: 1.2,
          paidDate: "2026-09-11",
          reference: `${token}:rollback`,
          status: "settled"
        }
      })
    ).rejects.toThrow();

    const payments = await db
      .selectFrom("payment")
      .select("id")
      .where("companyId", "=", fixture.companyId)
      .where("reference", "=", `${token}:rollback`)
      .execute();
    expect(payments).toEqual([]);
  });

  describe("a card-paid bill claims its card transactions", () => {
    const stage = (
      { db, fixture }: Scope,
      token: string,
      transactionIds: string[],
      suffix = ""
    ) =>
      stageRampPaymentDraft(db, {
        companyId: fixture.companyId,
        actorId: fixture.actorId,
        bankAccount: fixture.bankAccount,
        paymentMappingId: `${token}:payment${suffix}`,
        cardTransactionIds: transactionIds,
        normalized: {
          family: "ap",
          documentRemoteId: token,
          paymentRemoteId: `${token}:payment${suffix}`,
          amount: 100,
          currencyCode: fixture.currencyCode,
          exchangeRate: 1.2,
          paidDate: "2026-09-11",
          reference: `${token}:card${suffix}`,
          status: "settled"
        }
      });
    const claimsOf = ({ db, fixture }: Scope, transactionIds: string[]) =>
      db
        .selectFrom("externalIntegrationMapping")
        .select(["externalId", "entityId"])
        .where("companyId", "=", fixture.companyId)
        .where("entityType", "=", CARD_BILL_PAYMENT_ENTITY)
        .where("externalId", "in", transactionIds)
        .orderBy("externalId")
        .execute();
    test("claims each transaction for the payment, once", async ({ db }) => {
      const payable = await createPayable(db);
      const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
      const transactionIds = [`${token}:tx-a`, `${token}:tx-b`];
      await stageInvoice(payable, token);
      const first = await stage(payable, token, transactionIds);
      // A retry restages the same Draft and keeps the same claims.
      const again = await stage(payable, token, transactionIds);
      expect(again.paymentRowId).toEqual(first.paymentRowId);
      expect(await claimsOf(payable, transactionIds)).toEqual(
        transactionIds.map((externalId) => ({
          externalId,
          entityId: `${first.paymentRowId}:${externalId}`
        }))
      );
    });

    test("refuses a transaction already booked as a charge, and stages nothing", async ({
      db
    }) => {
      const payable = await createPayable(db);
      const { fixture } = payable;
      const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
      const transactionIds = [`${token}:tx-a`];
      await stageInvoice(payable, token);
      const charge = await db
        .insertInto("charge")
        .values({
          chargeId: `${token}-CHG`,
          cardAccountId: fixture.bankAccount,
          transactionDate: "2026-09-11",
          currencyCode: fixture.currencyCode,
          amount: 100,
          companyId: fixture.companyId,
          createdBy: fixture.actorId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: "charge",
          entityId: charge.id,
          integration: "ramp",
          externalId: transactionIds[0]!,
          companyId: fixture.companyId,
          createdBy: fixture.actorId
        })
        .execute();

      await expect(stage(payable, token, transactionIds)).rejects.toThrow(
        `is already booked as Draft charge ${token}-CHG. Delete that charge, then sync again`
      );
      const payments = await db
        .selectFrom("payment")
        .select("id")
        .where("companyId", "=", fixture.companyId)
        .where("reference", "=", `${token}:card`)
        .execute();
      expect(payments).toEqual([]);
      expect(await claimsOf(payable, transactionIds)).toEqual([]);
    });

    test("refuses a transaction another payment claimed", async ({ db }) => {
      const payable = await createPayable(db);
      const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
      const transactionIds = [`${token}:tx-a`];
      await stageInvoice(payable, token);
      const first = await stage(payable, token, transactionIds);
      await expect(stage(payable, token, transactionIds, "-2")).rejects.toThrow(
        "already paid another bill payment"
      );
      expect(await claimsOf(payable, transactionIds)).toEqual([
        {
          externalId: transactionIds[0],
          entityId: `${first.paymentRowId}:${transactionIds[0]}`
        }
      ]);
    });
  });
});
