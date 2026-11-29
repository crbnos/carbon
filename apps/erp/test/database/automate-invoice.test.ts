// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the recurring-billing job does to an invoice with no one to ask: post
// it, file its PDF, and send it by email or Stripe. The rules, the posting and
// the document are the real ones. Mail goes to an SMTP server here, Stripe's
// SDK talks to a server here, and the stack's storage is answered here.
import { createServer } from "node:http";
import { registerPostings } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import type { KyselyDatabase } from "@carbon/database/client";
import { createClient } from "@supabase/supabase-js";
import {
  type Insertable,
  Kysely,
  PostgresDialect,
  sql,
  type Updateable
} from "kysely";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";
import {
  attachPostedInvoicePdf,
  emailPostedInvoice,
  INVOICE_POST_INTERRUPTED,
  INVOICE_SEND_NO_EMAIL,
  INVOICE_SEND_NO_STRIPE,
  INVOICE_SEND_STRIPE_NOT_CONNECTED,
  invoiceSentStampFailed,
  postSalesInvoiceUnattended,
  resolveInvoiceAutomation,
  sendPostedInvoiceViaStripe
} from "@packages/jobs/src/invoicing/automate-invoice";
import { stripe } from "@packages/stripe/src/stripe.server";
import { postings } from "~/modules/postings.server";
import { receivedEvents } from "../inngest-receiver";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  stampCutover,
  USER
} from "./fixtures/always-post";
import { withRefusedWrites } from "./fixtures/local-database";
import { type TwoCompanies, twoCompanyTest } from "./two-companies";

// Read once, at import.
const smtp = await vi.hoisted(async () => {
  const { startSmtp } = await import(
    "@packages/lib/src/smtp-test-fixture"
  );
  const server = await startSmtp();
  vi.stubEnv("SMTP_HOST", server.host);
  vi.stubEnv("SMTP_PORT", String(server.port));
  vi.stubEnv("SMTP_USER", "");
  vi.stubEnv("SMTP_FROM", "Carbon <no-reply@carbon.ms>");
  vi.stubEnv("TENANT_TYPE", "single");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_local");
  vi.stubEnv("CARBON_EDITION", "enterprise");
  return server;
});

registerPostings(postings);

type StripeRequest = { path: string; account: string; body: URLSearchParams };

/** Stripe's API: one invoice, which totals the items put on it. */
const stripeApi = {
  requests: [] as StripeRequest[],
  refusal: undefined as string | undefined
};
const stripeServer = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    const path = `${request.method} ${request.url?.split("?")[0]}`;
    stripeApi.requests.push({
      path,
      account: String(request.headers["stripe-account"]),
      body: new URLSearchParams(body)
    });
    response.setHeader("content-type", "application/json");
    if (stripeApi.refusal) {
      response.statusCode = 400;
      response.end(
        JSON.stringify({
          error: { type: "invalid_request_error", message: stripeApi.refusal }
        })
      );
      return;
    }
    const total = stripeApi.requests
      .filter((one) => one.path === "POST /v1/invoiceitems")
      .reduce(
        (sum, { body: item }) =>
          sum +
          Number(item.get("unit_amount_decimal")) *
            Number(item.get("quantity_decimal")),
        0
      );
    response.end(JSON.stringify({ id: "in_1", object: "invoice", total }));
  });
});

beforeAll(async () => {
  await new Promise<void>((listening) =>
    stripeServer.listen(0, "127.0.0.1", listening)
  );
  const sdk = stripe as unknown as {
    _setApiField(key: string, value: unknown): void;
  };
  sdk._setApiField("host", "127.0.0.1");
  sdk._setApiField("protocol", "http");
  sdk._setApiField(
    "port",
    (stripeServer.address() as { port: number }).port
  );
});

beforeEach(() => {
  smtp.received.length = 0;
  smtp.refusal = undefined;
  stripeApi.requests = [];
  stripeApi.refusal = undefined;
});

afterAll(() => {
  smtp.close();
  stripeServer.close();
  vi.unstubAllEnvs();
});

