// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Staging a Ramp bill payment, and the card transactions a card-paid bill
// claims.

import { describe, expect } from "vitest";
import {
  CARD_BILL_PAYMENT_ENTITY,
  stageRampPaymentDraft
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-payment";
import { USER } from "./fixtures/always-post";
import { databaseTest } from "./fixtures/local-database";
import { rampCompany } from "./fixtures/ramp";

async function paymentScope() {
  const f = await rampCompany();
  return {
    db: f.db,
    cleanup: f.cleanup,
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

type Scope = Awaited<ReturnType<typeof paymentScope>>;

const paymentTest = (name: string, fn: (scope: Scope) => Promise<void>) =>
  databaseTest(name, async () => {
    const scope = await paymentScope();
    try {
      await fn(scope);
    } finally {
      await scope.cleanup();
    }
  });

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
  paymentTest(
    "resumes a real mapped Draft payment without changing its FX snapshot",
    async (scope) => {
      const { db, fixture } = scope;
      const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
      const invoice = await stageInvoice(scope, token);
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
    }
  );

  paymentTest(
    "rolls back a newly inserted payment when its mapping write conflicts",
    async (scope) => {
      const { db, fixture } = scope;
      const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
      await stageInvoice(scope, token);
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
    }
  );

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
    paymentTest(
      "claims each transaction for the payment, once",
      async (scope) => {
        const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
        const transactionIds = [`${token}:tx-a`, `${token}:tx-b`];
        await stageInvoice(scope, token);
        const first = await stage(scope, token, transactionIds);
        // A retry restages the same Draft and keeps the same claims.
        const again = await stage(scope, token, transactionIds);
        expect(again.paymentRowId).toEqual(first.paymentRowId);
        expect(await claimsOf(scope, transactionIds)).toEqual(
          transactionIds.map((externalId) => ({
            externalId,
            entityId: `${first.paymentRowId}:${externalId}`
          }))
        );
      }
    );

    paymentTest(
      "refuses a transaction already booked as a charge, and stages nothing",
      async (scope) => {
        const { db, fixture } = scope;
        const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
        const transactionIds = [`${token}:tx-a`];
        await stageInvoice(scope, token);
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

        await expect(stage(scope, token, transactionIds)).rejects.toThrow(
          `is already booked as Draft charge ${token}-CHG. Delete that charge, then sync again`
        );
        const payments = await db
          .selectFrom("payment")
          .select("id")
          .where("companyId", "=", fixture.companyId)
          .where("reference", "=", `${token}:card`)
          .execute();
        expect(payments).toEqual([]);
        expect(await claimsOf(scope, transactionIds)).toEqual([]);
      }
    );

    paymentTest(
      "refuses a transaction another payment claimed",
      async (scope) => {
        const token = `RAMP-REIMB-TEST-${crypto.randomUUID()}`;
        const transactionIds = [`${token}:tx-a`];
        await stageInvoice(scope, token);
        const first = await stage(scope, token, transactionIds);
        await expect(stage(scope, token, transactionIds, "-2")).rejects.toThrow(
          "already paid another bill payment"
        );
        expect(await claimsOf(scope, transactionIds)).toEqual([
          {
            externalId: transactionIds[0],
            entityId: `${first.paymentRowId}:${transactionIds[0]}`
          }
        ]);
      }
    );
  });
});
