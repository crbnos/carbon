// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { insertCompany, newCompany, seedBatch } from "./company";
import type { Db } from "./database";

const ACCOUNTS = {
  bank: "Asset",
  savings: "Asset",
  control: "Asset",
  sales: "Revenue",
  gain: "Revenue",
  loss: "Expense",
  discount: "Expense",
  writeoff: "Expense",
  // The segregated employee-payable control, plus a coding account for a
  // reimbursement's expense line.
  "employee-payable": "Liability",
  travel: "Expense"
} as const;

/** A company with one posted sales invoice for 100 EUR. It has a cutover and
 *  no activation stamp, so a test can still move the cutover. */
export async function createInvoicedCompany(db: Db) {
  const company = newCompany();
  const { prefix, companyId, groupId, account } = company;
  const customerId = `${prefix}-customer`;
  const invoiceId = `${prefix}-invoice`;
  const periodId = `${prefix}-period`;
  const employeeTypeId = `${prefix}-employee-type`;
  const employeeId = `${prefix}-employee`;
  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      defaults: {
        otherwise: "control",
        receivablesAccount: "control",
        salesAccount: "sales",
        bankCashAccount: "bank",
        realizedExchangeGainAccount: "gain",
        realizedExchangeLossAccount: "loss",
        customerPaymentDiscountAccount: "discount",
        customerWriteOffAccount: "writeoff",
        payablesAccount: "employee-payable",
        employeeReimbursementsPayableAccount: "employee-payable"
      },
      cutover: "2000-01-01",
      period: { startDate: "2026-09-01", endDate: "2026-09-30" },
      sequences: { journalEntry: "TEST-" },
      currencies: ["USD", "EUR"]
    });
    await trx
      .insertInto("customer")
      .values({
        id: customerId,
        name: prefix,
        companyId
      })
      .execute();
    // `employeeType` carries a SECURITY DEFINER interceptor
    // (`sync_create_employee_type_group`) that inserts a `membership` row
    // pointing at a company-level `group` the real onboarding path creates and
    // this fixture does not. `app.sync_in_progress` does not suppress it, so
    // the inserts run with triggers off, for these two alone.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: prefix,
        companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: employeeId,
        employeeTypeId,
        companyId
      })
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "TEST-INVOICE",
        customerId,
        currencyCode: "EUR",
        exchangeRate: 1.1,
        status: "Submitted",
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        quantity: 1,
        unitPrice: 100,
        unitOfMeasureCode: "EA",
        companyId,
        createdBy: "system"
      })
      .execute();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: "TEST-ORIGINAL",
        accountingPeriodId: periodId,
        companyId,
        sourceType: "Sales Invoice",
        status: "Posted",
        postingDate: "2026-09-01",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        [
          { accountId: account("control"), description: "Accounts Receivable" },
          { accountId: account("sales"), description: "Sales" }
        ].map((row) => ({
          ...row,
          amount: 100,
          quantity: 1,
          documentType: "Invoice" as const,
          documentId: invoiceId,
          journalLineReference: `${prefix}-reference`,
          journalId: journal.id,
          companyId
        }))
      )
      .execute();
  });
  const args = {
    type: "post" as const,
    companyId,
    userId: "system",
    today: "2026-09-07"
  };
  return {
    db,
    args,
    companyId,
    groupId,
    invoiceId,
    customerId,
    employeeId,
    account,
    async payment(
      input: {
        amount?: number;
        rate?: number;
        status?: "Draft" | "Posted";
        sourceAmount?: number;
        appliedAmount?: number;
        targetRate?: number;
        noApplication?: boolean;
        sourcePaymentId?: string;
        invoiceId?: string;
        /** Defaults to 2026-09-01; a payment posts on it. */
        paymentDate?: string;
      } = {}
    ) {
      const id = `${prefix}-payment-${crypto.randomUUID()}`;
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("payment")
          .values({
            id,
            paymentId: id,
            paymentType: "Receipt",
            customerId,
            paymentDate: input.paymentDate ?? "2026-09-01",
            postingDate: "2026-09-01",
            currencyCode: "EUR",
            totalAmount: input.amount ?? 110,
            exchangeRate: input.rate ?? 1.1,
            bankAccount: account("bank"),
            status: input.status ?? "Draft",
            companyId,
            createdBy: "system"
          })
          .execute();
        if (!input.noApplication) {
          await trx
            .insertInto("invoiceSettlement")
            .values({
              paymentId: id,
              targetSalesInvoiceId: input.invoiceId ?? invoiceId,
              sourceAmount: input.sourceAmount ?? 110,
              appliedAmount: input.appliedAmount ?? 100,
              sourcePaymentId: input.sourcePaymentId,
              sourceExchangeRate: 99,
              targetExchangeRate: input.targetRate ?? 99,
              appliedDate: "2026-09-01",
              companyId,
              createdBy: "system"
            })
            .execute();
        }
      });
      return id;
    },
    /** A POSTED reimbursement with one expense coding line and the journal the
     *  post-reimbursement path would have written — the employee payable
     *  CREDITED for the total, which is the carrying value a payout draws
     *  down. `payableAccountId` is stamped on the row, as posting does.
     *
     *  `reimbursement_draft_guard` forbids inserting anything but a Draft and
     *  only allows the Draft → Posted transition to also change `journalId`,
     *  `postingDate` and `payableAccountId` — so this seeds exactly the way
     *  the real posting path does rather than fighting the trigger.
     *
     *  `journalPayableAccountId` lets a test book the journal to a DIFFERENT
     *  account than the row records, which is the divergence the payout must
     *  refuse. */
    async reimbursement(
      input: {
        amount?: number;
        rate?: number;
        status?: "Draft" | "Posted";
        payableAccountId?: string;
        journalPayableAccountId?: string;
        controlDescription?: string;
        withJournal?: boolean;
      } = {}
    ) {
      const id = `${prefix}-reimbursement-${crypto.randomUUID()}`;
      const amount = input.amount ?? 620;
      const rate = input.rate ?? 1;
      const status = input.status ?? "Posted";
      const payableAccountId =
        input.payableAccountId ?? account("employee-payable");
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("reimbursement")
          .values({
            id,
            reimbursementId: id,
            employeeId,
            status: "Draft",
            reimbursementDate: "2026-09-01",
            currencyCode: "EUR",
            exchangeRate: rate,
            amount,
            companyId,
            createdBy: "system"
          })
          .execute();
        await trx
          .insertInto("reimbursementLine")
          .values({
            reimbursementId: id,
            accountId: account("travel"),
            amount,
            companyId,
            createdBy: "system"
          })
          .execute();
        if (status === "Draft") return;
        let journalId: string | null = null;
        if (input.withJournal !== false) {
          const journal = await trx
            .insertInto("journal")
            .values({
              journalEntryId: id,
              accountingPeriodId: periodId,
              companyId,
              sourceType: "Reimbursement",
              status: "Posted",
              postingDate: "2026-09-01",
              createdBy: "system"
            })
            .returning("id")
            .executeTakeFirstOrThrow();
          journalId = journal.id;
          // Natural-balance signed, exactly as build-reimbursement-journal
          // emits: the expense coding line DEBITED — `debit("expense", x)` is
          // `+x`, since a POSITIVE amount on an Expense account is a debit —
          // and the payable CREDITED, `credit("liability", x)` also `+x`.
          // Both store positive here; the sign alone does not tell you the
          // side, the account's class does.
          await trx
            .insertInto("journalLine")
            .values(
              [
                {
                  accountId: account("travel"),
                  description: "Travel",
                  amount: amount / rate
                },
                {
                  accountId: input.journalPayableAccountId ?? payableAccountId,
                  description:
                    input.controlDescription ??
                    "Employee reimbursement payable",
                  amount: amount / rate
                }
              ].map((row) => ({
                ...row,
                quantity: 1,
                documentType: "Reimbursement" as const,
                documentId: id,
                journalLineReference: id,
                journalId: journal.id,
                companyId
              }))
            )
            .execute();
        }
        // `reimbursement_lifecycle_audit_check` requires postingDate/postedAt/
        // postedBy on a Posted row; all three are in the draft guard's allowed
        // change set for the Draft -> Posted transition.
        await trx
          .updateTable("reimbursement")
          .set({
            status: "Posted",
            postingDate: "2026-09-01",
            postedAt: "2026-09-01T00:00:00Z",
            postedBy: "system",
            payableAccountId,
            journalId
          })
          .where("id", "=", id)
          .where("companyId", "=", companyId)
          .execute();
      });
      return id;
    },
    /** A Draft employee disbursement with one application against a
     *  reimbursement. Rates are deliberately forged (99) so the posting path
     *  has to overwrite them, like the AR `payment()` helper. */
    async reimbursementPayment(input: {
      reimbursementId: string;
      amount?: number;
      rate?: number;
      appliedAmount?: number;
      sourceAmount?: number;
      discountAmount?: number;
      noApplication?: boolean;
    }) {
      const id = `${prefix}-payout-${crypto.randomUUID()}`;
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("payment")
          .values({
            id,
            paymentId: id,
            paymentType: "Disbursement",
            employeeId,
            paymentDate: "2026-09-01",
            currencyCode: "EUR",
            totalAmount: input.amount ?? 620,
            exchangeRate: input.rate ?? 1,
            bankAccount: account("bank"),
            status: "Draft",
            companyId,
            createdBy: "system"
          })
          .execute();
        if (input.noApplication) return;
        await trx
          .insertInto("invoiceSettlement")
          .values({
            paymentId: id,
            targetReimbursementId: input.reimbursementId,
            sourceAmount: input.sourceAmount ?? null,
            appliedAmount: input.appliedAmount ?? 620,
            discountAmount: input.discountAmount ?? 0,
            sourceExchangeRate: 99,
            targetExchangeRate: 99,
            appliedDate: "2026-09-01",
            companyId,
            createdBy: "system"
          })
          .execute();
      });
      return id;
    },
    async invoice(
      input: {
        amount?: number;
        rate?: number;
        controlDescription?: string;
      } = {}
    ) {
      const id = `${prefix}-invoice-${crypto.randomUUID()}`;
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("salesInvoice")
          .values({
            id,
            invoiceId: id,
            customerId,
            currencyCode: "EUR",
            exchangeRate: input.rate ?? 1.1,
            status: "Submitted",
            companyId,
            createdBy: "system"
          })
          .execute();
        await trx
          .insertInto("salesInvoiceLine")
          .values({
            invoiceId: id,
            invoiceLineType: "Service",
            quantity: 1,
            unitPrice: input.amount ?? 100,
            unitOfMeasureCode: "EA",
            companyId,
            createdBy: "system"
          })
          .execute();
        const journal = await trx
          .insertInto("journal")
          .values({
            journalEntryId: id,
            accountingPeriodId: periodId,
            companyId,
            sourceType: "Sales Invoice",
            status: "Posted",
            postingDate: "2026-09-01",
            createdBy: "system"
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("journalLine")
          .values(
            [
              {
                accountId: account("control"),
                description: input.controlDescription ?? "Accounts Receivable"
              },
              { accountId: account("sales"), description: "Sales" }
            ].map((row) => ({
              ...row,
              amount: input.amount ?? 100,
              quantity: 1,
              documentType: "Invoice" as const,
              documentId: id,
              journalLineReference: id,
              journalId: journal.id,
              companyId
            }))
          )
          .execute();
      });
      return id;
    }
  };
}

export type InvoicedCompany = Awaited<ReturnType<typeof createInvoicedCompany>>;