/** The service role's client, with the files it uploads kept, and the sent
 *  stamp refused when `refuseStamp`. */
function jobClient({ refuseStamp = false } = {}) {
  const uploads: { path: string; type: string | null; start: string }[] = [];
  const client = createClient<Database>(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: async (input, init) => {
          const { pathname } = new URL(
            input instanceof Request ? input.url : String(input)
          );
          if (pathname.startsWith("/storage/v1/object/")) {
            const bytes = Buffer.from(init?.body as Uint8Array);
            uploads.push({
              path: decodeURIComponent(pathname),
              type: new Headers(init?.headers).get("content-type"),
              start: bytes.subarray(0, 4).toString()
            });
            return Response.json({ Id: "1", Key: pathname });
          }
          if (
            refuseStamp &&
            init?.method === "PATCH" &&
            String(init.body).includes("sentAt")
          ) {
            return Response.json(
              { message: "connection reset" },
              { status: 500 }
            );
          }
          return fetch(input, init);
        }
      }
    }
  );
  return { client, uploads };
}

type InvoiceRow = Partial<Insertable<KyselyDatabase["salesInvoice"]>>;

const invoiceId = (f: Fixture) => `${f.prefix}-invoice`;

/** Rows as they are, whatever the triggers would do to them. */
const put = <T extends keyof KyselyDatabase & string>(
  f: Fixture,
  table: T,
  row: Insertable<KyselyDatabase[T]>
) =>
  seed(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto(table)
      .values(row as never)
      .execute();
  });

const change = <T extends keyof KyselyDatabase & string>(
  f: Fixture,
  table: T,
  id: string,
  set: Updateable<KyselyDatabase[T]>
) =>
  seed(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    // Typed by the parameters; the builder takes one table's type, since a
    // union of every table's columns is too deep.
    await trx
      .updateTable(table as "salesInvoice")
      .set(set as never)
      .where("id", "=", id)
      .execute();
  });

/** A Draft invoice of one service at 100.00, to a customer whose invoice
 *  contact is ap@buyer.com. */
async function draft(f: Fixture, row: InvoiceRow = {}) {
  const id = invoiceId(f);
  const by = { companyId: f.companyId, createdBy: USER };
  await put(f, "contact", {
    id: `${f.prefix}-contact`,
    companyId: f.companyId,
    email: "ap@buyer.com",
    firstName: "Ana",
    lastName: "Buyer",
    isCustomer: true
  });
  await put(f, "customerContact", {
    id: `${f.prefix}-customer-contact`,
    customerId: f.customerId,
    contactId: `${f.prefix}-contact`,
    companyId: f.companyId
  });
  await put(f, "salesInvoice", {
    id,
    invoiceId: "INV-1",
    customerId: f.customerId,
    invoiceCustomerId: f.customerId,
    invoiceCustomerContactId: `${f.prefix}-customer-contact`,
    opportunityId: `${f.prefix}-opportunity`,
    currencyCode: "USD",
    exchangeRate: 1,
    status: "Draft",
    ...by,
    ...row
  });
  await put(f, "salesInvoiceShipment", { id, shippingCost: 0, ...by });
  await put(f, "salesInvoiceLine", {
    invoiceId: id,
    invoiceLineType: "Service",
    itemId: f.serviceId,
    quantity: 1,
    unitPrice: 100,
    exchangeRate: 1,
    unitOfMeasureCode: "EA",
    ...by
  });
  return id;
}

/** The invoice, as posting leaves it, with no journal behind it. */
const posted = (f: Fixture, row: InvoiceRow = {}) =>
  draft(f, { status: "Submitted", ...row });

const invoiceOf = (f: Fixture) =>
  f.db
    .selectFrom("salesInvoice")
    .select([
      "status",
      "automationHoldReason",
      "sentAt",
      "sentTo",
      "sendError"
    ])
    .where("id", "=", invoiceId(f))
    .executeTakeFirstOrThrow();

