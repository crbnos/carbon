// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A sandbox company holds a copy of live data, so its mail reaches only its own
// people. Only Carbon staff may turn that off, and a document is refused
// before anything is posted when it could not go out the way it was asked to.

import { type Company, seed } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as invoicing from "~/modules/invoicing/invoicing.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";
import * as sales from "~/modules/sales/sales.server";
import * as settings from "~/modules/settings/settings.server";

const COMPANY_EDIT = { "settings.company": "all" } as const;

/** A user with this email, so the staff check reads it from the database. */
async function userWithEmail(f: Company, name: string, email: string) {
  const id = `${f.prefix}-${name}`;
  await seed(f, (trx) =>
    trx.insertInto("user").values({ id, email }).execute()
  );
  return id;
}

const sandboxOf = (f: Company) =>
  f.db
    .selectFrom("company")
    .select(["isSandbox", "sandboxRecipients"])
    .where("id", "=", f.companyId)
    .executeTakeFirstOrThrow();

const makeSandbox = (f: Company) =>
  seed(f, (trx) =>
    trx
      .updateTable("company")
      .set({ isSandbox: true })
      .where("id", "=", f.companyId)
      .execute()
  );

describe("sandbox flag", () => {
  // A company admin who could clear it would let a copy of live data email
  // live customers again.
  test("only Carbon staff can mark a company as a sandbox", async ({
    as,
    company
  }) => {
    const admin = await userWithEmail(
      company,
      "admin",
      `${company.prefix}-admin@example.com`
    );
    const refused = await settings.updateCompanySandbox(
      as.employee(COMPANY_EDIT, { userId: admin }),
      { isSandbox: true }
    );
    expect(refused).toBeRefused({
      category: "forbidden",
      message: "Only Carbon staff can change whether a company is a sandbox"
    });
    expect(await sandboxOf(company)).toEqual({
      isSandbox: false,
      sandboxRecipients: []
    });

    const staff = await userWithEmail(
      company,
      "staff",
      `${company.prefix}-staff@carbon.ms`
    );
    const saved = await settings.updateCompanySandbox(
      as.employee(COMPANY_EDIT, { userId: staff }),
      { isSandbox: true }
    );
    expect(saved).toBeOk({ isSandbox: true });
    expect(await sandboxOf(company)).toEqual({
      isSandbox: true,
      sandboxRecipients: []
    });
  });

  // A live company emails anyone: an allowlist there would mean nothing.
  test("a live company has no recipient allowlist", async ({ as, company }) => {
    const result = await settings.updateSandboxRecipients(
      as.employee(COMPANY_EDIT),
      { sandboxRecipients: ["@example.com"] }
    );
    expect(result).toBeRefused({
      category: "rule",
      message: "Only a sandbox company has a recipient allowlist"
    });
    expect(await sandboxOf(company)).toEqual({
      isSandbox: false,
      sandboxRecipients: []
    });
  });
});

describe("sending documents", () => {
  const NO_EMAIL =
    "Email isn't set up for this company, so this can't be emailed. Send it without email, or set up Email in Settings → Integrations.";

  // Without it the email job sends nothing while the document reads as sent.
  test("a document is not emailed by a company with no Email set up", async ({
    as
  }) => {
    const result = await sales.finalizeAndSendQuote(
      as.employee({ "sales.quotes": "all" }),
      { quoteId: "none", notification: "Email", customerContact: "none" }
    );
    expect(result).toBeRefused({ category: "rule", message: NO_EMAIL });
  });

  test("an approved purchase order is not emailed by a company with no Email set up", async ({
    as
  }) => {
    const result = await purchasing.decidePurchaseOrderApproval(
      as.employee({ "purchasing.purchaseOrders": "all" }),
      {
        purchaseOrderId: "none",
        approvalRequestId: "none",
        decision: "Approved",
        notification: "Email",
        supplierContact: "none"
      }
    );
    expect(result).toBeRefused({ category: "rule", message: NO_EMAIL });
  });

  test("a finalized purchase order is not emailed by a company with no Email set up", async ({
    as
  }) => {
    const result = await purchasing.finalizePurchaseOrderAndNotify(
      as.employee({ "purchasing.purchaseOrders": "all" }),
      {
        purchaseOrderId: "none",
        notification: "Email",
        supplierContact: "none"
      }
    );
    expect(result).toBeRefused({ category: "rule", message: NO_EMAIL });
  });

  test("a rejected purchase order emails nobody, so it needs no Email", async ({
    as
  }) => {
    const result = await purchasing.decidePurchaseOrderApproval(
      as.employee({ "purchasing.purchaseOrders": "all" }),
      {
        purchaseOrderId: "none",
        approvalRequestId: "none",
        decision: "Rejected",
        notification: "Email",
        supplierContact: "none"
      }
    );
    expect(result).toBeRefused({
      category: "notFound",
      message: "Approval request not found"
    });
  });

  // Stripe emails the customer itself, so a sandbox cannot filter who gets it.
  test("a sandbox's invoice is refused through Stripe before it is posted", async ({
    as,
    company
  }) => {
    await makeSandbox(company);
    const result = await invoicing.postSalesInvoice(
      as.employee({ "invoicing.salesInvoices": "all" }),
      {
        invoiceId: "none",
        notification: "Stripe",
        customerContact: "none",
        stripeCustomerAction: "create"
      }
    );
    expect(result).toBeRefused({
      category: "rule",
      message:
        "Sandbox: Stripe sends are blocked, because Stripe emails the customer"
    });
  });
});
