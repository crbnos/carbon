// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A rounding adjustment on a purchase invoice, against the live database: one
// line on the rounding account carries the difference, a second call replaces
// it, and matching the other lines removes it. On a posted invoice the change
// is also posted, so payables and the invoice balance follow it.

import { round } from "@carbon/database/precision";
import { isServiceError } from "@carbon/database/refusal";
import {
  type Company,
  stampCutover,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  adjustPurchaseInvoiceRounding,
  postPurchaseInvoice,
  ROUNDING_LINE_DESCRIPTION
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A Draft invoice of 13 x 5.81 + 5.29 tax + 12.64 shipping (93.46). */
async function draftInvoice(company: Company) {
  const invoiceId = `${company.prefix}-rounding-invoice`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-ROUND",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({
        id: invoiceId,
        companyId: company.companyId,
        supplierShippingCost: 12.64
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "G/L Account",
        accountId: company.account("supplies"),
        quantity: 13,
        supplierUnitPrice: 5.81,
        supplierTaxAmount: 5.29,
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceId;
}

/** What the invoice's journals hold on payables (credit +) and on the
 *  rounding account (debit +), and the balance the invoice list shows. */
async function documentTotals(company: Company, invoiceId: string) {
  const sumOn = async (accountId: string) => {
    const rows = await company.db
      .selectFrom("journalLine")
      .innerJoin("journal", "journal.id", "journalLine.journalId")
      .select("journalLine.amount")
      .where("journalLine.companyId", "=", company.companyId)
      .where("journalLine.documentType", "=", "Invoice")
      .where("journalLine.documentId", "=", invoiceId)
      .where("journalLine.accountId", "=", accountId)
      // As GL balances read it (GL_JOURNAL_STATUSES).
      .where("journal.status", "in", ["Posted", "Reversed"])
      .execute();
    return round(
      rows.reduce((sum, row) => sum + Number(row.amount), 0),
      2
    );
  };
  const view = await company.db
    .selectFrom("purchaseInvoices")
    .select("balance")
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  return {
    payables: await sumOn(company.account("payables")),
    rounding: await sumOn(company.account("filler")),
    balance: round(Number(view.balance), 2)
  };
}

function roundingLines(company: Company, invoiceId: string) {
  return company.db
    .selectFrom("purchaseInvoiceLine")
    .select(["accountId", "description", "quantity", "supplierUnitPrice"])
    .where("invoiceId", "=", invoiceId)
    .where("companyId", "=", company.companyId)
    .where("accountId", "=", company.account("filler"))
    .execute();
}

describe("adjustPurchaseInvoiceRounding", () => {
  test("adds, replaces and removes one rounding line", async ({ company }) => {
    const invoiceId = await draftInvoice(company);

    expect(
      await adjustPurchaseInvoiceRounding(company.service, {
        invoiceId,
        targetTotal: 93.47
      })
    ).toEqual({ amount: 0.01 });
    // The fixture's rounding account default is its filler account.
    expect(await roundingLines(company, invoiceId)).toEqual([
      {
        accountId: company.account("filler"),
        description: ROUNDING_LINE_DESCRIPTION,
        quantity: 1,
        supplierUnitPrice: 0.01
      }
    ]);

    // Again with the same total: still one line, same amount.
    await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.47
    });
    expect(await roundingLines(company, invoiceId)).toHaveLength(1);

    await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.45
    });
    expect(
      (await roundingLines(company, invoiceId)).map((l) => l.supplierUnitPrice)
    ).toEqual([-0.01]);

    await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.46
    });
    expect(await roundingLines(company, invoiceId)).toEqual([]);

    await expect(
      adjustPurchaseInvoiceRounding(company.service, {
        invoiceId,
        targetTotal: 95
      })
    ).rejects.toThrow(/too large for a rounding adjustment/);
  });

  test("posts payables at the charged amount and leaves other lines alone", async ({
    company,
    db
  }) => {
    const invoiceId = await draftInvoice(company);
    // An ordinary expense line on the rounding account is not the
    // rounding line: the adjustment adds its own beside it.
    await seedBatch(company, (trx) =>
      trx
        .insertInto("purchaseInvoiceLine")
        .values({
          invoiceId,
          invoiceLineType: "G/L Account",
          accountId: company.account("filler"),
          description: "Card fee",
          quantity: 1,
          supplierUnitPrice: 0.3,
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

    await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.77
    });
    expect(
      (await roundingLines(company, invoiceId))
        .map((l) => [l.description, l.supplierUnitPrice])
        .sort()
    ).toEqual([
      ["Card fee", 0.3],
      [ROUNDING_LINE_DESCRIPTION, 0.01]
    ]);

    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-purchase-invoice",
        { type: "post", invoiceId },
        postPurchaseInvoice
      )
    );
    const payables = await db
      .selectFrom("journalLine")
      .select("amount")
      .where("companyId", "=", company.companyId)
      .where("documentType", "=", "Invoice")
      .where("documentId", "=", invoiceId)
      .where("accountId", "=", company.account("payables"))
      .execute();
    expect(
      round(
        payables.reduce((sum, l) => sum + Number(l.amount), 0),
        2
      )
    ).toBe(93.77);
  });

  test("posts the adjustment of a posted invoice and reverses it when removed", async ({
    company,
    db
  }) => {
    const periodId = await stampCutover(company);
    const invoiceId = await draftInvoice(company);
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-purchase-invoice",
        { type: "post", invoiceId },
        postPurchaseInvoice
      )
    );
    expect(await documentTotals(company, invoiceId)).toEqual({
      payables: 93.46,
      rounding: 0,
      balance: 93.46
    });

    // The card was charged 93.47.
    const result = await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.47
    });
    // The system holds every page: never the refusal `ctx.lacks` returns.
    if (isServiceError(result)) throw result;
    expect(result.amount).toBe(0.01);
    expect(await documentTotals(company, invoiceId)).toEqual({
      payables: 93.47,
      rounding: 0.01,
      balance: 93.47
    });
    const journal = await db
      .selectFrom("journal")
      .select(["status", "accountingPeriodId", "sourceType"])
      .where("id", "=", result.journalId!)
      .executeTakeFirstOrThrow();
    expect(journal).toEqual({
      status: "Posted",
      accountingPeriodId: periodId,
      sourceType: "Purchase Invoice"
    });

    // The same total again posts nothing.
    expect(
      await adjustPurchaseInvoiceRounding(company.service, {
        invoiceId,
        targetTotal: 93.47
      })
    ).toEqual({ amount: 0.01 });

    // Back to the computed total: the line goes and the ledger follows.
    await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.46
    });
    expect(await roundingLines(company, invoiceId)).toEqual([]);
    expect(await documentTotals(company, invoiceId)).toEqual({
      payables: 93.46,
      rounding: 0,
      balance: 93.46
    });

    await db
      .updateTable("accountingPeriod")
      .set({ closeStatus: "Closed" })
      .where("id", "=", periodId)
      .execute();
    await expect(
      adjustPurchaseInvoiceRounding(company.service, {
        invoiceId,
        targetTotal: 93.47
      })
    ).rejects.toThrow(/is closed/);
    expect(await roundingLines(company, invoiceId)).toEqual([]);
  });

  test("a void reverses the adjustment with the invoice", async ({
    company
  }) => {
    await stampCutover(company);
    const invoiceId = await draftInvoice(company);
    const post = (type: "post" | "void") =>
      invokePosting(
        handlesOf(company.ctx),
        "post-purchase-invoice",
        { type, invoiceId },
        postPurchaseInvoice
      );
    unwrap(await post("post"));
    await adjustPurchaseInvoiceRounding(company.service, {
      invoiceId,
      targetTotal: 93.47
    });
    unwrap(await post("void"));

    const { payables, rounding } = await documentTotals(company, invoiceId);
    expect({ payables, rounding }).toEqual({ payables: 0, rounding: 0 });
  });

  test("refuses a voided invoice", async ({ company, db }) => {
    const invoiceId = await draftInvoice(company);
    await db
      .updateTable("purchaseInvoice")
      .set({ status: "Voided" })
      .where("id", "=", invoiceId)
      .execute();
    await expect(
      adjustPurchaseInvoiceRounding(company.service, {
        invoiceId,
        targetTotal: 93.47
      })
    ).rejects.toThrow(/voided/);
  });
});