const documentsOf = (f: Fixture) =>
  f.db
    .selectFrom("document")
    .select([
      "path",
      "name",
      "type",
      "sourceDocument",
      "sourceDocumentId",
      "readGroups",
      "writeGroups",
      "createdBy"
    ])
    .where("companyId", "=", f.companyId)
    .execute();

const NOT_SENT = { sentAt: null, sentTo: null };

// ---------------------------------------------------------------------------
// Which invoices are automated
// ---------------------------------------------------------------------------

const contract = (
  f: Fixture,
  row: Partial<Insertable<KyselyDatabase["customerContract"]>> = {}
) =>
  put(f, "customerContract", {
    id: `${f.prefix}-contract`,
    customerContractId: "C-1",
    name: "Contract",
    customerId: f.customerId,
    closeDate: "2026-01-01",
    startDate: "2026-01-01",
    currencyCode: "USD",
    companyId: f.companyId,
    createdBy: USER,
    ...row
  });

const agreement = (
  f: Fixture,
  row: Partial<Insertable<KyselyDatabase["rentalAgreement"]>> = {}
) =>
  put(f, "rentalAgreement", {
    id: `${f.prefix}-agreement`,
    rentalAgreementId: "RA-1",
    customerId: f.customerId,
    locationId: f.locationId,
    startDate: "2026-01-01",
    currencyCode: "USD",
    discountRate: 0,
    companyId: f.companyId,
    createdBy: USER,
    ...row
  } as Insertable<KyselyDatabase["rentalAgreement"]>);

const billAgreement = (f: Fixture, agreementId: string) =>
  seed(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("salesInvoiceLine")
      .set({ rentalAgreementId: agreementId })
      .where("invoiceId", "=", invoiceId(f))
      .execute();
  });

twoCompanyTest(
  "an invoice follows its contract's mode, else its rental agreement's",
  async (t) => {
    const f = t.ours;
    await draft(f);
    const mode = () =>
      resolveInvoiceAutomation(t.client, f.companyId, invoiceId(f));
    expect(await mode()).toBeNull();

    await agreement(f, { invoiceAutomation: "Post and Email" });
    await billAgreement(f, `${f.prefix}-agreement`);
    expect(await mode()).toBe("Post and Email");

    await contract(f, { invoiceAutomation: "Post and Send via Stripe" });
    await change(f, "salesInvoice", invoiceId(f), {
      customerContractId: `${f.prefix}-contract`
    });
    expect(await mode()).toBe("Post and Send via Stripe");
  }
);

twoCompanyTest(
  "another company's invoice, contract and agreement decide nothing",
  async (t) => {
    await draft(t.ours);
    await draft(t.theirs);
    await contract(t.theirs, { invoiceAutomation: "Post" });
    await agreement(t.theirs, { invoiceAutomation: "Post" });
    const mode = (id: string) =>
      resolveInvoiceAutomation(t.client, t.ours.companyId, id);

    await billAgreement(t.theirs, `${t.theirs.prefix}-agreement`);
    expect(await mode(invoiceId(t.theirs))).toBeNull();

    // Nor does theirs that names our contract.
    await contract(t.ours, { invoiceAutomation: "Post" });
    await change(t.theirs, "salesInvoice", invoiceId(t.theirs), {
      customerContractId: `${t.ours.prefix}-contract`
    });
    expect(await mode(invoiceId(t.theirs))).toBeNull();

    await billAgreement(t.ours, `${t.theirs.prefix}-agreement`);
    expect(await mode(invoiceId(t.ours))).toBeNull();

    await change(t.ours, "salesInvoice", invoiceId(t.ours), {
      customerContractId: `${t.theirs.prefix}-contract`
    });
    expect(await mode(invoiceId(t.ours))).toBeNull();
  }
);

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

const post = (t: TwoCompanies, f: Fixture = t.ours, db = f.db) =>
  postSalesInvoiceUnattended({
    client: t.client,
    db,
    companyId: t.ours.companyId,
    invoiceId: invoiceId(f)
  });

const momentsOf = async (f: Fixture) =>
  (await receivedEvents({ companyId: f.companyId })).filter(
    ({ data }) => data.moment === "invoicing.salesInvoicePosted"
  );

