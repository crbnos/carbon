// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise","SMTP_USER":"","SMTP_FROM":"Carbon <no-reply@carbon.ms>","TENANT_TYPE":"single","STRIPE_SECRET_KEY":"sk_test_local"}

// What the recurring-billing job does to an invoice with no one to ask: post
// it, file its PDF, and send it by email or Stripe. The rules, the posting and
// the document are the real ones. Mail goes to an SMTP server here, Stripe's
// SDK talks to a server here, and the stack's storage is answered here.
import { createServer } from "node:http";
import { registerPostings } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import {
  getPostgresClient,
  type KyselyDatabase
} from "@carbon/database/client";
import { clearSendQueue } from "@carbon/database/document-send";
import {
  resolveInvoiceAutomation,
  salesInvoiceDocument,
  salesInvoiceSendsViaStripe
} from "@carbon/database/invoice-automation";
import {
  attachPostedInvoicePdf,
  emailPostedInvoice,
  INVOICE_POST_INTERRUPTED,
  INVOICE_SEND_NO_EMAIL,
  INVOICE_SEND_NO_STRIPE,
  INVOICE_SEND_STRIPE_NOT_CONNECTED,
  invoiceSentStampFailed,
  postSalesInvoiceUnattended,
  sendPostedInvoiceViaStripe
} from "@packages/jobs/src/invoicing/automate-invoice";
import { stripe } from "@packages/stripe/src/stripe.server";
import { createClient } from "@supabase/supabase-js";
import { type TwoCompanies } from "@tests/helpers/callers";
import {
  createCompany,
  type Company,
  seed,
  stampCutover,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { withRefusedWrites, type Connect } from "@tests/helpers/database";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql, type Updateable } from "kysely";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { postings } from "~/modules/postings.server";

