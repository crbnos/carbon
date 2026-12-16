// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A payment pulled from an accounting provider is written as a Draft at the
// cash it moved, then allocated again when it posts. A same-currency payment
// of a sub-cent bill closes the bill there, so its residual is rounding and
// books to the Rounding Account, as it does for a payment entered in Carbon.

import { upsertLocalPaymentDraft } from "@carbon/ee/accounting";
import { stampCutover, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  postPaymentTransaction,
  postPurchaseInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

test("a pulled same-currency payment of a sub-cent bill books its residual to the Rounding Account", async ({
  company
}) => {
  const { db, companyId, prefix } = company;
  await stampCutover(company);
  const rounding = `${prefix}-rounding`;
  const gain = `${prefix}-fx-gain`;
  const loss = `${prefix}-fx-loss`;
  const billId = `${prefix}-bill`;
  await seedBatch(company, async (trx) => {
    // Accounts of their own class, as the seeded chart has.
    await trx
      .insertInto("account")
      .values(
        (
          [
            [rounding, "Expense"],
            [gain, "Revenue"],
            [loss, "Expense"]
          ] as const
        ).map(([id, accountClass]) => ({
          id,
          name: id,
          class: accountClass,
          incomeBalance: "Income Statement" as const,
          companyGroupId: company.groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        roundingAccount: rounding,
        realizedExchangeGainAccount: gain,
        realizedExchangeLossAccount: loss
      })
      .where("companyId", "=", companyId)
      .execute();
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: billId,
        invoiceId: billId,
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: billId, companyId, supplierShippingCost: 0 })
      .execute();
    // 30.00 + 20.8333 books payables at 50.8333; the bill shows 50.83.
    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        [30, 20.8333].map((supplierUnitPrice) => ({
          invoiceId: billId,
          invoiceLineType: "G/L Account" as const,
          accountId: company.account("supplies"),
          quantity: 1,
          supplierUnitPrice,
          exchangeRate: 1,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId: billId },
      postPurchaseInvoice
    )
  );

  // The provider paid the 50.83 it shows.
  const draft = await db.transaction().execute((tx) =>
    upsertLocalPaymentDraft(tx, {
      providerId: "rillet",
      companyId,
      actorId: USER,
      bankAccount: company.account("bank"),
      paymentMappingId: "bill-1:pay-1",
      getNextReadableId: async () => `${prefix}-PAY-1`,
      localDocumentIds: new Map([["bill-1", billId]]),
      normalized: {
        family: "ap",
        documentRemoteId: "bill-1",
        paymentRemoteId: "pay-1",
        amount: 50.83,
        currencyCode: "USD",
        exchangeRate: null,
        paidDate: company.today,
        reference: "pay-1",
        status: "settled"
      }
    })
  );
  expect(draft.postAction).toBe("post");

  const { journalId } = await postPaymentTransaction(db, {
    type: "post",
    paymentId: draft.paymentRowId,
    companyId,
    userId: USER,
    today: company.today
  });

  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("companyId", "=", companyId)
    .where("journalId", "=", journalId!)
    .orderBy("description")
    .execute();
  expect(lines).toEqual([
    {
      accountId: company.account("payables"),
      amount: -50.8333,
      description: "Accounts Payable"
    },
    {
      accountId: company.account("bank"),
      amount: -50.83,
      description: "Bank / Cash"
    },
    { accountId: rounding, amount: -0.0033, description: "Rounding" }
  ]);
});