const journalsOf = (f: Fixture) =>
  f.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();

twoCompanyTest("a Draft is posted, and announced once", async (t) => {
  await draft(t.ours);
  expect(await post(t)).toEqual({ outcome: "posted" });
  expect(await invoiceOf(t.ours)).toMatchObject({
    status: "Submitted",
    automationHoldReason: null
  });
  expect(await journalsOf(t.ours)).toHaveLength(1);

  // A retry reports it posted, and posts nothing again.
  expect(await post(t)).toEqual({ outcome: "posted" });
  expect(await journalsOf(t.ours)).toHaveLength(1);
  expect((await momentsOf(t.ours)).map(({ data }) => data.outputs)).toEqual([
    {
      salesInvoice: { id: invoiceId(t.ours) },
      postedBy: { id: "system" }
    }
  ]);
});

twoCompanyTest("another company's Draft is not posted", async (t) => {
  await draft(t.theirs);
  expect(await post(t, t.theirs)).toEqual({
    outcome: "skipped",
    reason: "Invoice not found"
  });
  expect(await invoiceOf(t.theirs)).toMatchObject({ status: "Draft" });
});

twoCompanyTest("a voided invoice is skipped", async (t) => {
  await draft(t.ours, { status: "Voided" });
  expect(await post(t)).toEqual({
    outcome: "skipped",
    reason: "Invoice is Voided"
  });
});

twoCompanyTest("a draft on hold is left alone", async (t) => {
  await draft(t.ours, { automationHoldReason: "Charges" });
  expect(await post(t)).toEqual({ outcome: "held", reason: "Charges" });
  expect(await invoiceOf(t.ours)).toMatchObject({ status: "Draft" });
});

// Claiming it again could post it twice.
twoCompanyTest("a claim a poster left Pending is reported, not taken", async (t) => {
  await draft(t.ours, { status: "Pending" });
  expect(await post(t)).toEqual({
    outcome: "held",
    reason: INVOICE_POST_INTERRUPTED
  });
  expect(await invoiceOf(t.ours)).toMatchObject({
    status: "Pending",
    automationHoldReason: null
  });
});

/** A draft held for `reason`, with nothing posted. */
async function expectHeld(t: TwoCompanies, reason: string) {
  expect(await invoiceOf(t.ours)).toMatchObject({
    status: "Draft",
    automationHoldReason: reason
  });
  expect(await journalsOf(t.ours)).toEqual([]);
  expect(await momentsOf(t.ours)).toEqual([]);
}

twoCompanyTest("a sales rule that objects holds the draft", async (t) => {
  await draft(t.ours);
  const rule = async (f: Fixture, message: string) => {
    const ruleId = `${f.prefix}-rule`;
    const by = { companyId: f.companyId, createdBy: USER };
    await put(f, "enforcementRule", {
      id: ruleId,
      family: "sales",
      name: message,
      message,
      severity: "error",
      conditionAst: JSON.stringify({
        kind: "all",
        conditions: [
          { field: "customer.location.countryCode", op: "notIn", value: ["IR"] }
        ]
      }),
      surfaces: ["salesInvoiceLine"],
      targetType: "item",
      ...by
    } as never);
    // Both name our item.
    await put(f, "enforcementRuleItemAssignment", {
      ruleId,
      itemId: t.ours.serviceId,
      ...by
    });
  };
  await rule(t.theirs, "Another company's rule");
  await rule(t.ours, "Not sold without a country");

  const result = await post(t);
  if (result.outcome !== "held") throw new Error(JSON.stringify(result));
  expect(result.reason).toMatch(/^Sales rule: /);
  expect(result.reason).not.toContain("Another company's");
  await expectHeld(t, result.reason);
});