// Read once, at import.
const smtp = await vi.hoisted(async () => {
  const { startSmtp } = await import("@packages/lib/src/smtp-test-fixture");
  const server = await startSmtp();
  vi.stubEnv("SMTP_HOST", server.host);
  vi.stubEnv("SMTP_PORT", String(server.port));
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
  sdk._setApiField("port", (stripeServer.address() as { port: number }).port);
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

const invoiceId = (company: Company) => `${company.prefix}-invoice`;

/** Rows as they are, whatever the triggers would do to them. */
const put = <T extends keyof KyselyDatabase & string>(
  company: Company,
  table: T,
  row: Insertable<KyselyDatabase[T]>
) =>
  seedBatch(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto(table)
      .values(row as never)
      .execute();
  });

const change = <T extends keyof KyselyDatabase & string>(
  company: Company,
  table: T,
  id: string,
  set: Updateable<KyselyDatabase[T]>
) =>
  seedBatch(company, async (trx) => {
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
async function draft(company: Company, row: InvoiceRow = {}) {
  const id = invoiceId(company);
  const by = { companyId: company.companyId, createdBy: USER };
  await put(company, "contact", {
    id: `${company.prefix}-contact`,
    companyId: company.companyId,
    email: "ap@buyer.com",
    firstName: "Ana",
    lastName: "Buyer",
    isCustomer: true
  });
  await put(company, "customerContact", {
    id: `${company.prefix}-customer-contact`,
    customerId: company.customerId,
    contactId: `${company.prefix}-contact`,
    companyId: company.companyId
  });
  await put(company, "salesInvoice", {
    id,
    invoiceId: "INV-1",
    customerId: company.customerId,
    invoiceCustomerId: company.customerId,
    invoiceCustomerContactId: `${company.prefix}-customer-contact`,
    opportunityId: `${company.prefix}-opportunity`,
    currencyCode: "USD",
    exchangeRate: 1,
    status: "Draft",
    ...by,
    ...row
  });
  await put(company, "salesInvoiceShipment", { id, shippingCost: 0, ...by });
  await put(company, "salesInvoiceLine", {
    invoiceId: id,
    invoiceLineType: "Service",
    itemId: company.serviceId,
    quantity: 1,
    unitPrice: 100,
    exchangeRate: 1,
    unitOfMeasureCode: "EA",
    ...by
  });
  return id;
}

/** The invoice, as posting leaves it, with no journal behind it. */
const posted = (company: Company, row: InvoiceRow = {}) =>
  draft(company, { status: "Submitted", ...row });

const invoiceOf = (company: Company) =>
  company.db
    .selectFrom("salesInvoice")
    .select([
      "status",
      "automationHoldReason",
      "sentAt",
      "sentTo",
      "sendError",
      "sendQueuedAt",
      "sendVia"
    ])
    .where("id", "=", invoiceId(company))
    .executeTakeFirstOrThrow();

const documentsOf = (company: Company) =>
  company.db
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
    .where("companyId", "=", company.companyId)
    .execute();

const NOT_SENT = { sentAt: null, sentTo: null };

// ---------------------------------------------------------------------------
// Which invoices are automated
// ---------------------------------------------------------------------------

const contract = (
  company: Company,
  row: Partial<Insertable<KyselyDatabase["customerContract"]>> = {}
) =>
  put(company, "customerContract", {
    id: `${company.prefix}-contract`,
    customerContractId: "C-1",
    name: "Contract",
    customerId: company.customerId,
    closeDate: "2026-01-01",
    startDate: "2026-01-01",
    currencyCode: "USD",
    companyId: company.companyId,
    createdBy: USER,
    ...row
  });

const agreement = (
  company: Company,
  row: Partial<Insertable<KyselyDatabase["rentalAgreement"]>> = {}
) =>
  put(company, "rentalAgreement", {
    id: `${company.prefix}-agreement`,
    rentalAgreementId: "RA-1",
    customerId: company.customerId,
    locationId: company.locationId,
    startDate: "2026-01-01",
    currencyCode: "USD",
    discountRate: 0,
    companyId: company.companyId,
    createdBy: USER,
    ...row
  } as Insertable<KyselyDatabase["rentalAgreement"]>);

const billAgreement = (company: Company, agreementId: string) =>
  seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("salesInvoiceLine")
      .set({ rentalAgreementId: agreementId })
      .where("invoiceId", "=", invoiceId(company))
      .execute();
  });

test("an invoice follows its contract's mode, else its rental agreement's", async ({
  client,
  company: f
}) => {
  await draft(f);
  const mode = () =>
    resolveInvoiceAutomation(client, f.companyId, invoiceId(f));
  expect(await mode()).toBeNull();

  await agreement(f, { invoiceAutomation: "Post and Email" });
  await billAgreement(f, `${f.prefix}-agreement`);
  expect(await mode()).toBe("Post and Email");

  await contract(f, { invoiceAutomation: "Post and Send via Stripe" });
  await change(f, "salesInvoice", invoiceId(f), {
    customerContractId: `${f.prefix}-contract`
  });
  expect(await mode()).toBe("Post and Send via Stripe");
});

// A person who posted with Email on a contract that sends via Stripe chose
// email: a failed send is retried the way it went, not through Stripe.
test("Send goes the way the invoice was last sent, else its contract's way", async ({
  client,
  company: f
}) => {
  await draft(f);
  await contract(f, { invoiceAutomation: "Post and Send via Stripe" });
  await change(f, "salesInvoice", invoiceId(f), {
    customerContractId: `${f.prefix}-contract`
  });
  const viaStripe = (sendVia: string | null) =>
    salesInvoiceSendsViaStripe(client, f.companyId, {
      id: invoiceId(f),
      sendVia
    });

  expect(await viaStripe(null)).toBe(true);
  expect(await viaStripe("Email")).toBe(false);
  expect(await viaStripe("Stripe")).toBe(true);
});

test("another company's invoice, contract and agreement decide nothing", async ({
  client,
  company,
  otherCompany
}) => {
  await draft(company);
  await draft(otherCompany);
  await contract(otherCompany, { invoiceAutomation: "Post" });
  await agreement(otherCompany, { invoiceAutomation: "Post" });
  const mode = (id: string) =>
    resolveInvoiceAutomation(client, company.companyId, id);

  await billAgreement(otherCompany, `${otherCompany.prefix}-agreement`);
  expect(await mode(invoiceId(otherCompany))).toBeNull();

  // Nor does theirs that names our contract.
  await contract(company, { invoiceAutomation: "Post" });
  await change(otherCompany, "salesInvoice", invoiceId(otherCompany), {
    customerContractId: `${company.prefix}-contract`
  });
  expect(await mode(invoiceId(otherCompany))).toBeNull();

  await billAgreement(company, `${otherCompany.prefix}-agreement`);
  expect(await mode(invoiceId(company))).toBeNull();

  await change(company, "salesInvoice", invoiceId(company), {
    customerContractId: `${otherCompany.prefix}-contract`
  });
  expect(await mode(invoiceId(company))).toBeNull();
});

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

const post = (t: TwoCompanies, f: Company = t.company, db = f.db) =>
  postSalesInvoiceUnattended({
    client: t.client,
    db,
    companyId: t.company.companyId,
    invoiceId: invoiceId(f)
  });

const momentsOf = async (company: Company) =>
  receivedEvents({ companyId: company.companyId }).filter(
    ({ data }) => data.moment === "invoicing.salesInvoicePosted"
  );

const journalsOf = (company: Company) =>
  company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();

test("a Draft is posted, and announced once", async ({
  companies,
  company
}) => {
  await draft(company);
  expect(await post(companies)).toEqual({ outcome: "posted" });
  expect(await invoiceOf(company)).toMatchObject({
    status: "Submitted",
    automationHoldReason: null
  });
  expect(await journalsOf(company)).toHaveLength(1);

  // A retry reports it posted, and posts nothing again.
  expect(await post(companies)).toEqual({ outcome: "posted" });
  expect(await journalsOf(company)).toHaveLength(1);
  expect((await momentsOf(company)).map(({ data }) => data.outputs)).toEqual([
    {
      salesInvoice: { id: invoiceId(company) },
      postedBy: { id: "system" }
    }
  ]);
});

test("another company's Draft is not posted", async ({
  companies,
  otherCompany
}) => {
  await draft(otherCompany);
  expect(await post(companies, otherCompany)).toEqual({
    outcome: "skipped",
    reason: "Invoice not found"
  });
  expect(await invoiceOf(otherCompany)).toMatchObject({ status: "Draft" });
});

test("a voided invoice is skipped", async ({ companies, company }) => {
  await draft(company, { status: "Voided" });
  expect(await post(companies)).toEqual({
    outcome: "skipped",
    reason: "Invoice is Voided"
  });
});

test("a draft on hold is left alone", async ({ companies, company }) => {
  await draft(company, { automationHoldReason: "Charges" });
  expect(await post(companies)).toEqual({ outcome: "held", reason: "Charges" });
  expect(await invoiceOf(company)).toMatchObject({ status: "Draft" });
});

// Claiming it again could post it twice.
test("a claim a poster left Pending is reported, not taken", async ({
  companies,
  company
}) => {
  await draft(company, { status: "Pending" });
  expect(await post(companies)).toEqual({
    outcome: "held",
    reason: INVOICE_POST_INTERRUPTED
  });
  expect(await invoiceOf(company)).toMatchObject({
    status: "Pending",
    automationHoldReason: null
  });
});

/** A draft held for `reason`, with nothing posted. */
async function expectHeld(t: TwoCompanies, reason: string) {
  expect(await invoiceOf(t.company)).toMatchObject({
    status: "Draft",
    automationHoldReason: reason
  });
  expect(await journalsOf(t.company)).toEqual([]);
  expect(await momentsOf(t.company)).toEqual([]);
}

/** A sales rule on the company's service: not sold to Iran. */
async function embargoRule(company: Company, message: string) {
  const ruleId = `${company.prefix}-rule`;
  const by = { companyId: company.companyId, createdBy: USER };
  await put(company, "enforcementRule", {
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
  await put(company, "enforcementRuleItemAssignment", {
    ruleId,
    itemId: company.serviceId,
    ...by
  });
}

test("a sales rule that objects holds the draft", async ({
  as,
  companies,
  company,
  otherCompany
}) => {
  await draft(company);
  // Both name our item.
  await embargoRule(otherCompany, "Another company's rule");
  await embargoRule(company, "Not sold without a country");

  const result = await post(companies);
  if (result.outcome !== "held") throw new Error(JSON.stringify(result));
  expect(result.reason).toMatch(/^Sales rule: /);
  expect(result.reason).not.toContain("Another company's");
  await expectHeld(companies, result.reason);
});

// The bill-to is a different address, often in another country: it never
// stands in for where the goods go.
test("a sales rule judges where the invoice ships, never its bill-to", async ({
  companies,
  company
}) => {
  await draft(company);
  await embargoRule(company, "Not sold to an embargoed country");
  const site = async (countryCode: string) => {
    const id = `${company.prefix}-site-${countryCode}`;
    await put(company, "address", {
      id,
      countryCode,
      companyId: company.companyId
    });
    await put(company, "customerLocation", {
      id,
      name: countryCode,
      customerId: company.customerId,
      addressId: id,
      companyId: company.companyId
    });
    return id;
  };
  await change(company, "salesInvoice", invoiceId(company), {
    invoiceCustomerLocationId: await site("US")
  });
  await change(company, "salesInvoiceShipment", invoiceId(company), {
    customerLocationId: await site("IR")
  });

  const reason = "Sales rule: Not sold to an embargoed country";
  expect(await post(companies)).toEqual({ outcome: "held", reason });
  await expectHeld(companies, reason);
});

test("a customer without the contact the company requires holds the draft", async ({
  as,
  client,
  companies,
  company,
  db,
  otherCompany
}) => {
  await draft(company);
  await change(company, "contact", `${company.prefix}-contact`, {
    email: null
  });
  const requires = (company: Company) =>
    change(company, "companySettings", company.companyId, {
      requireCustomerContactAndLocation: true
    } as never);
  await requires(otherCompany);
  expect(await post(companies)).toEqual({ outcome: "posted" });

  const other = await createCompany(db);
  await draft(other);
  await change(other, "contact", `${other.prefix}-contact`, {
    email: null
  });
  await requires(other);
  const result = await postSalesInvoiceUnattended({
    client: client,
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
});

test("a post the database refuses goes back to Draft, held with the reason", async ({
  as,
  companies,
  company
}) => {
  await draft(company);
  const result = await withRefusedWrites(
    company.db,
    "journal",
    sql`"companyId" = ${sql.lit(company.companyId)}`,
    () => post(companies)
  );
  expect(result).toEqual({
    outcome: "held",
    reason: "Posting failed"
  });
  await expectHeld(companies, (result as { reason: string }).reason);
});

test("a post into a closed period goes back to Draft, held with the posting's own words", async ({
  as,
  companies,
  company
}) => {
  await draft(company);
  const period = await stampCutover(company);
  await change(company, "accountingPeriod", period, {
    closeStatus: "Closed"
  });
  const result = await post(companies);
  expect(result).toEqual({
    outcome: "held",
    reason: expect.stringMatching(/period/i)
  });
  await expectHeld(companies, (result as { reason: string }).reason);
});

// The posting never answered: the claim it took must not stay Pending.
test("a post that cannot reach its database goes back to Draft, held with the reason", async ({
  as,
  companies,
  company
}) => {
  await draft(company);
  const unreachable = getPostgresClient(
    new Pool({ host: "127.0.0.1", port: 1 })
  );
  const result = await post(companies, company, unreachable);
  expect(result).toMatchObject({ outcome: "held" });
  await expectHeld(companies, (result as { reason: string }).reason);
});

// ---------------------------------------------------------------------------
// The PDF
// ---------------------------------------------------------------------------

const attach = (
  t: TwoCompanies,
  client: ReturnType<typeof jobClient>["client"],
  f: Company = t.company
) =>
  attachPostedInvoicePdf({
    client,
    companyId: t.company.companyId,
    invoiceId: invoiceId(f)
  });

test("a posted invoice's PDF is filed under its opportunity, once however often it runs", async ({
  companies,
  company: f
}) => {
  await posted(f);
  const { client: job, uploads } = jobClient();
  expect(await attach(companies, job)).toEqual({ attached: true });
  expect(await attach(companies, job)).toEqual({ attached: true });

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
});

test("the PDF is its agreement's salesperson's to read, else its creator's", async ({
  companies,
  company: f
}) => {
  await posted(f);
  const { client: job } = jobClient();
  await attach(companies, job);

  // Filed before there was an owner to file it for.
  await agreement(f, { createdBy: "user-creator", salesPersonId: null });
  await billAgreement(f, `${f.prefix}-agreement`);
  await attach(companies, job);
  expect(await documentsOf(f)).toMatchObject([
    { readGroups: ["user-creator"], writeGroups: ["user-creator"] }
  ]);

  await change(f, "rentalAgreement", `${f.prefix}-agreement`, {
    salesPersonId: "user-sales"
  });
  await attach(companies, job);
  expect(await documentsOf(f)).toMatchObject([
    { readGroups: ["user-sales"], writeGroups: ["user-sales"] }
  ]);
});

test("another company's agreement gives no one the PDF", async ({
  companies,
  company,
  otherCompany
}) => {
  await posted(company);
  await agreement(otherCompany, { salesPersonId: "user-theirs" });
  await billAgreement(company, `${otherCompany.prefix}-agreement`);
  const { client: job } = jobClient();
  await attach(companies, job);
  expect(await documentsOf(company)).toMatchObject([
    { readGroups: ["system"] }
  ]);
});

test("no PDF is filed for a Draft, or for another company's invoice", async ({
  companies,
  company,
  otherCompany
}) => {
  await draft(company);
  await posted(otherCompany);
  const { client: job, uploads } = jobClient();
  expect(await attach(companies, job)).toEqual({ attached: false });
  expect(await attach(companies, job, otherCompany)).toEqual({
    attached: false
  });
  expect(uploads).toEqual([]);
  expect(await documentsOf(company)).toEqual([]);
  expect(await documentsOf(otherCompany)).toEqual([]);
});

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

const email = (
  t: TwoCompanies,
  { client } = jobClient(),
  f: Company = t.company,
  db = f.db,
  {
    recipient,
    senderUserId,
    queuedAt
  }: {
    recipient?: {
      customerContactId: string;
      cc: string[] | null;
      bcc?: string[] | null;
    };
    senderUserId?: string;
    queuedAt?: string;
  } = {}
) =>
  emailPostedInvoice({
    client,
    db,
    companyId: t.company.companyId,
    invoiceId: invoiceId(f),
    recipient,
    senderUserId,
    queuedAt
  });

const receivables = (company: Company, address: string) =>
  change(company, "companySettings", company.companyId, {
    accountsReceivableEmail: address,
    defaultCustomerCc: ["ops@acme.com"]
  });

const header = (name: string) =>
  smtp.received[0]?.message.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1];

test("a posted invoice is emailed from the company with its PDF, and stamped sent", async ({
  companies,
  company: f,
  otherCompany
}) => {
  await posted(f);
  await receivables(f, "ar@acme.com");
  await receivables(otherCompany, "ar@theirs.com");
  const sentTo = "ap@buyer.com, ops@acme.com, ar@acme.com";

  expect(await email(companies)).toEqual({ emailed: true, sentTo });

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
  expect(await email(companies)).toEqual({ emailed: false });
  expect(smtp.received).toHaveLength(1);
});

test("an email after the PDF was filed sends it, and files no other", async ({
  companies,
  company
}) => {
  await posted(company);
  const job = jobClient();
  await attach(companies, job.client);
  await email(companies, job);
  expect(smtp.received).toHaveLength(1);
  expect(await documentsOf(company)).toHaveLength(1);
});

test("a Draft and another company's invoice are not emailed", async ({
  companies,
  company,
  otherCompany
}) => {
  await draft(company);
  await posted(otherCompany);
  expect(await email(companies)).toEqual({ emailed: false });
  expect(await email(companies, jobClient(), otherCompany)).toEqual({
    emailed: false
  });
  expect(smtp.received).toEqual([]);
  expect(await invoiceOf(otherCompany)).toMatchObject({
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
  expect(await invoiceOf(t.company)).toMatchObject({ ...NOT_SENT, sendError });
}

// Each sender holds the send lock on a connection of its own, as the daily
// job, invoice-automate and a person's Send do.
test("emails the invoice once when two sends run at once", async ({
  companies,
  company: f,
  connect
}) => {
  await posted(f);
  await receivables(f, "ar@acme.com");
  const sentTo = "ap@buyer.com, ops@acme.com, ar@acme.com";
  const [one, two] = await Promise.all([connect(), connect()]);

  const results = await Promise.all([
    email(companies, jobClient(), f, one),
    email(companies, jobClient(), f, two)
  ]);

  expect(smtp.received).toHaveLength(1);
  expect(results).toEqual(
    expect.arrayContaining([{ emailed: true, sentTo }, { emailed: false }])
  );
  expect(await invoiceOf(f)).toMatchObject({ sentTo, sendError: null });
});

test("an invoice contact with no email is said on the invoice", async ({
  companies,
  company
}) => {
  await posted(company);
  await change(company, "contact", `${company.prefix}-contact`, {
    email: null
  });
  await expectSendError(
    companies,
    await email(companies),
    INVOICE_SEND_NO_EMAIL
  );
  expect(smtp.received).toEqual([]);
});

test("mail the server refuses is said on the invoice", async ({
  as,
  companies,
  company
}) => {
  await posted(company);
  smtp.refusal = "550 mailbox unavailable";
  const result = await email(companies);
  expect(result).toMatchObject({
    sendError: expect.stringContaining("550 mailbox unavailable")
  });
  await expectSendError(
    companies,
    result,
    (result as { sendError: string }).sendError
  );
});

/** A send a person started: the invoice reads "Sending…" until the job ends it. */
const queueSend = (company: Company) =>
  change(company, "salesInvoice", invoiceId(company), {
    sendQueuedAt: "2026-12-10T08:00:00Z"
  });

test("an email to a chosen contact and CC goes to both, files no other PDF, and ends the send queue", async ({
  companies,
  company: f
}) => {
  await posted(f);
  // The post filed the PDF.
  await attach(companies, jobClient().client);
  await receivables(f, "ar@acme.com");
  await put(f, "contact", {
    id: `${f.prefix}-chosen`,
    companyId: f.companyId,
    email: "chosen@buyer.com",
    firstName: "Cho",
    lastName: "Sen",
    isCustomer: true
  });
  await put(f, "customerContact", {
    id: `${f.prefix}-chosen-customer-contact`,
    customerId: f.customerId,
    contactId: `${f.prefix}-chosen`,
    companyId: f.companyId
  });
  await queueSend(f);

  await email(companies, jobClient(), f, f.db, {
    recipient: {
      customerContactId: `${f.prefix}-chosen-customer-contact`,
      cc: ["cc@buyer.com"]
    }
  });

  expect(smtp.received.map(({ to }) => to)).toEqual([
    ["chosen@buyer.com", "cc@buyer.com"]
  ]);
  expect(await invoiceOf(f)).toMatchObject({
    sentAt: expect.anything(),
    sentTo: "chosen@buyer.com, cc@buyer.com",
    sendError: null,
    sendQueuedAt: null
  });
  expect(await documentsOf(f)).toHaveLength(1);
});

// A file a person attached shares the invoice's documents; only the PDF the
// post or a send filed is the invoice's own.
test("a file a person attached is not the invoice's PDF: a send still files it", async ({
  companies,
  company: f
}) => {
  await posted(f);
  await seed(f, (trx) =>
    trx
      .insertInto("document")
      .values({
        path: `${f.companyId}/sales-invoice/${invoiceId(f)}/customer-po.pdf`,
        name: "customer-po.pdf",
        size: 1,
        type: "PDF",
        sourceDocument: "Sales Invoice",
        sourceDocumentId: invoiceId(f),
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

  await email(companies);

  expect(smtp.received).toHaveLength(1);
  expect((await documentsOf(f)).map(({ name }) => name).sort()).toEqual(
    [`${f.prefix} - INV-1.pdf`, "customer-po.pdf"].sort()
  );
});

test("a person's send with no CC chosen copies the default CC and receivables", async ({
  companies,
  company: f
}) => {
  await posted(f);
  await receivables(f, "ar@acme.com");

  await email(companies, jobClient(), f, f.db, {
    recipient: { customerContactId: `${f.prefix}-customer-contact`, cc: null }
  });

  expect(smtp.received.map(({ to }) => to)).toEqual([
    [expect.any(String), "ops@acme.com", "ar@acme.com"]
  ]);
});

test("a person's send of an invoice whose post filed no PDF files it", async ({
  companies,
  company: f
}) => {
  await posted(f);
  await email(companies);
  expect(smtp.received).toHaveLength(1);
  expect(await documentsOf(f)).toMatchObject([
    { sourceDocument: "Sales Invoice", sourceDocumentId: invoiceId(f) }
  ]);
});

// With no receivables mailbox and no recurring source, the reply goes to the
// person who sent it, who also gets a copy, as a person's send always did.
test("a person's send with no other reply address replies to them and copies them", async ({
  companies,
  company: f
}) => {
  await posted(f);
  const sender = `${f.prefix}-sender`;
  await put(f, "user", { id: sender, email: "sender@seller.com" });

  expect(
    await email(companies, jobClient(), f, f.db, { senderUserId: sender })
  ).toEqual({ emailed: true, sentTo: "ap@buyer.com" });
  expect(header("Reply-To")).toBe("sender@seller.com");
  expect(smtp.received.map(({ to }) => to)).toEqual([
    ["ap@buyer.com", "sender@seller.com"]
  ]);
});

// The team sees who got it: a chosen BCC is in sentTo; the sender's own copy is not.
test("a person's chosen BCC gets the email and is recorded, beside the sender's own copy", async ({
  companies,
  company: f
}) => {
  await posted(f);
  const sender = `${f.prefix}-sender`;
  const senderEmail = `${f.prefix}-bcc-sender@seller.com`.toLowerCase();
  await put(f, "user", { id: sender, email: senderEmail });

  expect(
    await email(companies, jobClient(), f, f.db, {
      senderUserId: sender,
      recipient: {
        customerContactId: `${f.prefix}-customer-contact`,
        cc: [],
        bcc: ["owner@seller.com"]
      }
    })
  ).toEqual({ emailed: true, sentTo: "ap@buyer.com, owner@seller.com" });
  expect(smtp.received.map(({ to }) => to)).toEqual([
    ["ap@buyer.com", "owner@seller.com", senderEmail]
  ]);
});

// Invoice settings' default BCC: hidden from the customer, recorded for the team.
test("a send with no BCC chosen blind-copies the company's default BCC, hidden from the customer", async ({
  companies,
  company: f
}) => {
  await posted(f);
  await change(f, "companySettings", f.companyId, {
    defaultInvoiceBcc: ["books@seller.com"]
  });

  expect(await email(companies)).toEqual({
    emailed: true,
    sentTo: "ap@buyer.com, books@seller.com"
  });
  expect(smtp.received.map(({ to }) => to)).toEqual([
    ["ap@buyer.com", "books@seller.com"]
  ]);
  expect(header("To")).toBe("ap@buyer.com");
  expect(smtp.received[0]?.message).not.toMatch(
    /^(To|Cc):.*books@seller\.com/m
  );
});

test("a person's chosen BCC replaces the default BCC, and an empty one sends none", async ({
  companies,
  company: f
}) => {
  await posted(f);
  await change(f, "companySettings", f.companyId, {
    defaultInvoiceBcc: ["books@seller.com"]
  });

  expect(
    await email(companies, jobClient(), f, f.db, {
      recipient: {
        customerContactId: `${f.prefix}-customer-contact`,
        cc: [],
        bcc: []
      }
    })
  ).toEqual({ emailed: true, sentTo: "ap@buyer.com" });
  expect(smtp.received.map(({ to }) => to)).toEqual([["ap@buyer.com"]]);
});

// A sandbox records who it delivered to, and, as outside one, not the
// sender's own copy.
test("a sandbox records the chosen BCC it kept and the customer it removed, not the sender's own copy", async ({
  companies,
  company: f
}) => {
  await posted(f);
  const sender = `${f.prefix}-sandbox-sender`;
  const senderEmail = `${f.prefix}-sandbox-sender@seller.com`.toLowerCase();
  await put(f, "user", { id: sender, email: senderEmail });
  await change(f, "company", f.companyId, {
    isSandbox: true,
    sandboxRecipients: ["@seller.com"]
  });

  expect(
    await email(companies, jobClient(), f, f.db, {
      senderUserId: sender,
      recipient: {
        customerContactId: `${f.prefix}-customer-contact`,
        cc: [],
        bcc: ["owner@seller.com"]
      }
    })
  ).toEqual({
    emailed: true,
    sentTo: "owner@seller.com (Sandbox: removed ap@buyer.com)"
  });
});

test("a send's failure ends only its own queue, not a newer Send's", async ({
  companies,
  company: f
}) => {
  await posted(f);
  await change(f, "contact", `${f.prefix}-contact`, { email: null });
  await change(f, "salesInvoice", invoiceId(f), {
    sendQueuedAt: "2026-12-10T09:00:00Z"
  });

  await email(companies, jobClient(), f, f.db, {
    queuedAt: "2026-12-10T08:00:00Z"
  });
  expect(await invoiceOf(f)).toMatchObject({
    sendError: null,
    sendQueuedAt: expect.anything()
  });

  await email(companies, jobClient(), f, f.db, {
    queuedAt: "2026-12-10T09:00:00Z"
  });
  expect(await invoiceOf(f)).toMatchObject({
    sendError: INVOICE_SEND_NO_EMAIL,
    sendQueuedAt: null
  });
});

test("mail the server refuses ends the send queue and says it on the invoice", async ({
  companies,
  company
}) => {
  await posted(company);
  await queueSend(company);
  smtp.refusal = "550 mailbox unavailable";
  await email(companies, jobClient(), company, company.db, {
    queuedAt: "2026-12-10T08:00:00Z"
  });
  expect(await invoiceOf(company)).toMatchObject({
    sendError: expect.stringContaining("550 mailbox unavailable"),
    sendQueuedAt: null
  });
});

test("an automatic send's failure leaves a person's queued Send alone", async ({
  companies,
  company
}) => {
  await posted(company);
  await queueSend(company);
  await change(company, "contact", `${company.prefix}-contact`, {
    email: null
  });

  await email(companies);

  expect(await invoiceOf(company)).toMatchObject({
    sendError: null,
    sendQueuedAt: expect.anything()
  });
});

// Without `sentAt` it reads as unsent, and a Send would email it again.
test("an email whose sent stamp failed is a send error in Needs Review, not a clean send", async ({
  companies,
  company
}) => {
  await posted(company);
  const result = await email(companies, jobClient({ refuseStamp: true }));
  expect(smtp.received).toHaveLength(1);
  // Not a clean send: the invoice shows "Not sent" with why, and a person
  // decides whether to Send it again.
  await expectSendError(
    companies,
    result,
    invoiceSentStampFailed("ap@buyer.com", "connection reset")
  );
});

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------

const viaStripe = (
  t: TwoCompanies,
  f: Company = t.company,
  db = f.db,
  queuedAt?: string
) =>
  sendPostedInvoiceViaStripe({
    client: jobClient().client,
    db,
    companyId: t.company.companyId,
    invoiceId: invoiceId(f),
    queuedAt
  });

/** A job's pool: the send lock holds one connection while the Stripe invoice
 *  link is written on another. */
const jobPool = (connect: Connect) => connect({ maxConnections: 2 });

/** `f`'s connected account. */
const connectStripe = (
  company: Company,
  metadata: Record<string, unknown> = {}
) =>
  put(company, "companyIntegration", {
    id: "stripe-connect",
    companyId: company.companyId,
    active: true,
    metadata: JSON.stringify({
      chargesEnabled: true,
      stripeAccountId: `acct_${company.prefix}`,
      ...metadata
    })
  });

const linkStripe = (
  company: Company,
  entityType: "customer" | "salesInvoice",
  entityId: string,
  externalId: string
) =>
  put(company, "externalIntegrationMapping", {
    entityType,
    entityId,
    integration: "stripe-connect",
    externalId,
    companyId: company.companyId,
    createdBy: USER
  });

const stripeLinksOf = (company: Company) =>
  company.db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("companyId", "=", company.companyId)
    .where("entityType", "=", "salesInvoice")
    .where("entityId", "=", invoiceId(company))
    .execute();

const sentInvoices = () =>
  stripeApi.requests.filter(
    ({ path }) => path === "POST /v1/invoices/in_1/send"
  );

test("a posted invoice goes through our Stripe account to its customer, and is stamped sent", async ({
  companies,
  company: f,
  connect,
  otherCompany
}) => {
  await posted(f);
  await connectStripe(f);
  await connectStripe(otherCompany);
  await linkStripe(f, "customer", f.customerId, "cus_ours");
  const db = await jobPool(connect);

  expect(await viaStripe(companies, f, db)).toEqual({
    emailed: true,
    sentTo: "Stripe"
  });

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
    sendVia: "Stripe",
    sendError: null
  });
  expect(await stripeLinksOf(f)).toEqual([{ externalId: "in_1" }]);

  // Never twice.
  expect(await viaStripe(companies, f, db)).toEqual({ emailed: false });
  expect(sentInvoices()).toHaveLength(1);
});

test("sends through Stripe once when two sends run at once", async ({
  companies,
  company: f,
  connect
}) => {
  await posted(f);
  await connectStripe(f);
  await linkStripe(f, "customer", f.customerId, "cus_ours");
  const [one, two] = await Promise.all([jobPool(connect), jobPool(connect)]);

  const results = await Promise.all([
    viaStripe(companies, f, one),
    viaStripe(companies, f, two)
  ]);

  expect(
    stripeApi.requests.filter(({ path }) => path === "POST /v1/invoices")
  ).toHaveLength(1);
  expect(sentInvoices()).toHaveLength(1);
  expect(results).toEqual(
    expect.arrayContaining([
      { emailed: true, sentTo: "Stripe" },
      { emailed: false }
    ])
  );
  expect(await invoiceOf(f)).toMatchObject({
    sentTo: "Stripe",
    sendError: null
  });
  expect(await stripeLinksOf(f)).toEqual([{ externalId: "in_1" }]);
});

// The first send's stamp was lost: a second would bill the customer twice.
test("an invoice already linked to a Stripe invoice is stamped, not sent again", async ({
  companies,
  company
}) => {
  await posted(company);
  await connectStripe(company);
  await linkStripe(company, "customer", company.customerId, "cus_ours");
  await linkStripe(company, "salesInvoice", invoiceId(company), "in_0");
  expect(await viaStripe(companies)).toEqual({
    emailed: true,
    sentTo: "Stripe"
  });
  expect(stripeApi.requests).toEqual([]);
  expect(await invoiceOf(company)).toMatchObject({ sentTo: "Stripe" });
});

test("a link another company holds for the same ids is not ours", async ({
  companies,
  company,
  otherCompany
}) => {
  await posted(company);
  await connectStripe(company);
  await linkStripe(otherCompany, "customer", company.customerId, "cus_theirs");
  await linkStripe(
    otherCompany,
    "salesInvoice",
    invoiceId(company),
    "in_theirs"
  );
  await expectSendError(
    companies,
    await viaStripe(companies),
    INVOICE_SEND_NO_STRIPE
  );
  expect(stripeApi.requests).toEqual([]);
});

test("the bill-to customer's own Stripe link decides, not the sold-to's", async ({
  companies,
  company
}) => {
  await posted(company, {
    invoiceCustomerId: `${company.prefix}-bill-to`
  });
  await connectStripe(company);
  await linkStripe(company, "customer", company.customerId, "cus_sold_to");
  await expectSendError(
    companies,
    await viaStripe(companies),
    INVOICE_SEND_NO_STRIPE
  );
  expect(stripeApi.requests).toEqual([]);
});

test("a company whose Stripe account cannot charge yet sends nothing", async ({
  companies,
  company,
  otherCompany
}) => {
  await posted(company);
  await connectStripe(company, { chargesEnabled: false });
  await connectStripe(otherCompany);
  await linkStripe(company, "customer", company.customerId, "cus_ours");
  await expectSendError(
    companies,
    await viaStripe(companies),
    INVOICE_SEND_STRIPE_NOT_CONNECTED
  );
  expect(stripeApi.requests).toEqual([]);
});

test("a zero invoice is left unsent, with no error", async ({
  companies,
  company
}) => {
  await posted(company);
  await connectStripe(company);
  await linkStripe(company, "customer", company.customerId, "cus_ours");
  await seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("salesInvoiceLine")
      .set({ unitPrice: 0 })
      .where("invoiceId", "=", invoiceId(company))
      .execute();
  });
  expect(await viaStripe(companies)).toEqual({ emailed: false });
  expect(stripeApi.requests).toEqual([]);
  expect(await invoiceOf(company)).toMatchObject({
    ...NOT_SENT,
    sendError: null
  });
});

test("what Stripe refuses is said on the invoice", async ({
  companies,
  company
}) => {
  await posted(company);
  await connectStripe(company);
  await linkStripe(company, "customer", company.customerId, "cus_ours");
  stripeApi.refusal = "No such customer: cus_ours";
  await expectSendError(
    companies,
    await viaStripe(companies),
    "No such customer: cus_ours"
  );
  expect(await stripeLinksOf(company)).toEqual([]);
});

test("a Stripe send's failure ends only its own queue, not a newer Send's", async ({
  companies,
  company
}) => {
  await posted(company);
  await connectStripe(company);
  await change(company, "salesInvoice", invoiceId(company), {
    sendQueuedAt: "2026-12-10T09:00:00Z"
  });

  await viaStripe(companies, company, company.db, "2026-12-10T08:00:00Z");
  expect(await invoiceOf(company)).toMatchObject({
    sendError: null,
    sendQueuedAt: expect.anything()
  });

  await viaStripe(companies, company, company.db, "2026-12-10T09:00:00Z");
  expect(await invoiceOf(company)).toMatchObject({
    sendError: INVOICE_SEND_NO_STRIPE,
    sendQueuedAt: null
  });
});

test("a person's Send that sent nothing ends its own queue, not a newer Send's", async ({
  company
}) => {
  await posted(company);
  await change(company, "salesInvoice", invoiceId(company), {
    sendQueuedAt: "2026-12-10T09:00:00Z"
  });
  const end = (queuedAt: string) =>
    clearSendQueue(
      jobClient().client,
      salesInvoiceDocument({
        companyId: company.companyId,
        invoiceId: invoiceId(company)
      }),
      queuedAt
    );

  await end("2026-12-10T08:00:00Z");
  expect(await invoiceOf(company)).toMatchObject({
    sendQueuedAt: expect.anything()
  });
  await end("2026-12-10T09:00:00Z");
  expect(await invoiceOf(company)).toMatchObject({ sendQueuedAt: null });
});

test("a person's Stripe Send that sends nothing, as for a zero invoice, ends its own queue", async ({
  company
}) => {
  await posted(company);
  await connectStripe(company);
  await linkStripe(company, "customer", company.customerId, "cus_ours");
  await seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("salesInvoiceLine")
      .set({ unitPrice: 0 })
      .where("invoiceId", "=", invoiceId(company))
      .execute();
  });
  await queueSend(company);

  const sent = await sendPostedInvoiceViaStripe({
    client: jobClient().client,
    db: company.db,
    companyId: company.companyId,
    invoiceId: invoiceId(company),
    queuedAt: "2026-12-10T08:00:00Z"
  });

  expect(sent).toMatchObject({ emailed: false });
  expect(stripeApi.requests).toEqual([]);
  expect(await invoiceOf(company)).toMatchObject({
    ...NOT_SENT,
    sendError: null,
    sendQueuedAt: null
  });
});

test("another company's invoice is not sent through Stripe", async ({
  companies,
  company,
  otherCompany
}) => {
  await posted(otherCompany);
  await connectStripe(company);
  await linkStripe(company, "customer", otherCompany.customerId, "cus_ours");
  expect(await viaStripe(companies, otherCompany)).toEqual({
    emailed: false
  });
  expect(stripeApi.requests).toEqual([]);
});
