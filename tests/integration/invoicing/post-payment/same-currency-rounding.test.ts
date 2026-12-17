// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A payment in the currency of its invoice moves no exchange rate. What its
// settlement stores as FX is rounding: cash in whole cents against a carrying
// value with more decimals. The payment journal books it to the Rounding
// Account. Only a difference between two rates books to realized FX, and an
// FX default is held to its class only when the journal books it.

import { round } from "@carbon/database/precision";
import {
  type Company,
  stampCutover,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { getApTieOut } from "~/modules/invoicing/invoicing.server";
import {
  getForceDeleteDocument,
  postPaymentTransaction,
  postPurchaseInvoice,
  postSalesInvoice,
  unapplyForceDeleteSettlements
} from "~/modules/invoicing/invoicing.service";
import { resolveForceDeleteReversalAccounting } from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";

const CLASS_REFUSAL = "Payment account class does not match its posting role";

/** Gives the company a Rounding Account and realized FX accounts of their
 *  own class, as the seeded chart has (7050 Expense, 4120 Revenue, 7060
 *  Expense). */
async function roundingBooks(company: Company) {
  const ids = {
    rounding: `${company.prefix}-rounding`,
    gain: `${company.prefix}-fx-gain`,
    loss: `${company.prefix}-fx-loss`
  };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        (
          [
            [ids.rounding, "Rounding Account", "Expense"],
            [ids.gain, "Realized FX Gain", "Revenue"],
            [ids.loss, "Realized FX Loss", "Expense"]
          ] as const
        ).map(([id, name, accountClass]) => ({
          id,
          name,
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
        roundingAccount: ids.rounding,
        realizedExchangeGainAccount: ids.gain,
        realizedExchangeLossAccount: ids.loss
      })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return ids;
}

/** A posted base-currency purchase invoice of one G/L line per unit price. */
async function postedPurchaseInvoice(company: Company, unitPrices: number[]) {
  const invoiceId = `${company.prefix}-bill-${crypto.randomUUID()}`;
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
        invoiceId,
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
        supplierShippingCost: 0
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        unitPrices.map((supplierUnitPrice) => ({
          invoiceId,
          invoiceLineType: "G/L Account" as const,
          accountId: company.account("supplies"),
          quantity: 1,
          supplierUnitPrice,
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

/** A posted base-currency sales invoice of one service line per
 *  [quantity, unit price]. */
async function postedSalesInvoice(
  company: Company,
  lines: [quantity: number, unitPrice: number][]
) {
  const invoiceId = `${company.prefix}-invoice-${crypto.randomUUID()}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values(
        lines.map(([quantity, unitPrice]) => ({
          invoiceId,
          invoiceLineType: "Service" as const,
          itemId: company.serviceId,
          quantity,
          unitPrice,
          exchangeRate: 1,
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
  return invoiceId;
}

/** A Draft base-currency payment of `amount`, all of it applied to the
 *  invoice. */
async function draftPayment(
  company: Company,
  target: { purchaseInvoiceId: string } | { salesInvoiceId: string },
  amount: number
) {
  const paymentId = `${company.prefix}-payment-${crypto.randomUUID()}`;
  const isAR = "salesInvoiceId" in target;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId,
        paymentType: isAR ? "Receipt" : "Disbursement",
        customerId: isAR ? company.customerId : null,
        supplierId: isAR ? null : company.supplierId,
        paymentDate: company.today,
        postingDate: company.today,
        currencyCode: "USD",
        totalAmount: amount,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        ...(isAR
          ? { targetSalesInvoiceId: target.salesInvoiceId }
          : { targetPurchaseInvoiceId: target.purchaseInvoiceId }),
        sourceAmount: amount,
        appliedAmount: amount,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return paymentId;
}

function postOrVoid(
  company: Company,
  paymentId: string,
  type: "post" | "void" = "post"
) {
  return postPaymentTransaction(company.db, {
    type,
    paymentId,
    companyId: company.companyId,
    userId: USER,
    today: company.today
  });
}

/** A journal's lines, by description, with amounts as stored. */
async function linesOf(
  f: { db: Company["db"]; companyId: string },
  journalId: string | null
) {
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", journalId!)
    .execute();
  return lines.sort(
    (a, b) =>
      (a.description ?? "").localeCompare(b.description ?? "") ||
      a.amount - b.amount
  );
}

async function purchaseInvoiceState(company: Company, invoiceId: string) {
  return company.db
    .selectFrom("purchaseInvoices")
    .select(["status", "balance"])
    .where("id", "=", invoiceId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
}

/** Pays a purchase invoice of 30.00 + 20.8333 (payables 50.8333, shown as
 *  50.83) with 50.83. */
async function paySubCentBill(company: Company) {
  const invoiceId = await postedPurchaseInvoice(company, [30, 20.8333]);
  const open = await purchaseInvoiceState(company, invoiceId);
  const paymentId = await draftPayment(
    company,
    { purchaseInvoiceId: invoiceId },
    50.83
  );
  const { journalId } = await postOrVoid(company, paymentId);
  return { invoiceId, open, paymentId, journalId };
}

test("a same-currency payment of a sub-cent bill books its 0.0033 to the Rounding Account, not realized FX", async ({
  company
}) => {
  await stampCutover(company);
  const accounts = await roundingBooks(company);
  const { invoiceId, paymentId, journalId } = await paySubCentBill(company);

  // Payables release the whole 50.8333 against 50.83 of cash. The 0.0033
  // gain credits Rounding, an Expense account: stored negative.
  expect(await linesOf(company, journalId)).toEqual([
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
    { accountId: accounts.rounding, amount: -0.0033, description: "Rounding" }
  ]);
  // The settlement keeps the carrying difference the aging reads.
  expect(
    await company.db
      .selectFrom("invoiceSettlement")
      .select(["appliedAmount", "sourceAmount", "fxGainLossAmount"])
      .where("paymentId", "=", paymentId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([
    { appliedAmount: 50.8333, sourceAmount: 50.83, fxGainLossAmount: 0.0033 }
  ]);
  expect(await purchaseInvoiceState(company, invoiceId)).toEqual({
    status: "Paid",
    balance: 0
  });
});

test("a same-currency receipt of a sub-cent sales invoice books its residual to the Rounding Account", async ({
  company
}) => {
  await stampCutover(company);
  const accounts = await roundingBooks(company);
  // 3 × 0.333 + 7 × 1.115 books receivables at 8.804, shown as 8.80.
  const invoiceId = await postedSalesInvoice(company, [
    [3, 0.333],
    [7, 1.115]
  ]);
  const paymentId = await draftPayment(
    company,
    { salesInvoiceId: invoiceId },
    8.8
  );
  const { journalId } = await postOrVoid(company, paymentId);

  // The 0.004 loss debits Rounding, an Expense account: stored positive.
  expect(await linesOf(company, journalId)).toEqual([
    {
      accountId: company.account("receivables"),
      amount: -8.804,
      description: "Accounts Receivable"
    },
    {
      accountId: company.account("bank"),
      amount: 8.8,
      description: "Bank / Cash"
    },
    { accountId: accounts.rounding, amount: 0.004, description: "Rounding" }
  ]);
  expect(
    await company.db
      .selectFrom("salesInvoices")
      .select(["status", "balance"])
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Paid", balance: 0 });
});

/** Points the Rounding Account default at `accountId`. */
async function roundingDefault(
  company: { db: Company["db"]; companyId: string },
  accountId: string
) {
  await company.db
    .updateTable("accountDefault")
    .set({ roundingAccount: accountId })
    .where("companyId", "=", company.companyId)
    .execute();
}

/** The journal's debits less its credits, each line read by its account's
 *  class, as the trial balance reads them. */
async function debitsLessCredits(company: Company, journalId: string | null) {
  const lines = await company.db
    .selectFrom("journalLine")
    .innerJoin("account", "account.id", "journalLine.accountId")
    .select(["journalLine.amount", "account.class"])
    .where("journalLine.companyId", "=", company.companyId)
    .where("journalLine.journalId", "=", journalId!)
    .execute();
  return round(
    lines.reduce(
      (sum, line) =>
        sum +
        (line.class === "Asset" || line.class === "Expense"
          ? line.amount
          : -line.amount),
      0
    )
  );
}

test("a Liability Rounding Account takes a same-currency payment's rounding difference", async ({
  company,
  as
}) => {
  await stampCutover(company);
  await roundingBooks(company);
  // An imported chart can carry its rounding account as a current liability.
  const liability = `${company.prefix}-rounding-liability`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("account")
      .values({
        id: liability,
        name: "Rounding",
        class: "Liability",
        incomeBalance: "Balance Sheet",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute()
  );
  await roundingDefault(company, liability);

  const { journalId } = await paySubCentBill(company);

  // The 0.0033 gain credits the Liability account: stored positive.
  expect(await linesOf(company, journalId)).toEqual([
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
    { accountId: liability, amount: 0.0033, description: "Rounding" }
  ]);
  expect(await debitsLessCredits(company, journalId)).toBe(0);
  expect(
    unwrap(await getApTieOut(as.system(), { asOfDate: company.today }))
  ).toEqual({ subledgerBalance: 0, glBalance: 0, variance: 0 });
});

const ROUNDING_ACCOUNT_REFUSAL =
  "Set an account other than a bank, receivables, payables or prepayment account as the Rounding Account in Account Defaults.";

/** A Liability account of its own, set as the Customer Prepayments default. */
async function customerPrepayments(company: Company) {
  const id = `${company.prefix}-customer-prepayments`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("account")
      .values({
        id,
        name: "Customer Prepayments",
        class: "Liability",
        incomeBalance: "Balance Sheet",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({ prepaymentAccount: id })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return id;
}

async function paymentState(company: Company, paymentId: string) {
  return company.db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "=", paymentId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
}

// A subledger or the bank holds each of these balances. Rounding booked to
// one moves it away from what holds it, on any payment, not only on one the
// account is the control account of.
test.for([
  ["its payables account", (company: Company) => company.account("payables")],
  [
    "the receivables account",
    (company: Company) => company.account("receivables")
  ],
  [
    "the bank account it pays from",
    (company: Company) => company.account("bank")
  ],
  ["the Customer Prepayments account", customerPrepayments]
] as const)(
  "a supplier payment refuses a Rounding Account that is %s",
  async ([, accountOf], { company }) => {
    await stampCutover(company);
    await roundingBooks(company);
    await roundingDefault(company, await accountOf(company));
    const invoiceId = await postedPurchaseInvoice(company, [30, 20.8333]);
    const paymentId = await draftPayment(
      company,
      { purchaseInvoiceId: invoiceId },
      50.83
    );

    await expect(postOrVoid(company, paymentId)).rejects.toThrow(
      ROUNDING_ACCOUNT_REFUSAL
    );
    expect(await paymentState(company, paymentId)).toEqual({
      status: "Draft",
      journalId: null
    });
  }
);

test("a payment that leaves a rounding difference refuses a Rounding Account that is not active", async ({
  company
}) => {
  await stampCutover(company);
  const accounts = await roundingBooks(company);
  await company.db
    .updateTable("account")
    .set({ active: false })
    .where("id", "=", accounts.rounding)
    .where("companyGroupId", "=", company.groupId)
    .execute();
  const invoiceId = await postedPurchaseInvoice(company, [30, 20.8333]);
  const paymentId = await draftPayment(
    company,
    { purchaseInvoiceId: invoiceId },
    50.83
  );

  // The refusal names the account: a payment in whole cents never used it.
  await expect(postOrVoid(company, paymentId)).rejects.toThrow(
    "Set an active posting account as the Rounding Account in Account Defaults."
  );
  expect(await paymentState(company, paymentId)).toEqual({
    status: "Draft",
    journalId: null
  });
});

/** Points both realized FX defaults at `gain` and `loss`. */
async function fxDefaults(f: InvoicedCompany, gain: string, loss: string) {
  await f.db
    .updateTable("accountDefault")
    .set({
      realizedExchangeGainAccount: gain,
      realizedExchangeLossAccount: loss
    })
    .where("companyId", "=", f.companyId)
    .execute();
}

test("a cross-currency payment posts its FX loss when both FX defaults share one Expense account", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await fxDefaults(company, company.account("loss"), company.account("loss"));
  // 110 EUR at 1.2 is base 91.66667 against the invoice's base 100.
  const paymentId = await company.payment({ rate: 1.2 });

  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });

  expect(await linesOf(company, journalId)).toEqual([
    {
      accountId: company.account("control"),
      amount: -100,
      description: "Accounts Receivable"
    },
    {
      accountId: company.account("bank"),
      amount: 91.66667,
      description: "Bank / Cash"
    },
    {
      accountId: company.account("loss"),
      amount: 8.33333,
      description: "Realized FX Loss"
    }
  ]);
});

test("a cross-currency payment posts its FX gain when both FX defaults share one Expense account", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await fxDefaults(company, company.account("loss"), company.account("loss"));
  // 110 EUR at 1.0 is base 110 against the invoice's base 100: a gain of 10.
  const paymentId = await company.payment({ rate: 1 });

  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });

  // The gain credits an Expense account, which stores negative.
  expect(await linesOf(company, journalId)).toEqual([
    {
      accountId: company.account("control"),
      amount: -100,
      description: "Accounts Receivable"
    },
    {
      accountId: company.account("bank"),
      amount: 110,
      description: "Bank / Cash"
    },
    {
      accountId: company.account("loss"),
      amount: -10,
      description: "Realized FX Gain"
    }
  ]);
});

test("a cross-currency payment posts its FX loss when both FX defaults share one Revenue account", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await fxDefaults(company, company.account("gain"), company.account("gain"));
  // 110 EUR at 1.2 is base 91.66667 against the invoice's base 100.
  const paymentId = await company.payment({ rate: 1.2 });

  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });

  // The loss debits a Revenue account, which stores negative.
  expect(await linesOf(company, journalId)).toEqual([
    {
      accountId: company.account("control"),
      amount: -100,
      description: "Accounts Receivable"
    },
    {
      accountId: company.account("bank"),
      amount: 91.66667,
      description: "Bank / Cash"
    },
    {
      accountId: company.account("gain"),
      amount: -8.33333,
      description: "Realized FX Loss"
    }
  ]);
});

// Rate 1.0 books a gain of 10; rate 1.2 a loss of 8.33333.
test.for([1, 1.2])(
  "a cross-currency payment refuses its FX on a shared FX default of a balance-sheet class (rate %s)",
  async (rate, { db }) => {
    const company = await createInvoicedCompany(db);
    const asset = `${company.companyId}-fx-asset`;
    await db
      .insertInto("account")
      .values({
        id: asset,
        name: "Misfiled FX",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await fxDefaults(company, asset, asset);
    const paymentId = await company.payment({ rate });

    await expect(
      postPaymentTransaction(db, { ...company.args, paymentId })
    ).rejects.toThrow(CLASS_REFUSAL);
  }
);

test("an FX gain still refuses to post to a gain default that is not a Revenue account", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const misfiled = `${company.companyId}-misfiled`;
  await db
    .insertInto("account")
    .values({
      id: misfiled,
      name: "Misfiled gain",
      class: "Expense",
      incomeBalance: "Income Statement",
      companyGroupId: company.groupId,
      createdBy: USER
    })
    .execute();
  await fxDefaults(company, misfiled, company.account("loss"));
  // 110 EUR at 1.0 is base 110 against the invoice's base 100: a gain of 10.
  const paymentId = await company.payment({ rate: 1 });

  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow(CLASS_REFUSAL);
  expect(
    await db
      .selectFrom("payment")
      .select(["status", "journalId"])
      .where("id", "=", paymentId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", journalId: null });
});

test("a void reverses the Rounding line and reopens the bill at its balance", async ({
  company
}) => {
  await stampCutover(company);
  const accounts = await roundingBooks(company);
  const { invoiceId, open, paymentId } = await paySubCentBill(company);

  const { journalId } = await postOrVoid(company, paymentId, "void");

  expect(await linesOf(company, journalId)).toEqual([
    {
      accountId: company.account("payables"),
      amount: 50.8333,
      description: "VOID: Accounts Payable"
    },
    {
      accountId: company.account("bank"),
      amount: 50.83,
      description: "VOID: Bank / Cash"
    },
    {
      accountId: accounts.rounding,
      amount: 0.0033,
      description: "VOID: Rounding"
    }
  ]);
  expect(await purchaseInvoiceState(company, invoiceId)).toEqual(open);
});

test("after a sub-cent bill is paid, payables and the supplier subledger both read zero", async ({
  company,
  as
}) => {
  await stampCutover(company);
  await roundingBooks(company);
  await paySubCentBill(company);

  expect(
    unwrap(await getApTieOut(as.system(), { asOfDate: company.today }))
  ).toEqual({ subledgerBalance: 0, glBalance: 0, variance: 0 });
});

test("a force delete's unapply books the rounding back when it reopens the bill", async ({
  company
}) => {
  await stampCutover(company);
  const accounts = await roundingBooks(company);
  const { invoiceId, paymentId } = await paySubCentBill(company);
  const document = await getForceDeleteDocument(company.db, {
    companyId: company.companyId,
    documentType: "purchaseInvoice",
    documentId: invoiceId
  });

  await unapplyForceDeleteSettlements(company.db, {
    companyId: company.companyId,
    userId: USER,
    document: document!,
    accounting: await resolveForceDeleteReversalAccounting(
      company.db,
      company.ctx
    )
  });

  const unapply = await company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("description", "like", "Unapply Payment %")
    .executeTakeFirstOrThrow();
  // Payables take the bill's 50.8333 back and hold the 50.83 of cash as
  // on-account credit. The 0.0033 gain leaves Rounding, an Expense account:
  // a debit, stored positive.
  expect(await linesOf(company, unapply.id)).toEqual([
    {
      accountId: company.account("payables"),
      amount: 50.8333,
      description: "Accounts Payable"
    },
    {
      accountId: company.account("payables"),
      amount: -50.83,
      description: "Accounts Payable (on-account credit)"
    },
    { accountId: accounts.rounding, amount: 0.0033, description: "Rounding" }
  ]);
  expect(await debitsLessCredits(company, unapply.id)).toBe(0);
  expect(await paymentState(company, paymentId)).toMatchObject({
    status: "Posted"
  });
});

/** A 50.83 EUR receipt at 1.1 with a fee withheld, posted before the cutover
 *  against an invoice carried at base 46.21212. The cutover then moves past
 *  it, so its void builds the journal again. */
async function receiptBeforeCutover(db: Company["db"]) {
  const company = await createInvoicedCompany(db);
  const rounding = `${company.companyId}-rounding`;
  const fee = `${company.companyId}-fee`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        [rounding, fee].map((id) => ({
          id,
          name: id,
          class: "Expense" as const,
          incomeBalance: "Income Statement" as const,
          companyGroupId: company.groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({ roundingAccount: rounding })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  // 50.83333 EUR at 1.1 carries base 46.21212 and shows 50.83. A 50.83 EUR
  // receipt at 1.1 is base 46.20909, less a 2.2 EUR (base 2) fee withheld.
  const invoiceId = await company.invoice({ amount: 46.21212, rate: 1.1 });
  const paymentId = await company.payment({
    amount: 50.83,
    rate: 1.1,
    sourceAmount: 50.83,
    appliedAmount: 46.21212,
    invoiceId
  });
  await postPaymentTransaction(db, {
    ...company.args,
    paymentId,
    fee: { amount: 2.2, accountId: fee, description: "Processor fee" }
  });
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: "2026-09-10" })
    .where("id", "=", company.companyId)
    .execute();
  const voidIt = () =>
    postPaymentTransaction(db, {
      ...company.args,
      today: "2026-09-12",
      type: "void",
      paymentId
    });
  return { company, paymentId, rounding, fee, voidIt };
}

test("the void of a payment before the cutover reads its fee off a journal that has a Rounding line", async ({
  db
}) => {
  const { company, rounding, fee, voidIt } = await receiptBeforeCutover(db);

  const { journalId } = await voidIt();

  expect(await linesOf(company, journalId)).toEqual([
    {
      accountId: company.account("control"),
      amount: 46.21212,
      description: "VOID: Accounts Receivable"
    },
    {
      accountId: company.account("bank"),
      amount: -44.20909,
      description: "VOID: Bank / Cash"
    },
    { accountId: fee, amount: -2, description: "VOID: Processor fee" },
    { accountId: rounding, amount: -0.00303, description: "VOID: Rounding" }
  ]);
});

test("the void of a payment before the cutover refuses a Rounding Account changed to its bank account", async ({
  db
}) => {
  const { company, paymentId, voidIt } = await receiptBeforeCutover(db);
  // The void books with today's Rounding Account, not the one it posted with.
  await roundingDefault(company, company.account("bank"));

  await expect(voidIt()).rejects.toThrow(ROUNDING_ACCOUNT_REFUSAL);
  expect(
    await db
      .selectFrom("payment")
      .select("status")
      .where("id", "=", paymentId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Posted" });
});