twoCompanyTest(
  "a customer without the contact the company requires holds the draft",
  async (t) => {
    await draft(t.ours);
    await change(t.ours, "contact", `${t.ours.prefix}-contact`, {
      email: null
    });
    const requires = (f: Fixture) =>
      change(f, "companySettings", f.companyId, {
        requireCustomerContactAndLocation: true
      } as never);
    await requires(t.theirs);
    expect(await post(t)).toEqual({ outcome: "posted" });

    const other = await alwaysPostFixture();
    try {
      await draft(other);
      await change(other, "contact", `${other.prefix}-contact`, {
        email: null
      });
      await requires(other);
      const result = await postSalesInvoiceUnattended({
        client: t.client,
        db: other.db,
        companyId: other.companyId,
        invoiceId: invoiceId(other)
      });
      expect(result).toMatchObject({
        outcome: "held",
        reason: expect.stringContaining("contact")
      });
      expect(await invoiceOf(other)).toMatchObject({ status: "Draft" });
      expect(await journalsOf(other)).toEqual([]);
    } finally {
      await other.cleanup();
    }
  }
);

twoCompanyTest(
  "a post the database refuses goes back to Draft, held with the reason",
  async (t) => {
    await draft(t.ours);
    const result = await withRefusedWrites(
      t.ours.db,
      "journal",
      sql`"companyId" = ${sql.lit(t.ours.companyId)}`,
      () => post(t)
    );
    expect(result).toEqual({
      outcome: "held",
      reason: "Posting failed"
    });
    await expectHeld(t, (result as { reason: string }).reason);
  }
);

twoCompanyTest(
  "a post into a closed period goes back to Draft, held with the posting's own words",
  async (t) => {
    await draft(t.ours);
    const period = await stampCutover(t.ours);
    await change(t.ours, "accountingPeriod", period, {
      closeStatus: "Closed"
    });
    const result = await post(t);
    expect(result).toEqual({
      outcome: "held",
      reason: expect.stringMatching(/period/i)
    });
    await expectHeld(t, (result as { reason: string }).reason);
  }
);

// The posting never answered: the claim it took must not stay Pending.
twoCompanyTest(
  "a post that cannot reach its database goes back to Draft, held with the reason",
  async (t) => {
    await draft(t.ours);
    const unreachable = new Kysely<KyselyDatabase>({
      dialect: new PostgresDialect({
        pool: new Pool({ host: "127.0.0.1", port: 1 })
      })
    });
    const result = await post(t, t.ours, unreachable);
    expect(result).toMatchObject({ outcome: "held" });
    await expectHeld(t, (result as { reason: string }).reason);
  }
);

// ---------------------------------------------------------------------------
// The PDF
// ---------------------------------------------------------------------------

const attach = (
  t: TwoCompanies,
  client: ReturnType<typeof jobClient>["client"],
  f: Fixture = t.ours
) =>
  attachPostedInvoicePdf({
    client,
    companyId: t.ours.companyId,
    invoiceId: invoiceId(f)
  });

twoCompanyTest(
  "a posted invoice's PDF is filed under its opportunity, once however often it runs",
  async (t) => {
    const f = t.ours;
    await posted(f);
    const { client, uploads } = jobClient();
    expect(await attach(t, client)).toEqual({ attached: true });
    expect(await attach(t, client)).toEqual({ attached: true });

    const name = `${f.prefix} - INV-1.pdf`;
    const path = `${f.companyId}/opportunity/${f.prefix}-opportunity/${name}`;
    expect(uploads).toEqual(
      Array(2).fill({
        path: `/storage/v1/object/${f.companyId}/${path}`,
        type: "application/pdf",
        start: "%PDF"
      })
    );
    // With no recurring source it is no one's but the system's.
    expect(await documentsOf(f)).toEqual([
      {
        path,
        name,
        type: "PDF",
        sourceDocument: "Sales Invoice",
        sourceDocumentId: invoiceId(f),
        readGroups: ["system"],
        writeGroups: ["system"],
        createdBy: "system"
      }
    ]);
  }
);

twoCompanyTest(
  "the PDF is its agreement's salesperson's to read, else its creator's",
  async (t) => {
    const f = t.ours;
    await posted(f);
    const { client } = jobClient();
    await attach(t, client);

    // Filed before there was an owner to file it for.
    await agreement(f, { createdBy: "user-creator", salesPersonId: null });
    await billAgreement(f, `${f.prefix}-agreement`);
    await attach(t, client);
    expect(await documentsOf(f)).toMatchObject([
      { readGroups: ["user-creator"], writeGroups: ["user-creator"] }
    ]);

    await change(f, "rentalAgreement", `${f.prefix}-agreement`, {
      salesPersonId: "user-sales"
    });
    await attach(t, client);
    expect(await documentsOf(f)).toMatchObject([
      { readGroups: ["user-sales"], writeGroups: ["user-sales"] }
    ]);
  }
);

twoCompanyTest(
  "another company's agreement gives no one the PDF",
  async (t) => {
    await posted(t.ours);
    await agreement(t.theirs, { salesPersonId: "user-theirs" });
    await billAgreement(t.ours, `${t.theirs.prefix}-agreement`);
    const { client } = jobClient();
    await attach(t, client);
    expect(await documentsOf(t.ours)).toMatchObject([
      { readGroups: ["system"] }
    ]);
  }
);

twoCompanyTest(
  "no PDF is filed for a Draft, or for another company's invoice",
  async (t) => {
    await draft(t.ours);
    await posted(t.theirs);
    const { client, uploads } = jobClient();
    expect(await attach(t, client)).toEqual({ attached: false });
    expect(await attach(t, client, t.theirs)).toEqual({ attached: false });
    expect(uploads).toEqual([]);
    expect(await documentsOf(t.ours)).toEqual([]);
    expect(await documentsOf(t.theirs)).toEqual([]);
  }
);

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

const email = (
  t: TwoCompanies,
  { client } = jobClient(),
  f: Fixture = t.ours
) =>
  emailPostedInvoice({
    client,
    companyId: t.ours.companyId,
    invoiceId: invoiceId(f)
  });

const receivables = (f: Fixture, address: string) =>
  change(f, "companySettings", f.companyId, {
    accountsReceivableEmail: address,
    defaultCustomerCc: ["ops@acme.com"]
  });

const header = (name: string) =>
  smtp.received[0]?.message.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1];

twoCompanyTest(
  "a posted invoice is emailed from the company with its PDF, and stamped sent",
  async (t) => {
    const f = t.ours;
    await posted(f);
    await receivables(f, "ar@acme.com");
    await receivables(t.theirs, "ar@theirs.com");
    const sentTo = "ap@buyer.com, ops@acme.com, ar@acme.com";

    expect(await email(t)).toEqual({ emailed: true, sentTo });

    expect(smtp.received.map(({ to }) => to)).toEqual([
      ["ap@buyer.com", "ops@acme.com", "ar@acme.com"]
    ]);
    expect(header("From")).toBe(`"${f.prefix}" <no-reply@carbon.ms>`);
    expect(header("To")).toBe("ap@buyer.com");
    expect(header("Reply-To")).toBe("ar@acme.com");
    expect(header("Subject")).toBe(`Invoice INV-1 from ${f.prefix}`);
    expect(smtp.received[0]?.message).toContain(`${f.prefix} - INV-1.pdf`);
    expect(await invoiceOf(f)).toMatchObject({
      sentAt: expect.anything(),
      sentTo,
      sendError: null
    });
    expect(await documentsOf(f)).toHaveLength(1);

    // Never twice.
    expect(await email(t)).toEqual({ emailed: false });
    expect(smtp.received).toHaveLength(1);
  }
);

twoCompanyTest(
  "an email after the PDF was filed sends it, and files no other",
  async (t) => {
    await posted(t.ours);
    const job = jobClient();
    await attach(t, job.client);
    await email(t, job);
    expect(smtp.received).toHaveLength(1);
    expect(await documentsOf(t.ours)).toHaveLength(1);
  }
);

twoCompanyTest("a Draft and another company's invoice are not emailed", async (t) => {
  await draft(t.ours);
  await posted(t.theirs);
  expect(await email(t)).toEqual({ emailed: false });
  expect(await email(t, jobClient(), t.theirs)).toEqual({ emailed: false });
  expect(smtp.received).toEqual([]);
  expect(await invoiceOf(t.theirs)).toMatchObject({
    ...NOT_SENT,
    sendError: null
  });
});

/** Not sent, and the invoice says why. */
async function expectSendError(
  t: TwoCompanies,
  result: unknown,
  sendError: string
) {
  expect(result).toEqual({ emailed: false, sendError });
  expect(await invoiceOf(t.ours)).toMatchObject({ ...NOT_SENT, sendError });
}

twoCompanyTest("an invoice contact with no email is said on the invoice", async (t) => {
  await posted(t.ours);
  await change(t.ours, "contact", `${t.ours.prefix}-contact`, { email: null });
  await expectSendError(t, await email(t), INVOICE_SEND_NO_EMAIL);
  expect(smtp.received).toEqual([]);
});

twoCompanyTest("mail the server refuses is said on the invoice", async (t) => {
  await posted(t.ours);
  smtp.refusal = "550 mailbox unavailable";
  const result = await email(t);
  expect(result).toMatchObject({
    sendError: expect.stringContaining("550 mailbox unavailable")
  });
  await expectSendError(
    t,
    result,
    (result as { sendError: string }).sendError
  );
});

// Without `sentAt` it reads as unsent, and a Send would email it again.
twoCompanyTest(
  "an email whose sent stamp failed is an error, not a clean send",
  async (t) => {
    await posted(t.ours);
    const result = await email(t, jobClient({ refuseStamp: true }));
    expect(smtp.received).toHaveLength(1);
    await expectSendError(
      t,
      result,
      invoiceSentStampFailed("ap@buyer.com", "connection reset")
    );
  }
);

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------

const viaStripe = (t: TwoCompanies, f: Fixture = t.ours) =>
  sendPostedInvoiceViaStripe({
    client: jobClient().client,
    db: f.db,
    companyId: t.ours.companyId,
    invoiceId: invoiceId(f)
  });

/** `f`'s connected account. */
const connectStripe = (f: Fixture, metadata: Record<string, unknown> = {}) =>
  put(f, "companyIntegration", {
    id: "stripe-connect",
    companyId: f.companyId,
    active: true,
    metadata: JSON.stringify({
      chargesEnabled: true,
      stripeAccountId: `acct_${f.prefix}`,
      ...metadata
    })
  });

const linkStripe = (
  f: Fixture,
  entityType: "customer" | "salesInvoice",
  entityId: string,
  externalId: string
) =>
  put(f, "externalIntegrationMapping", {
    entityType,
    entityId,
    integration: "stripe-connect",
    externalId,
    companyId: f.companyId,
    createdBy: USER
  });

const stripeLinksOf = (f: Fixture) =>
  f.db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("companyId", "=", f.companyId)
    .where("entityType", "=", "salesInvoice")
    .where("entityId", "=", invoiceId(f))
    .execute();

const sentInvoices = () =>
  stripeApi.requests.filter(({ path }) => path === "POST /v1/invoices/in_1/send");

twoCompanyTest(
  "a posted invoice goes through our Stripe account to its customer, and is stamped sent",
  async (t) => {
    const f = t.ours;
    await posted(f);
    await connectStripe(f);
    await connectStripe(t.theirs);
    await linkStripe(f, "customer", f.customerId, "cus_ours");

    expect(await viaStripe(t)).toEqual({ emailed: true, sentTo: "Stripe" });

    expect(new Set(stripeApi.requests.map(({ account }) => account))).toEqual(
      new Set([`acct_${f.prefix}`])
    );
    const [created] = stripeApi.requests;
    expect(created?.path).toBe("POST /v1/invoices");
    expect(created?.body.get("customer")).toBe("cus_ours");
    expect(created?.body.get("currency")).toBe("usd");
    expect(sentInvoices()).toHaveLength(1);
    expect(await invoiceOf(f)).toMatchObject({
      sentAt: expect.anything(),
      sentTo: "Stripe",
      sendError: null
    });
    expect(await stripeLinksOf(f)).toEqual([{ externalId: "in_1" }]);

    // Never twice.
    expect(await viaStripe(t)).toEqual({ emailed: false });
    expect(sentInvoices()).toHaveLength(1);
  }
);

// The first send's stamp was lost: a second would bill the customer twice.
twoCompanyTest(
  "an invoice already linked to a Stripe invoice is stamped, not sent again",
  async (t) => {
    await posted(t.ours);
    await connectStripe(t.ours);
    await linkStripe(t.ours, "customer", t.ours.customerId, "cus_ours");
    await linkStripe(t.ours, "salesInvoice", invoiceId(t.ours), "in_0");
    expect(await viaStripe(t)).toEqual({ emailed: true, sentTo: "Stripe" });
    expect(stripeApi.requests).toEqual([]);
    expect(await invoiceOf(t.ours)).toMatchObject({ sentTo: "Stripe" });
  }
);

twoCompanyTest(
  "a link another company holds for the same ids is not ours",
  async (t) => {
    await posted(t.ours);
    await connectStripe(t.ours);
    await linkStripe(t.theirs, "customer", t.ours.customerId, "cus_theirs");
    await linkStripe(t.theirs, "salesInvoice", invoiceId(t.ours), "in_theirs");
    await expectSendError(t, await viaStripe(t), INVOICE_SEND_NO_STRIPE);
    expect(stripeApi.requests).toEqual([]);
  }
);

twoCompanyTest(
  "the bill-to customer's own Stripe link decides, not the sold-to's",
  async (t) => {
    await posted(t.ours, { invoiceCustomerId: `${t.ours.prefix}-bill-to` });
    await connectStripe(t.ours);
    await linkStripe(t.ours, "customer", t.ours.customerId, "cus_sold_to");
    await expectSendError(t, await viaStripe(t), INVOICE_SEND_NO_STRIPE);
    expect(stripeApi.requests).toEqual([]);
  }
);

twoCompanyTest(
  "a company whose Stripe account cannot charge yet sends nothing",
  async (t) => {
    await posted(t.ours);
    await connectStripe(t.ours, { chargesEnabled: false });
    await connectStripe(t.theirs);
    await linkStripe(t.ours, "customer", t.ours.customerId, "cus_ours");
    await expectSendError(
      t,
      await viaStripe(t),
      INVOICE_SEND_STRIPE_NOT_CONNECTED
    );
    expect(stripeApi.requests).toEqual([]);
  }
);

twoCompanyTest("a zero invoice is left unsent, with no error", async (t) => {
  await posted(t.ours);
  await connectStripe(t.ours);
  await linkStripe(t.ours, "customer", t.ours.customerId, "cus_ours");
  await seed(t.ours, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("salesInvoiceLine")
      .set({ unitPrice: 0 })
      .where("invoiceId", "=", invoiceId(t.ours))
      .execute();
  });
  expect(await viaStripe(t)).toEqual({ emailed: false });
  expect(stripeApi.requests).toEqual([]);
  expect(await invoiceOf(t.ours)).toMatchObject({
    ...NOT_SENT,
    sendError: null
  });
});

twoCompanyTest("what Stripe refuses is said on the invoice", async (t) => {
  await posted(t.ours);
  await connectStripe(t.ours);
  await linkStripe(t.ours, "customer", t.ours.customerId, "cus_ours");
  stripeApi.refusal = "No such customer: cus_ours";
  await expectSendError(
    t,
    await viaStripe(t),
    "No such customer: cus_ours"
  );
  expect(await stripeLinksOf(t.ours)).toEqual([]);
});

twoCompanyTest("another company's invoice is not sent through Stripe", async (t) => {
  await posted(t.theirs);
  await connectStripe(t.ours);
  await linkStripe(t.ours, "customer", t.theirs.customerId, "cus_ours");
  expect(await viaStripe(t, t.theirs)).toEqual({ emailed: false });
  expect(stripeApi.requests).toEqual([]);
});
